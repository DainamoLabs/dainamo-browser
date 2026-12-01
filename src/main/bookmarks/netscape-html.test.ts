import { describe, expect, it } from 'vitest'
import { MAX_BOOKMARK_TITLE_LENGTH } from '@shared/bookmarks'
import type { BookmarkTree, BookmarkTreeInput } from '../storage/bookmark-repository'
import {
  decodeBookmarkFile,
  decodeEntities,
  MAX_TAG_LENGTH,
  parseNetscapeBookmarks,
  writeNetscapeBookmarks,
} from './netscape-html'

const LIMITS = { maxItems: 50_000, maxDepth: 18 }

const parse = (html: string, limits = LIMITS) => parseNetscapeBookmarks(html, limits)

/** A compact view of a tree: titles for folders, "title url" for bookmarks. */
const shape = (nodes: readonly BookmarkTreeInput[]): unknown[] =>
  nodes.map((node) =>
    node.kind === 'url' ? `${node.title} ${node.url}` : { [node.title]: shape(node.children) },
  )

/** What Chrome writes (abridged), with an icon, an add date and a Firefox place: query. */
const CHROME_EXPORT = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000001" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://example.com/" ADD_DATE="1700000000" ICON="data:image/png;base64,iVBORw0KGgo=">Example</A>
        <DT><H3 ADD_DATE="1700000000">News</H3>
        <DL><p>
            <DT><A HREF="https://news.example/a?x=1&amp;y=2">A &amp; B &lt;news&gt;</A>
            <DT><A HREF="javascript:alert(document.cookie)">Bookmarklet</A>
            <DT><A HREF="place:sort=8&maxResults=10">Recent</A>
        </DL><p>
    </DL><p>
    <DT><A HREF="http://other.example/">Other</A>
    <DD>A description that is ignored
</DL><p>
`

describe('parseNetscapeBookmarks', () => {
  it('reads what browsers export, keeping only web bookmarks', () => {
    const result = parse(CHROME_EXPORT)
    expect(shape(result.tree)).toEqual([
      {
        'Bookmarks bar': [
          'Example https://example.com/',
          { News: ['A & B <news> https://news.example/a?x=1&y=2'] },
        ],
      },
      'Other http://other.example/',
    ])
    expect(result).toMatchObject({ bookmarks: 3, folders: 2, skipped: 2, truncated: false })
  })

  it('drops every non-web scheme and strips credentials', () => {
    const urls = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      ' javascript:alert(1)',
      'data:text/html,<b>x</b>',
      'file:///etc/passwd',
      'place:folder=TOOLBAR',
      'chrome://settings',
      'dainamo://settings/',
      'about:blank',
      'ftp://files.example/',
      'vbscript:x',
      'blob:https://a.example/1',
      'https://',
      '',
    ]
    const html = urls.map((url) => `<DT><A HREF="${url}">x</A>`).join('\n')
    const result = parse(`${html}<DT><A HREF="https://user:secret@a.example/p">kept</A>`)
    expect(shape(result.tree)).toEqual(['kept https://a.example/p'])
    expect(result.skipped).toBe(urls.length)
  })

  it('decodes entities once, in titles and URLs', () => {
    const result = parse(
      `<DT><A HREF="https://a.example/?q=&quot;x&quot;&amp;r=&#x31;">&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp;amp; &#128512; &#xD800; &bogus;</A>`,
    )
    expect(result.tree).toEqual([
      {
        kind: 'url',
        url: 'https://a.example/?q=%22x%22&r=1',
        title: "<script>alert('x')</script> &amp; 😀 � &bogus;",
      },
    ])
  })

  it('copes with malformed nesting', () => {
    // A folder without a list, a list without a folder, missing and extra </DL>s.
    const html = `<DL><p>
      <DT><H3>Empty</H3>
      <DT><A HREF="https://a.example/">A</A>
      <DL><p><DT><A HREF="https://b.example/">stray list</A></DL>
      </DL></DL></DL>
      <DT><H3>Open</H3>
      <DL><p>
        <DT><A HREF="https://c.example/">C</A>
        <DT><H3>Inner</H3>
        <DL><p>
          <DT><A HREF="https://d.example/">D</A>`
    expect(shape(parse(html).tree)).toEqual([
      { Empty: [] },
      'A https://a.example/',
      'stray list https://b.example/',
      { Open: ['C https://c.example/', { Inner: ['D https://d.example/'] }] },
    ])
  })

  it('handles CRLF, mixed case, unquoted and single-quoted attributes', () => {
    const html =
      "<dl>\r\n<dt><h3>F</h3>\r\n<dl>\r\n<dt><a href=https://a.example/ add_date=1>A</a>\r\n<DT><a HREF='https://b.example/'>B</A >\r\n</dl>\r\n</DL>"
    expect(shape(parse(html).tree)).toEqual([
      { F: ['A https://a.example/', 'B https://b.example/'] },
    ])
  })

  it('skips a tag with a huge attribute and carries on', () => {
    const huge = 'A'.repeat(MAX_TAG_LENGTH + 10)
    const html = `<DT><A HREF="https://a.example/" ICON="data:image/png;base64,${huge}">A</A>
      <DT><A HREF="https://b.example/">B</A>`
    expect(shape(parse(html).tree)).toEqual(['B https://b.example/'])
  })

  it('survives stray angle brackets and an unterminated quote', () => {
    const html = `<< < 3 ${'<'.repeat(1000)} <> <DT><A HREF="https://b.example/">B</A>
      <DT><A HREF="https://a.example/>never closed</A>
      <DT><A HREF='https://c.example/'>swallowed by the open quote</A>`
    const result = parse(html)
    // Like an HTML parser, the open quote takes the rest of the tag's bound with it.
    expect(shape(result.tree)).toEqual(['B https://b.example/'])
  })

  it('cuts long titles and ignores markup inside them', () => {
    const result = parse(
      `<DT><A HREF="https://a.example/">${'x'.repeat(5000)}</A><DT><A HREF="https://b.example/">b<b>old</b></A>`,
    )
    const titles = result.tree.map((node) => node.title)
    expect(titles[0]).toHaveLength(MAX_BOOKMARK_TITLE_LENGTH)
    expect(titles[1]).toBe('b')
  })

  it('stops at the item limit and drops folders past the depth limit', () => {
    const many = Array.from(
      { length: 10 },
      (_, i) => `<DT><A HREF="https://a.example/${i}">${i}</A>`,
    )
    const capped = parse(many.join(''), { maxItems: 4, maxDepth: 5 })
    expect(capped).toMatchObject({ bookmarks: 4, truncated: true })

    let nested = '<DT><A HREF="https://deep.example/">deep</A>'
    for (let level = 3; level >= 1; level -= 1)
      nested = `<DT><H3>L${level}</H3><DL><p>${nested}</DL><p>`
    const shallow = parse(`<DL><p>${nested}<DT><A HREF="https://top.example/">top</A></DL>`, {
      maxItems: 100,
      maxDepth: 2,
    })
    expect(shape(shallow.tree)).toEqual([{ L1: [{ L2: [] }] }, 'top https://top.example/'])
    expect(shallow.truncated).toBe(true)
  })

  it('stays linear on hostile input', () => {
    const size = 20 * 1024 * 1024
    const inputs = [
      '<A HREF=https://a.example/>'.repeat(size / 27),
      '<DL>'.repeat(size / 4),
      `<A HREF="${'x'.repeat(size)}`,
      '<!--'.repeat(size / 4),
      '&#x1F600;'.repeat(size / 9),
    ]
    for (const input of inputs) {
      const started = performance.now()
      const result = parse(input)
      expect(result.bookmarks + result.folders).toBeLessThanOrEqual(LIMITS.maxItems)
      expect(performance.now() - started).toBeLessThan(5_000)
    }
  })
})

