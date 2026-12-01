import { BOOKMARK_ROOT_TITLES } from '@shared/bookmarks'
import type { BookmarkTree } from '../storage/bookmark-repository'
import { ImportTreeBuilder, type ImportLimits, type ParsedBookmarks } from './import-tree'

/**
 * The Netscape bookmark file format (`<!DOCTYPE NETSCAPE-Bookmark-file-1>`), which Chrome,
 * Edge, Safari and Firefox all export and import (D-056).
 *
 * The reader is a small bounded tokenizer, not a DOM: it scans for the few tags that carry
 * bookmarks (`<DL>`, `</DL>`, `<H3>…</H3>`, `<A HREF>…</A>`) and ignores everything else
 * (descriptions, icons, scripts never run). Every step moves forward, so a hostile file costs
 * time linear in its size; tags and titles are bounded; URLs go through ImportTreeBuilder
 * (http(s) only).
 */

/** A tag longer than this (a huge ICON attribute, an unterminated quote) is skipped. */
export const MAX_TAG_LENGTH = 1024 * 1024

/** Text read for one title; the rest is ignored (titles are cut to 1024 characters anyway). */
const MAX_TITLE_SCAN = 64 * 1024

/** Open `<DL>` lists tracked; folders are far shallower (MAX_BOOKMARK_DEPTH) anyway. */
const MAX_OPEN_LISTS = 256

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Decodes the character references an exporter writes (and the common named ones). */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-f]{1,8}|#[0-9]{1,10}|[a-z]{2,8});?/gi, (match, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      const valid =
        Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      return valid ? String.fromCodePoint(code) : '�'
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match
  })
}

/** Escapes text for HTML element content and double-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * The text of a bookmark file. A UTF-8 or UTF-16 byte-order mark wins; otherwise a charset
 * declared in a `<meta>` tag near the top is honoured when the platform can decode it
 * (Firefox and old Netscape files may be windows-1252); otherwise UTF-8. Invalid bytes
 * become U+FFFD rather than failing the import.
 */
export function decodeBookmarkFile(bytes: Uint8Array): string {
  const [b0, b1, b2] = bytes
  if (b0 === 0xef && b1 === 0xbb && b2 === 0xbf)
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  if (b0 === 0xff && b1 === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (b0 === 0xfe && b1 === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048))
  const declared = /<meta[^>]*charset\s*=\s*["']?([a-z0-9_.:-]{1,40})/i.exec(head)?.[1]
  if (declared !== undefined && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(bytes)
    } catch {
      // Not a charset TextDecoder knows (a RangeError): read it as UTF-8, as browsers do.
      return new TextDecoder('utf-8').decode(bytes)
    }
  }
  return new TextDecoder('utf-8').decode(bytes)
}

interface Tag {
  /** Lower-case name; '' for comments and declarations. */
  readonly name: string
  readonly closing: boolean
  readonly attributes: ReadonlyMap<string, string>
  /** Index just after the tag's `>`. */
  readonly end: number
}

const isNameChar = (code: number) =>
  (code >= 0x61 && code <= 0x7a) || // a-z
  (code >= 0x41 && code <= 0x5a) || // A-Z
  (code >= 0x30 && code <= 0x39) || // 0-9
  code === 0x2d || // -
  code === 0x5f || // _
  code === 0x3a // :

const isSpace = (char: string | undefined) =>
  char === ' ' || char === '\n' || char === '\r' || char === '\t' || char === '\f'

/**
 * Reads the tag starting at `start` (a `<`). Returns null when it is not a tag (a lone `<` in
 * text) and 'unterminated' when no `>` closes it within MAX_TAG_LENGTH.
 */
function readTag(html: string, start: number): Tag | null | 'unterminated' {
  let index = start + 1
  if (html.startsWith('!--', index)) {
    const close = html.indexOf('-->', index + 3)
    return {
      name: '',
      closing: false,
      attributes: new Map(),
      end: close === -1 ? html.length : close + 3,
    }
  }
  if (html[index] === '!' || html[index] === '?') {
    const close = html.indexOf('>', index)
    return {
      name: '',
      closing: false,
      attributes: new Map(),
      end: close === -1 ? html.length : close + 1,
    }
  }
  const closing = html[index] === '/'
  if (closing) index += 1
  const nameStart = index
  while (index < html.length && isNameChar(html.charCodeAt(index))) index += 1
  if (index === nameStart) return null
  const name = html.slice(nameStart, index).toLowerCase()
  const limit = Math.min(html.length, start + MAX_TAG_LENGTH)
  const attributes = new Map<string, string>()
  while (index < limit) {
    const char = html[index]
    if (char === '>') return { name, closing, attributes, end: index + 1 }
    if (isSpace(char) || char === '/') {
      index += 1
      continue
    }
    const attrStart = index
    while (index < limit && !isSpace(html[index]) && html[index] !== '=' && html[index] !== '>') {
      index += 1
    }
    const attrName = html.slice(attrStart, index).toLowerCase()
    while (index < limit && isSpace(html[index])) index += 1
    let value = ''
    if (html[index] === '=') {
      index += 1
      while (index < limit && isSpace(html[index])) index += 1
      const quote = html[index]
      if (quote === '"' || quote === "'") {
        // Searched within the tag's bound only (a slice is a view, not a copy).
        const offset = html.slice(index + 1, limit).indexOf(quote)
        if (offset === -1) return 'unterminated'
        value = html.slice(index + 1, index + 1 + offset)
        index = index + 2 + offset
      } else {
        const valueStart = index
        while (index < limit && !isSpace(html[index]) && html[index] !== '>') index += 1
        value = html.slice(valueStart, index)
      }
    }
    // Only the first of a repeated attribute counts, as in HTML. ICON data is never kept.
    if (attrName !== '' && attrName !== 'icon' && !attributes.has(attrName)) {
      attributes.set(attrName, value)
    }
  }
  return 'unterminated'
}

