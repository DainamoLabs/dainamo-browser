import { MAX_PAGE_TEXT_LENGTH } from '@shared/page-context'

/**
 * Reading a page's text for the AI sidebar (P2-3, D-120). Like the password manager's scripts
 * (D-105) and the unsaved-input check (D-082), the script is a fixed string with no
 * page-supplied or dynamic parts, run by main with `executeJavaScriptInIsolatedWorld` in a
 * world of its own, so page script cannot reach or change the built-ins, prototypes and DOM
 * wrappers it uses (it shares only the DOM). It runs only when the user asks (a button in the
 * sidebar or a context menu item), never on page load, and only in the top frame: frames'
 * text is not read. It only reads.
 */

/**
 * The isolated world page text is read in; used for nothing else (0 is the page's world,
 * 999 Electron's preload world, 1081 D-082, 1095 D-098, 1104 D-105).
 */
export const PAGE_TEXT_WORLD_ID = 1120

/** Nodes visited at most; the text gathered by then is kept, marked truncated. */
export const PAGE_TEXT_NODE_LIMIT = 200_000

/**
 * The reader, as the source of a function of the document and its window. It picks the
 * page's main content (`main`/`[role=main]`, else a single `article`, if it holds some text;
 * else the body), then walks it (open shadow roots and slots included, no frames) and
 * collects text with line breaks between blocks. It leaves out:
 * - scripts, styles, templates, media, frames and embedded objects;
 * - form controls and their values (inputs, text areas, selects, buttons), elements marked
 *   editable (`contenteditable`, `-webkit-user-modify: read-write`), and the whole document
 *   when `designMode` is on;
 * - elements hidden by: the `hidden` attribute, `aria-hidden="true"`, `display: none`,
 *   `content-visibility: hidden`, `opacity: 0`, a `clip` rect or `clip-path` inset that
 *   leaves no area, a box of at most 1 px (width or height) that hides its overflow, or a
 *   box wholly above or left of the document (e.g. `left: -9999px`);
 * - text under `visibility: hidden`, `font-size: 0` or `text-indent` of -999px or less;
 * - navigation and side content (`nav`, `aside`, `footer`, and their ARIA roles).
 *
 * Not detected (known gaps): text coloured like its background, text covered by other
 * elements or scrolled out of an overflow box, transforms, and editors that draw their own
 * text into ordinary elements without marking them editable.
 *
 * It stops at `MAX_PAGE_TEXT_LENGTH + 1` characters or `PAGE_TEXT_NODE_LIMIT` nodes. The
 * walk is iterative (a deeply nested page cannot overflow the stack). It answers
 * `{ kind: 'text', text, truncated, url }`, `{ kind: 'pdf' }` for the PDF viewer's document,
 * or `{ kind: 'editable' }` for a document in `designMode`. Main validates and bounds the
 * answer again (`page-text.ts`).
 */