describe('decodeBookmarkFile', () => {
  const bytes = (...parts: (string | number[])[]) =>
    Buffer.concat(
      parts.map((part) =>
        typeof part === 'string' ? Buffer.from(part, 'latin1') : Buffer.from(part),
      ),
    )

  it('reads UTF-8 with and without a byte-order mark', () => {
    expect(decodeBookmarkFile(Buffer.from('<A>café</A>', 'utf8'))).toBe('<A>café</A>')
    expect(decodeBookmarkFile(bytes([0xef, 0xbb, 0xbf], '<A>x</A>'))).toBe('<A>x</A>')
  })

  it('reads UTF-16 with a byte-order mark', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<A>é</A>', 'utf16le')])
    expect(decodeBookmarkFile(utf16)).toBe('<A>é</A>')
  })

  it('honours a declared legacy charset, and falls back to UTF-8 for unknown ones', () => {
    const latin = bytes(
      '<META CONTENT="text/html; charset=windows-1252"><A>caf',
      [0xe9, 0x80],
      '</A>',
    )
    expect(decodeBookmarkFile(latin)).toContain('café€')
    const unknown = bytes('<meta charset="x-made-up"><A>caf', [0xc3, 0xa9], '</A>')
    expect(decodeBookmarkFile(unknown)).toContain('café')
    // Invalid UTF-8 becomes U+FFFD instead of failing.
    expect(decodeBookmarkFile(bytes('<A>', [0xff], '</A>'))).toBe('<A>�</A>')
  })
})

describe('decodeEntities', () => {
  it('leaves text without entities alone', () => {
    expect(decodeEntities('plain')).toBe('plain')
    expect(decodeEntities('&#0;&#1114112;')).toBe('��')
  })
})

describe('writeNetscapeBookmarks', () => {
  const node = (fields: Partial<BookmarkTree> & Pick<BookmarkTree, 'id' | 'title'>) =>
    ({
      parentId: 1,
      kind: 'url',
      root: null,
      url: '',
      position: 0,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      ...fields,
    }) as BookmarkTree

  const roots = {
    bar: node({
      id: 1,
      parentId: null,
      root: 'bar',
      title: 'Bookmarks bar',
      kind: 'folder',
      children: [
        node({
          id: 3,
          title: '<script>alert("x")</script> & \'y\'',
          url: 'https://a.example/?a=1&b=2',
        }),
        node({
          id: 4,
          kind: 'folder',
          title: 'Folder "quoted"',
          children: [node({ id: 5, title: 'Inner', url: 'https://b.example/' })],
        }),
      ],
    }),
    other: node({
      id: 2,
      parentId: null,
      root: 'other',
      title: 'Other bookmarks',
      kind: 'folder',
      children: [node({ id: 6, title: 'O', url: 'http://c.example/' })],
    }),
  }

  it('escapes every title and URL', () => {
    const html = writeNetscapeBookmarks(roots)
    expect(html).toContain(
      '<A HREF="https://a.example/?a=1&amp;b=2" ADD_DATE="1700000000">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</A>',
    )
    expect(html).not.toContain('<script>')
    expect(html).toContain('PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>')
    expect(html.startsWith('<!DOCTYPE NETSCAPE-Bookmark-file-1>')).toBe(true)
  })

  it('round-trips through the parser', () => {
    const result = parse(writeNetscapeBookmarks(roots))
    expect(shape(result.tree)).toEqual([
      {
        'Bookmarks bar': [
          '<script>alert("x")</script> & \'y\' https://a.example/?a=1&b=2',
          { 'Folder "quoted"': ['Inner https://b.example/'] },
        ],
      },
      { 'Other bookmarks': ['O http://c.example/'] },
    ])
  })
})
