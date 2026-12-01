import { describe, expect, it } from 'vitest'
import {
  barDropAt,
  barKeyAction,
  droppedLinkText,
  droppedLinkTitle,
  droppedLinkUrl,
  isNoOpSlot,
  linkHtml,
  MAX_DROPPED_HTML_LENGTH,
  MAX_DROPPED_TITLE_LENGTH,
  type BarItemBox,
} from './bar-drop'

// Three items of 100 px with 2 px gaps from x = 10: a bookmark, a folder, a bookmark.
const items: BarItemBox[] = [
  { id: 1, kind: 'url', left: 10, width: 100 },
  { id: 2, kind: 'folder', left: 112, width: 100 },
  { id: 3, kind: 'url', left: 214, width: 100 },
]

describe('barDropAt', () => {
  it('splits bookmarks at their middle', () => {
    expect(barDropAt(items, 20, 10)).toEqual({ kind: 'slot', slot: 0, markerX: 9 })
    expect(barDropAt(items, 70, 10)).toEqual({ kind: 'slot', slot: 1, markerX: 111 })
    expect(barDropAt(items, 300, 10)).toEqual({ kind: 'slot', slot: 3, markerX: 315 })
  })

  it('drops into a folder in its middle half, beside it at its edges', () => {
    expect(barDropAt(items, 162, 10)).toEqual({ kind: 'into', folderId: 2 })
    expect(barDropAt(items, 137, 10)).toEqual({ kind: 'into', folderId: 2 })
    expect(barDropAt(items, 187, 10)).toEqual({ kind: 'into', folderId: 2 })
    expect(barDropAt(items, 120, 10)).toEqual({ kind: 'slot', slot: 1, markerX: 111 })
    expect(barDropAt(items, 205, 10)).toEqual({ kind: 'slot', slot: 2, markerX: 213 })
  })

  it('never drops a folder into itself', () => {
    expect(barDropAt(items, 162, 10, 2)).toEqual({ kind: 'slot', slot: 2, markerX: 213 })
    expect(barDropAt(items, 150, 10, 2)).toEqual({ kind: 'slot', slot: 1, markerX: 111 })
  })

  it('drops past the last item, and at the start of an empty bar', () => {
    expect(barDropAt(items, 900, 10)).toEqual({ kind: 'slot', slot: 3, markerX: 315 })
    // In a gap: the next item decides.
    expect(barDropAt(items, 111, 10)).toEqual({ kind: 'slot', slot: 1, markerX: 111 })
    expect(barDropAt([], 400, 10)).toEqual({ kind: 'slot', slot: 0, markerX: 10 })
    // Left of the first item.
    expect(barDropAt(items, 0, 10)).toEqual({ kind: 'slot', slot: 0, markerX: 9 })
  })

  it('knows drops that leave an item where it is', () => {
    expect(isNoOpSlot(1, 1)).toBe(true)
    expect(isNoOpSlot(1, 2)).toBe(true)
    expect(isNoOpSlot(1, 0)).toBe(false)
    expect(isNoOpSlot(1, 3)).toBe(false)
    expect(isNoOpSlot(null, 0)).toBe(false)
  })
})

describe('barKeyAction', () => {
  const key = (
    name: string,
    modifiers: Partial<Record<'shift' | 'alt' | 'ctrl' | 'meta', boolean>> = {},
  ) => ({
    key: name,
    shiftKey: modifiers.shift === true,
    altKey: modifiers.alt === true,
    ctrlKey: modifiers.ctrl === true,
    metaKey: modifiers.meta === true,
  })

  it('moves the focus with arrows, Home and End, without wrapping', () => {
    expect(barKeyAction(key('ArrowRight'), 0, 4, 'url')).toEqual({ kind: 'focus', index: 1 })
    expect(barKeyAction(key('ArrowRight'), 3, 4, 'overflow')).toEqual({ kind: 'focus', index: 3 })
    expect(barKeyAction(key('ArrowLeft'), 0, 4, 'url')).toEqual({ kind: 'focus', index: 0 })
    expect(barKeyAction(key('ArrowLeft'), 2, 4, 'folder')).toEqual({ kind: 'focus', index: 1 })
    expect(barKeyAction(key('Home'), 2, 4, 'url')).toEqual({ kind: 'focus', index: 0 })
    expect(barKeyAction(key('End'), 0, 4, 'url')).toEqual({ kind: 'focus', index: 3 })
  })

  it('opens a folder or "»" menu with Down, never a bookmark', () => {
    expect(barKeyAction(key('ArrowDown'), 1, 4, 'folder')).toEqual({ kind: 'menu' })
    expect(barKeyAction(key('ArrowDown'), 3, 4, 'overflow')).toEqual({ kind: 'menu' })
    expect(barKeyAction(key('ArrowDown'), 0, 4, 'url')).toBeNull()
  })

  it("opens an item's context menu with Shift+F10 or the context-menu key", () => {
    expect(barKeyAction(key('F10', { shift: true }), 0, 4, 'url')).toEqual({
      kind: 'context-menu',
    })
    expect(barKeyAction(key('ContextMenu'), 1, 4, 'folder')).toEqual({ kind: 'context-menu' })
    expect(barKeyAction(key('ContextMenu'), 3, 4, 'overflow')).toBeNull()
    expect(barKeyAction(key('F10'), 0, 4, 'url')).toBeNull()
  })

  it('leaves modified keys, Enter, Space and empty bars alone', () => {
    expect(barKeyAction(key('ArrowRight', { alt: true }), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key('ArrowRight', { meta: true }), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key('ArrowRight', { shift: true }), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key('F10', { shift: true, ctrl: true }), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key('Enter'), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key(' '), 0, 4, 'url')).toBeNull()
    expect(barKeyAction(key('ArrowRight'), 0, 0, 'url')).toBeNull()
  })
})