export const READ_PAGE_TEXT_FUNCTION = `function readPageText(document, window) {
  'use strict'
  const LIMIT = ${MAX_PAGE_TEXT_LENGTH + 1}
  const NODE_LIMIT = ${PAGE_TEXT_NODE_LIMIT}
  const MIN_MAIN_TEXT = 200
  if (document.contentType === 'application/pdf') return { kind: 'pdf' }
  if (String(document.designMode).toLowerCase() === 'on') return { kind: 'editable' }
  const url = String(document.URL)
  const scrollX = Number(window.scrollX) || 0
  const scrollY = Number(window.scrollY) || 0
  const SKIP = new Set([
    'script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'base',
    'svg', 'math', 'canvas', 'img', 'picture', 'video', 'audio', 'source', 'track', 'map',
    'iframe', 'frame', 'frameset', 'object', 'embed', 'portal',
    'input', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'button', 'output',
    'meter', 'progress', 'nav', 'aside', 'footer',
  ])
  const SKIP_ROLES = new Set(['navigation', 'complementary', 'contentinfo', 'search', 'banner'])
  const PARAGRAPHS = new Set([
    'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'table', 'ul', 'ol', 'dl',
    'figure', 'section', 'article', 'header', 'hr',
  ])
  const textLength = (element) => {
    const text = element.textContent
    return typeof text === 'string' ? text.trim().length : 0
  }
  let root = document.querySelector('main, [role="main"]')
  if (root === null) {
    const articles = document.querySelectorAll('article')
    if (articles.length === 1) root = articles[0]
  }
  if (root !== null && textLength(root) < MIN_MAIN_TEXT) root = null
  if (root === null) root = document.body
  if (root === null || root === undefined) return { kind: 'text', text: '', truncated: false, url }

  const pieces = []
  let length = 0
  let truncated = false
  let lastChar = '\\n'
  let newlines = 2
  const emit = (whole) => {
    if (whole === '' || truncated) return
    const text = length + whole.length > LIMIT ? whole.slice(0, LIMIT - length) : whole
    pieces.push(text)
    length += text.length
    lastChar = text[text.length - 1]
    if (length >= LIMIT) truncated = true
  }
  const breakLine = (count) => {
    while (newlines < count && !truncated) {
      emit('\\n')
      newlines += 1
    }
  }
  const emitText = (raw, preserve) => {
    let text = preserve ? raw : raw.replace(/[\\t\\n\\r\\f ]+/g, ' ')
    if (!preserve && text[0] === ' ' && (lastChar === ' ' || lastChar === '\\n')) {
      text = text.slice(1)
    }
    if (text === '') return
    emit(text)
    let breaks = 0
    while (breaks < text.length && text[text.length - 1 - breaks] === '\\n') breaks += 1
    newlines = breaks === text.length ? newlines + breaks : breaks
  }
  // A clip or clip-path that leaves no visible area (the "visually hidden" patterns).
  const clipsAll = (style) => {
    const clip = String(style.clip || 'auto')
    if (clip !== 'auto') {
      const edges = clip.match(/-?[\\d.]+/g)
      if (edges !== null && edges.length === 4) {
        const [top, right, bottom, left] = edges.map(Number)
        if (bottom <= top || right <= left) return true
      }
    }
    const path = String(style.clipPath || 'none').replace(/\\s+/g, ' ')
    return /^inset\\((50|100)%/.test(path) || /^circle\\(0(px)?[ )]/.test(path)
  }
  const hidesOverflow = (value) => value === 'hidden' || value === 'clip'
  // Whether the element's box shows nothing: tiny with its overflow hidden, or wholly above
  // or left of the document. Only measured for positioned or overflow-hiding elements.
  const boxHides = (element, style) => {
    const position = String(style.position)
    const positioned = position === 'absolute' || position === 'fixed'
    const clipping = hidesOverflow(style.overflowX) || hidesOverflow(style.overflowY)
    if (!positioned && !clipping) return false
    if (typeof element.getBoundingClientRect !== 'function') return false
    const box = element.getBoundingClientRect()
    if (clipping && (box.width <= 1 || box.height <= 1)) return true
    return positioned && (box.right + scrollX <= 0 || box.bottom + scrollY <= 0)
  }
  const isHidden = (element) => {
    if (element.hidden === true) return true
    if (element.getAttribute('aria-hidden') === 'true') return true
    const editable = element.getAttribute('contenteditable')
    if (editable !== null && editable !== 'false') return true
    const role = element.getAttribute('role')
    return role !== null && SKIP_ROLES.has(role.trim().toLowerCase())
  }
  const childrenOf = (element) => {
    if (element.shadowRoot) return element.shadowRoot.childNodes
    if (element.localName === 'slot' && typeof element.assignedNodes === 'function') {
      const assigned = element.assignedNodes({ flatten: true })
      if (assigned.length > 0) return assigned
    }
    return element.childNodes
  }

  // Items: a node with its parent's visibility and whitespace rule, or a number of line
  // breaks to end an element with.
  const stack = [{ node: root, shown: true, preserve: false }]
  let visited = 0
  while (stack.length > 0 && !truncated) {
    const item = stack.pop()
    if (typeof item === 'number') {
      breakLine(item)
      continue
    }
    visited += 1
    if (visited > NODE_LIMIT) {
      truncated = true
      break
    }
    const node = item.node
    if (node.nodeType === 3) {
      if (item.shown) emitText(String(node.nodeValue), item.preserve)
      continue
    }
    if (node.nodeType !== 1) continue
    const name = String(node.localName)
    if (SKIP.has(name) || isHidden(node)) continue
    const style = window.getComputedStyle(node)
    const display = String(style.display)
    if (display === 'none' || style.contentVisibility === 'hidden') continue
    if (String(style.opacity) === '0' || clipsAll(style)) continue
    const modify = String(style.webkitUserModify || '')
    if (modify.startsWith('read-write')) continue
    if (display !== 'contents' && boxHides(node, style)) continue
    if (name === 'br') {
      breakLine(newlines + 1)
      continue
    }
    const shown =
      style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' &&
      parseFloat(style.fontSize) !== 0 &&
      !(parseFloat(style.textIndent) <= -999)
    const space = String(style.whiteSpaceCollapse || style.whiteSpace || '')
    const preserve = space === 'preserve' || space === 'break-spaces' || space.startsWith('pre')
    const block =
      display !== 'contents' && display !== 'table-cell' && !display.startsWith('inline')
    const gap = PARAGRAPHS.has(name) ? 2 : 1
    if (block) breakLine(gap)
    if (display === 'list-item' && shown) emitText('- ', true)
    else if (display === 'table-cell' && lastChar !== '\\n' && lastChar !== ' ') emitText(' ', true)
    if (block) stack.push(gap)
    const children = childrenOf(node)
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ node: children[i], shown, preserve })
    }
  }
  return { kind: 'text', text: pieces.join(''), truncated, url }
}`

/** The code main runs in the page-text world. */
export const READ_PAGE_TEXT_SCRIPT = `(${READ_PAGE_TEXT_FUNCTION})(document, window)`