/** Closing tags a title may end with, matched at the start of the next tag. */
const CLOSING = { a: /^<\/a\s{0,8}>/i, h3: /^<\/h3\s{0,8}>/i } as const

/**
 * A title: the text from `from` up to the next tag (exporters escape `<` in titles), at most
 * MAX_TITLE_SCAN characters of it, consuming the closing `</a>` or `</h3>` if that tag is
 * next. Inner markup (rare) ends the title. Never scans past the next `<`, so the whole
 * parse stays linear in the file's size.
 */
function readText(
  html: string,
  from: number,
  name: keyof typeof CLOSING,
): { text: string; end: number } {
  const next = html.indexOf('<', from)
  const stop = next === -1 ? html.length : next
  const raw = html.slice(from, Math.min(stop, from + MAX_TITLE_SCAN))
  let end = stop
  if (next !== -1) {
    const closing = CLOSING[name].exec(html.slice(next, next + 16))
    if (closing !== null) end = next + closing[0].length
  }
  return { text: decodeEntities(raw), end }
}

interface OpenList {
  /** Null for a dropped folder's contents. */
  readonly list: ImportTreeBuilder['tree'] | null
  /** Nesting of the folder owning the list: 0 for the file's top level. */
  readonly depth: number
}

/** Parses a Netscape bookmark file's text into a bounded tree of web bookmarks. */
export function parseNetscapeBookmarks(html: string, limits: ImportLimits): ParsedBookmarks {
  const builder = new ImportTreeBuilder(limits)
  /** Open lists, innermost last. */
  const stack: OpenList[] = [{ list: builder.tree, depth: 0 }]
  /** A folder title was just read: its `<DL>` opens its contents. */
  let pending: OpenList | undefined
  /** `<DL>`s past MAX_OPEN_LISTS, not on the stack. */
  let unopened = 0
  let index = 0
  while (index < html.length) {
    const open = html.indexOf('<', index)
    if (open === -1) break
    const tag = readTag(html, open)
    if (tag === null) {
      index = open + 1
      continue
    }
    if (tag === 'unterminated') {
      // Skip what was scanned, so a broken tag cannot make the scan quadratic.
      index = Math.min(html.length, open + MAX_TAG_LENGTH)
      continue
    }
    index = tag.end
    const current = stack.at(-1) ?? { list: null, depth: 0 }
    if (tag.closing) {
      if (tag.name !== 'dl') continue
      if (unopened > 0) unopened -= 1
      else if (stack.length > 1) stack.pop()
      continue
    }
    switch (tag.name) {
      case 'dl':
        // Lists nested absurdly deep are only counted, so their `</DL>`s still match.
        if (stack.length >= MAX_OPEN_LISTS) {
          unopened += 1
          builder.markTruncated()
        } else {
          // A list without a folder title (the top-level one, or a stray one) holds items
          // of the enclosing list; its `</DL>` then closes only itself.
          stack.push(pending ?? current)
        }
        pending = undefined
        break
      case 'h3': {
        const { text, end } = readText(html, index, 'h3')
        index = end
        const depth = current.depth + 1
        pending = { list: builder.addFolder(current.list, text, depth), depth }
        break
      }
      case 'a': {
        const { text, end } = readText(html, index, 'a')
        index = end
        pending = undefined
        const href = tag.attributes.get('href')
        if (href !== undefined) builder.addUrl(current.list, decodeEntities(href), text)
        break
      }
      default:
        break
    }
  }
  return builder.result()
}

/** Seconds since the epoch, as the format stores dates. */
const seconds = (ms: number) => String(Math.floor(ms / 1000))

/**
 * Writes both roots as a Netscape bookmark file. The bookmarks bar is marked
 * PERSONAL_TOOLBAR_FOLDER (other browsers put it in their bar); "Other bookmarks" is a
 * folder. Every title and URL is escaped.
 */
export function writeNetscapeBookmarks(roots: {
  readonly bar: BookmarkTree
  readonly other: BookmarkTree
}): string {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file.',
    '     It will be read and overwritten.',
    '     DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ]
  const write = (node: BookmarkTree, indent: string, toolbar = false) => {
    if (node.kind === 'url') {
      lines.push(
        `${indent}<DT><A HREF="${escapeHtml(node.url)}" ADD_DATE="${seconds(node.createdAt)}">${escapeHtml(node.title)}</A>`,
      )
      return
    }
    const title = node.root === null ? node.title : BOOKMARK_ROOT_TITLES[node.root]
    lines.push(
      `${indent}<DT><H3 ADD_DATE="${seconds(node.createdAt)}" LAST_MODIFIED="${seconds(node.updatedAt)}"${toolbar ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${escapeHtml(title)}</H3>`,
    )
    lines.push(`${indent}<DL><p>`)
    for (const child of node.children) write(child, `${indent}    `)
    lines.push(`${indent}</DL><p>`)
  }
  write(roots.bar, '    ', true)
  write(roots.other, '    ')
  lines.push('</DL><p>', '')
  return lines.join('\n')
}