describe('dropped links', () => {
  it('takes the first http(s) URL of a uri-list, skipping comments', () => {
    expect(droppedLinkUrl('https://a.example/')).toBe('https://a.example/')
    expect(droppedLinkUrl('# a comment\r\n\r\n HTTP://b.example/x \r\nhttps://c.example/')).toBe(
      'HTTP://b.example/x',
    )
  })

  it('refuses other schemes and oversized URLs', () => {
    for (const list of [
      'javascript:alert(1)',
      'file:///etc/hosts',
      'dainamo://settings/',
      'data:text/html,<b>x</b>',
      'chrome://gpu',
      '',
      '# only a comment',
      `https://a.example/${'x'.repeat(8192)}`,
    ]) {
      expect(droppedLinkUrl(list), list.slice(0, 40)).toBeNull()
    }
    // The first URL decides: a later web URL does not rescue a bad first one.
    expect(droppedLinkUrl('javascript:alert(1)\nhttps://a.example/')).toBeNull()
  })

  it('collapses and cuts titles without splitting a surrogate pair', () => {
    expect(droppedLinkTitle('  Read\n\tthis   page ')).toBe('Read this page')
    const long = `${'x'.repeat(MAX_DROPPED_TITLE_LENGTH - 1)}😀tail`
    const cut = droppedLinkTitle(long)
    expect(cut).toBe('x'.repeat(MAX_DROPPED_TITLE_LENGTH - 1))
    expect(droppedLinkTitle('y'.repeat(100_000))).toHaveLength(MAX_DROPPED_TITLE_LENGTH)
  })
})

describe('droppedLinkText', () => {
  it("reads the first link's text as plain text", () => {
    expect(
      droppedLinkText(
        '<meta charset="utf-8"><A HREF="https://a.example/">Read <b>this</b> &amp; that</a>',
      ),
    ).toBe('Read this & that')
    expect(droppedLinkText('<a href="x">One</a><a href="y">Two</a>')).toBe('One')
    expect(droppedLinkText('<a href="x">caf&#233; &#x1F600; &lt;b&gt;</a>')).toBe('café 😀 <b>')
  })

  it('never yields markup, controls or surrogates, and gives up on odd input', () => {
    expect(droppedLinkText('<a href="x"><img src=x onerror=alert(1)>Hi</a>')).toBe('Hi')
    expect(droppedLinkText('<a href="x">a&#0;b&#x7;c&#xD800;d&#1114112;e</a>')).toBe('abcde')
    expect(droppedLinkText('<a href="x">unclosed <b')).toBe('unclosed ')
    expect(droppedLinkText('no link here')).toBe('')
    expect(droppedLinkText('')).toBe('')
    expect(droppedLinkText(`<a href="x">${'y'.repeat(MAX_DROPPED_HTML_LENGTH)}</a>`)).toBe('')
    expect(droppedLinkText('<a href="x">&unknown; &copy</a>')).toBe('&unknown; &copy')
  })
})

describe('linkHtml', () => {
  it('escapes the URL and title, and reads back as the same text', () => {
    const html = linkHtml('https://a.example/?q="x"&y=<1>', 'Tom & Jerry <script>')
    expect(html).toBe(
      '<a href="https://a.example/?q=&quot;x&quot;&amp;y=&lt;1&gt;">Tom &amp; Jerry &lt;script&gt;</a>',
    )
    expect(droppedLinkText(html)).toBe('Tom & Jerry <script>')
  })
})
