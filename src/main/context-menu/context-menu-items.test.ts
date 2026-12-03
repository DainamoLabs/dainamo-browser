import { describe, expect, it } from 'vitest'
import { SEARCH_ENGINES } from '@shared/search-engines'
import { MAX_SELECTION_INPUT_LENGTH } from './menu-text'
import {
  actsOnDocument,
  AI_SELECTION_INPUT_LENGTH,
  buildContextMenu,
  buildTabContextMenu,
  buildTabGroupContextMenu,
  canOpenFromPage,
  hostLabel,
  MAX_URL_LENGTH,
  type ContextMenuContext,
  type ContextMenuEntry,
  type ContextMenuInput,
} from './context-menu-items'

const noFlags = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: false,
}

const params = (overrides: Partial<ContextMenuInput> = {}): ContextMenuInput => ({
  x: 10,
  y: 20,
  linkURL: '',
  srcURL: '',
  mediaType: 'none',
  hasImageContents: false,
  isEditable: false,
  selectionText: '',
  misspelledWord: '',
  dictionarySuggestions: [],
  editFlags: noFlags,
  ...overrides,
})

const context = (overrides: Partial<ContextMenuContext> = {}): ContextMenuContext => ({
  surface: 'page',
  canGoBack: true,
  canGoForward: false,
  searchEngine: SEARCH_ENGINES.duckduckgo,
  askWhereToSave: false,
  allowInspect: false,
  canLearnWords: true,
  canPrint: false,
  ...overrides,
})

/** Item ids, with '-' for separators. */
const ids = (entries: readonly ContextMenuEntry[]) =>
  entries.map((entry) => (entry.type === 'separator' ? '-' : entry.id))

const find = (entries: readonly ContextMenuEntry[], id: string) => {
  const entry = entries.find((candidate) => candidate.type === 'item' && candidate.id === id)
  if (entry?.type !== 'item') throw new Error(`no item ${id}`)
  return entry
}

describe('buildContextMenu: the page', () => {
  it('offers back, forward and reload with nothing under the pointer', () => {
    const menu = buildContextMenu(params(), context())
    expect(ids(menu)).toEqual(['back', 'forward', 'reload'])
    expect(find(menu, 'back').enabled).toBe(true)
    expect(find(menu, 'forward').enabled).toBe(false)
    expect(find(menu, 'reload').action).toEqual({ kind: 'navigate', command: 'reload' })
  })

  it('offers Print… for printable pages (D-045)', () => {
    const menu = buildContextMenu(params(), context({ canPrint: true, allowInspect: true }))
    expect(ids(menu)).toEqual(['back', 'forward', 'reload', '-', 'print', '-', 'inspect'])
    expect(find(menu, 'print').action).toEqual({ kind: 'print' })
    // Only for the page itself, not over a link, an image, a field or a selection.
    expect(
      ids(buildContextMenu(params({ linkURL: 'https://a.example/' }), context({ canPrint: true }))),
    ).not.toContain('print')
    expect(
      ids(buildContextMenu(params(), context({ canPrint: true, surface: 'browser-ui' }))),
    ).not.toContain('print')
  })

  it('adds Inspect only when allowed (unpackaged runs)', () => {
    expect(ids(buildContextMenu(params(), context({ allowInspect: true })))).toEqual([
      'back',
      'forward',
      'reload',
      '-',
      'inspect',
    ])
    expect(
      find(buildContextMenu(params(), context({ allowInspect: true })), 'inspect').action,
    ).toEqual({ kind: 'inspect', x: 10, y: 20 })
  })
})

describe('buildContextMenu: links', () => {
  it('opens web links in a background tab and copies their address', () => {
    const menu = buildContextMenu(params({ linkURL: 'https://other.example/x' }), context())
    expect(ids(menu)).toEqual(['open-link', 'copy-link'])
    expect(find(menu, 'open-link').action).toEqual({
      kind: 'open-in-background',
      url: 'https://other.example/x',
    })
    expect(find(menu, 'copy-link').action).toEqual({
      kind: 'copy-text',
      text: 'https://other.example/x',
    })
  })

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'dainamo://settings/',
    'dainamo://ui/',
    'data:text/html,<script>1</script>',
    'blob:https://site.example/1234',
    'chrome://settings',
    'view-source:https://site.example/',
    'mailto:someone@example.com',
    'not a url',
  ])('never offers to open %s from a web page, only to copy it', (linkURL) => {
    const menu = buildContextMenu(params({ linkURL }), context())
    expect(ids(menu)).toEqual(['copy-link'])
  })

  it('never opens internal links in new tabs, as internal pages never open popups to them', () => {
    // A page's own dainamo: links open in place; window.open and target=_blank to them are
    // denied too (TabManager.onWindowOpen), so the menu does not offer them.
    for (const linkURL of ['dainamo://bookmarks/', 'dainamo://ui/']) {
      expect(ids(buildContextMenu(params({ linkURL }), context()))).toEqual(['copy-link'])
    }
  })

  it('ignores link and image URLs longer than Chromium allows', () => {
    const long = `https://a.example/${'x'.repeat(MAX_URL_LENGTH)}`
    const menu = buildContextMenu(
      params({ linkURL: long, srcURL: long, mediaType: 'image' }),
      context(),
    )
    expect(ids(menu)).toEqual(['back', 'forward', 'reload'])
  })
})

describe('buildContextMenu: images', () => {
  const image = params({
    mediaType: 'image',
    srcURL: 'https://cdn.example/cat.png',
    hasImageContents: true,
  })

  it('opens, saves, copies and copies the address of an image', () => {
    const menu = buildContextMenu(image, context())
    expect(ids(menu)).toEqual(['open-image', 'save-image', 'copy-image', 'copy-image-address'])
    expect(find(menu, 'save-image')).toMatchObject({
      label: 'Save Image',
      action: { kind: 'save-url', url: 'https://cdn.example/cat.png' },
    })
    expect(find(menu, 'copy-image').action).toEqual({ kind: 'copy-image-at', x: 10, y: 20 })
    expect(
      find(buildContextMenu(image, context({ askWhereToSave: true })), 'save-image').label,
    ).toBe('Save Image As…')
  })

  it('saves but never opens a data: image, and disables copying an image not loaded', () => {
    const menu = buildContextMenu(
      params({ mediaType: 'image', srcURL: 'data:image/png;base64,AAAA', hasImageContents: false }),
      context(),
    )
    expect(ids(menu)).toEqual(['save-image', 'copy-image', 'copy-image-address'])
    expect(find(menu, 'copy-image').enabled).toBe(false)
  })

  it('shows link items before image items for a linked image', () => {
    const menu = buildContextMenu({ ...image, linkURL: 'https://site.example/big' }, context())
    expect(ids(menu)).toEqual([
      'open-link',
      'copy-link',
      '-',
      'open-image',
      'save-image',
      'copy-image',
      'copy-image-address',
    ])
  })

  it('never saves javascript: or blob: sources', () => {
    for (const srcURL of ['javascript:1', 'blob:https://site.example/1', 'file:///x.png']) {
      const menu = buildContextMenu(params({ mediaType: 'image', srcURL }), context())
      expect(ids(menu)).toEqual(['copy-image', 'copy-image-address'])
    }
  })
})

describe('buildContextMenu: selections', () => {
  it('copies and searches the selection with the configured engine, in a background tab', () => {
    const menu = buildContextMenu(
      params({ selectionText: '  cheap\nflights  ', editFlags: { ...noFlags, canCopy: true } }),
      context({ searchEngine: { name: 'Fixture Search', template: 'http://127.0.0.1:1/s?q=%s' } }),
    )
    expect(ids(menu)).toEqual(['copy', '-', 'search'])
    expect(find(menu, 'copy')).toMatchObject({
      enabled: true,
      action: { kind: 'edit', command: 'copy' },
    })
    expect(find(menu, 'search')).toMatchObject({
      label: 'Search Fixture Search for “cheap flights”',
      action: { kind: 'open-in-background', url: 'http://127.0.0.1:1/s?q=cheap%20flights' },
    })
  })

  it('sanitizes and truncates the selection in the label, and bounds the query', () => {
    const selection = `\u202Etxt.exe ${'word '.repeat(400)}`
    const menu = buildContextMenu(params({ selectionText: selection }), context())
    const search = find(menu, 'search')
    expect(search.label).toBe('Search DuckDuckGo for “txt.exe word word word word wor…”')
    expect(search.label).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/)
    if (search.action.kind !== 'open-in-background') throw new Error('wrong action')
    const query = new URL(search.action.url).searchParams.get('q') ?? ''
    expect(query.startsWith('txt.exe word')).toBe(true)
    expect(query.length).toBeLessThanOrEqual(1000)
  })

  it('escapes ampersands of the engine name and selection', () => {
    const menu = buildContextMenu(
      params({ selectionText: 'R&D' }),
      context({ searchEngine: { name: 'A&B', template: 'https://s.example/?q=%s' } }),
    )
    expect(find(menu, 'search').label).toBe('Search A&&B for “R&&D”')
  })

  it('offers Go to for a selection that is a web address, labelled with its host', () => {
    const menu = buildContextMenu(params({ selectionText: ' example.com/path ' }), context())
    expect(ids(menu)).toEqual(['copy', '-', 'go-to', 'search'])
    expect(find(menu, 'go-to')).toMatchObject({
      label: 'Go to example.com',
      action: { kind: 'open-in-background', url: 'https://example.com/path' },
    })
  })

  it('cuts a long host from the left in Go to, keeping its registrable end', () => {
    const url = `https://accounts.google.com.${'long-sub.'.repeat(6)}evil.example/login`
    const menu = buildContextMenu(params({ selectionText: url }), context())
    const label = find(menu, 'go-to').label
    expect(label.startsWith('Go to …')).toBe(true)
    expect(label.endsWith('.evil.example')).toBe(true)
    expect(label).not.toContain('accounts.google.com')
    expect(hostLabel('https://xn--80ak6aa92e.com/')).toBe('xn--80ak6aa92e.com')
  })

  it('never turns a cut-off long selection into Go to', () => {
    const selectionText = `example.com/${'a'.repeat(5000)}`
    expect(ids(buildContextMenu(params({ selectionText }), context()))).not.toContain('go-to')
  })

  it('looks at a bounded prefix of a huge selection only (a page can select megabytes)', () => {
    // Electron hands over the whole selection: 20 million characters when a page selects a
    // big body. Scanning it all took seconds on the main process.
    const huge = `start ${'\u200B word'.repeat(4_000_000)}`
    // Timed against the same selection cut to the length that is looked at, so the check
    // does not depend on the machine's speed (a fixed 50 ms failed on a CI runner): scanning
    // it all made the huge one take ~50 times as long (measured).
    const fastest = (text: string) => {
      let best = Infinity
      let menu: ReturnType<typeof buildContextMenu> = []
      for (let i = 0; i < 3; i += 1) {
        const started = performance.now()
        menu = buildContextMenu(params({ selectionText: text }), context())
        best = Math.min(best, performance.now() - started)
      }
      return { menu, ms: best }
    }
    const atLimit = fastest(huge.slice(0, MAX_SELECTION_INPUT_LENGTH))
    const whole = fastest(huge)
    expect(ids(whole.menu)).toEqual(['copy', '-', 'search'])
    expect(find(whole.menu, 'search').label).toBe(
      'Search DuckDuckGo for “start word word word word word…”',
    )
    expect(whole.ms).toBeLessThan(atLimit.ms * 5 + 10)
  })

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'dainamo://settings', 'two words.com'])(
    'never offers Go to for %s',
    (selectionText) => {
      expect(ids(buildContextMenu(params({ selectionText }), context()))).not.toContain('go-to')
    },
  )

  it('has no search for a selection of only invisible characters', () => {
    const menu = buildContextMenu(params({ selectionText: '\u200B\u202E' }), context())
    expect(ids(menu)).toEqual(['back', 'forward', 'reload'])
  })
})

describe('buildContextMenu: editable fields', () => {
  it('enables edit commands from the edit flags', () => {
    const menu = buildContextMenu(
      params({
        isEditable: true,
        editFlags: { ...noFlags, canPaste: true, canSelectAll: true, canUndo: true },
      }),
      context(),
    )
    expect(ids(menu)).toEqual([
      'undo',
      'redo',
      '-',
      'cut',
      'copy',
      'paste',
      'paste-and-match-style',
      'select-all',
    ])
    const enabled = menu.flatMap((entry) =>
      entry.type === 'item' && entry.enabled ? [entry.id] : [],
    )
    expect(enabled).toEqual(['undo', 'paste', 'paste-and-match-style', 'select-all'])
  })

  it('puts spelling suggestions and Add to Dictionary first', () => {
    const menu = buildContextMenu(
      params({
        isEditable: true,
        misspelledWord: 'wrold',
        dictionarySuggestions: ['world', 'would', 'wold', 'word', 'worlds', 'wield'],
      }),
      context(),
    )
    expect(ids(menu).slice(0, 7)).toEqual([
      'suggestion-0',
      'suggestion-1',
      'suggestion-2',
      'suggestion-3',
      'suggestion-4',
      'add-to-dictionary',
      '-',
    ])
    expect(find(menu, 'suggestion-0')).toMatchObject({
      label: 'world',
      action: { kind: 'replace-misspelling', word: 'world' },
    })
    expect(find(menu, 'add-to-dictionary').action).toEqual({
      kind: 'add-to-dictionary',
      word: 'wrold',
    })
  })

  it('never offers to learn a word in a private window', () => {
    const menu = buildContextMenu(
      params({ isEditable: true, misspelledWord: 'wrold', dictionarySuggestions: ['world'] }),
      context({ canLearnWords: false }),
    )
    expect(ids(menu).slice(0, 2)).toEqual(['suggestion-0', '-'])
    expect(ids(menu)).not.toContain('add-to-dictionary')
  })

  it('says when there are no suggestions', () => {
    const menu = buildContextMenu(params({ isEditable: true, misspelledWord: 'qzxv' }), context())
    expect(find(menu, 'no-suggestions').enabled).toBe(false)
    expect(ids(menu).slice(0, 2)).toEqual(['no-suggestions', 'add-to-dictionary'])
  })

  it('searches a selection inside a field too', () => {
    const menu = buildContextMenu(params({ isEditable: true, selectionText: 'kiwi' }), context())
    expect(ids(menu).at(-1)).toBe('search')
  })
})

describe('buildContextMenu: the browser UI', () => {
  const ui = context({ surface: 'browser-ui', allowInspect: true })

  it('offers only editing for its fields (no page, search or Inspect items)', () => {
    const menu = buildContextMenu(params({ isEditable: true, selectionText: 'example.com' }), ui)
    expect(ids(menu)).toEqual([
      'undo',
      'redo',
      '-',
      'cut',
      'copy',
      'paste',
      'paste-and-match-style',
      'select-all',
    ])
  })

  it('offers nothing outside its fields except copying a selection', () => {
    expect(buildContextMenu(params(), ui)).toEqual([])
    expect(ids(buildContextMenu(params({ selectionText: 'x' }), ui))).toEqual(['copy'])
    expect(ids(buildContextMenu(params({ linkURL: 'https://a.example/' }), ui))).toEqual([])
  })
})

describe('canOpenFromPage', () => {
  it('opens web pages only, as window.open may', () => {
    expect(canOpenFromPage('https://a.example/')).toBe(true)
    expect(canOpenFromPage('http://127.0.0.1:8080/x')).toBe(true)
    expect(canOpenFromPage('about:blank')).toBe(false)
    expect(canOpenFromPage('dainamo://history/')).toBe(false)
    expect(canOpenFromPage('https://')).toBe(false)
    expect(canOpenFromPage('')).toBe(false)
  })
})

describe('actsOnDocument', () => {
  it('requires the same document for live-document actions only', () => {
    expect(actsOnDocument({ kind: 'open-in-background', url: 'https://a.example/' })).toBe(false)
    expect(actsOnDocument({ kind: 'copy-text', text: 'x' })).toBe(false)
    expect(actsOnDocument({ kind: 'save-url', url: 'https://a.example/i.png' })).toBe(false)
    expect(actsOnDocument({ kind: 'add-to-dictionary', word: 'x' })).toBe(false)
    expect(actsOnDocument({ kind: 'edit', command: 'paste' })).toBe(true)
    expect(actsOnDocument({ kind: 'copy-image-at', x: 1, y: 1 })).toBe(true)
    expect(actsOnDocument({ kind: 'replace-misspelling', word: 'x' })).toBe(true)
    expect(actsOnDocument({ kind: 'navigate', command: 'back' })).toBe(true)
  })
})

describe('buildTabContextMenu', () => {
  const base = {
    othersToClose: 0,
    rightToClose: 0,
    canReopen: false,
    canMove: false,
    pinned: false,
    muted: false,
  }
  const enabled = (entries: ReturnType<typeof buildTabContextMenu>) =>
    Object.fromEntries(
      entries.flatMap((entry) => (entry.type === 'item' ? [[entry.id, entry.enabled]] : [])),
    )

  it('enables closing others and to the right only when there are such tabs', () => {
    expect(enabled(buildTabContextMenu(base))).toEqual({
      'new-tab-to-right': true,
      'new-group': true,
      reload: true,
      duplicate: true,
      'move-to-new-window': false,
      pin: true,
      mute: true,
      // No site (a dainamo:// page): nothing to mute.
      'mute-site': false,
      close: true,
      'close-others': false,
      'close-to-right': false,
      'reopen-closed': false,
    })
    expect(
      enabled(
        buildTabContextMenu({
          ...base,
          othersToClose: 2,
          rightToClose: 1,
          canReopen: true,
          canMove: true,
        }),
      ),
    ).toMatchObject({
      'move-to-new-window': true,
      'close-others': true,
      'close-to-right': true,
      'reopen-closed': true,
    })
  })

  it('offers unpin and unmute for pinned and muted tabs', () => {
    const labels = buildTabContextMenu({ ...base, pinned: true, muted: true }).flatMap((entry) =>
      entry.type === 'item' ? [entry.label] : [],
    )
    expect(labels).toContain('Unpin Tab')
    expect(labels).toContain('Unmute Tab')
    expect(labels).not.toContain('Pin Tab')
    expect(labels).not.toContain('Mute Tab')
  })

  it('offers the other groups, and leaving its own, for a grouped tab (D-064)', () => {
    const entries = buildTabContextMenu({
      ...base,
      groupId: 2,
      groups: [
        { id: 1, name: 'Trip & plans', color: 'blue' },
        { id: 2, name: 'Work', color: 'red' },
        { id: 3, name: '', color: 'green' },
      ],
    })
    const submenu = entries.find((entry) => entry.type === 'submenu')
    expect(submenu).toMatchObject({ label: 'Add Tab to Group' })
    expect(
      submenu?.type === 'submenu' ? submenu.items.map((item) => [item.id, item.label]) : [],
    ).toEqual([
      // Labels escape '&' (a native menu would read it as a mnemonic).
      ['add-to-group:1', 'Trip && plans'],
      ['add-to-group:3', 'Green group'],
    ])
    expect(enabled(entries)).toMatchObject({ 'new-group': true, 'remove-from-group': true })
    // An ungrouped tab in a window without groups gets no submenu.
    const plain = buildTabContextMenu(base)
    expect(plain.some((entry) => entry.type === 'submenu')).toBe(false)
    expect(enabled(plain)).not.toHaveProperty('remove-from-group')
  })

  it("mutes or unmutes the tab's site (D-067)", () => {
    expect(enabled(buildTabContextMenu({ ...base, site: { muted: false } }))).toMatchObject({
      'mute-site': true,
    })
    expect(enabled(buildTabContextMenu({ ...base, site: { muted: true } }))).toMatchObject({
      'unmute-site': true,
    })
  })

  it('offers "Organize Tabs with AI…" after the group items when wired (P3-4)', () => {
    const entries = buildTabContextMenu({ ...base, organize: { enabled: true } })
    const ids = entries.flatMap((entry) => (entry.type === 'item' ? [entry.id] : []))
    expect(ids.slice(0, 3)).toEqual(['new-tab-to-right', 'new-group', 'organize-tabs'])
    expect(entries.find((entry) => entry.type === 'item' && entry.id === 'organize-tabs')).toEqual({
      type: 'item',
      id: 'organize-tabs',
      label: 'Organize Tabs with AI…',
      enabled: true,
    })
    expect(enabled(buildTabContextMenu({ ...base, organize: { enabled: false } }))).toMatchObject({
      'organize-tabs': false,
    })
    expect(enabled(buildTabContextMenu(base))).not.toHaveProperty('organize-tabs')
  })
})

describe('buildTabGroupContextMenu', () => {
  it('offers rename, the eight colours (current one checked), ungroup, close and move', () => {
    const entries = buildTabGroupContextMenu({ color: 'cyan', canMove: false })
    const items = entries.flatMap((entry) => (entry.type === 'item' ? [entry] : []))
    expect(items.map((item) => [item.id, item.enabled])).toEqual([
      ['rename', true],
      ['new-tab-in-group', true],
      ['move-group-to-new-window', false],
      ['ungroup', true],
      ['close-group', true],
    ])
    const colours = entries.find((entry) => entry.type === 'submenu')
    expect(colours?.type === 'submenu' ? colours.items.length : 0).toBe(8)
    expect(
      colours?.type === 'submenu' ? colours.items.filter((item) => item.checked === true) : [],
    ).toMatchObject([{ id: 'color:cyan', label: 'Cyan' }])
    expect(
      buildTabGroupContextMenu({ color: 'grey', canMove: true }).some(
        (entry) =>
          entry.type === 'item' && entry.id === 'move-group-to-new-window' && entry.enabled,
      ),
    ).toBe(true)
  })
})

describe('buildContextMenu: AI actions (P2-3, D-123)', () => {
  const ai = { language: 'German', topFrame: true }
  const submenu = (entries: readonly ContextMenuEntry[]) => {
    const entry = entries.find((candidate) => candidate.type === 'submenu')
    if (entry?.type !== 'submenu') throw new Error('no AI submenu')
    return entry
  }

  it('offers Summarize on a web page, only where main allows AI', () => {
    expect(ids(buildContextMenu(params(), context({ ai })))).toContain('ai-summarize')
    expect(find(buildContextMenu(params(), context({ ai })), 'ai-summarize').action).toEqual({
      kind: 'ai',
      request: { kind: 'summarize' },
    })
    // Internal pages, error pages and the browser UI get no AI context.
    expect(ids(buildContextMenu(params(), context()))).not.toContain('ai-summarize')
    expect(ids(buildContextMenu(params(), context({ ai: null })))).not.toContain('ai-summarize')
  })

  it('offers the selection actions with the selection from the menu params', () => {
    const menu = buildContextMenu(params({ selectionText: 'Bonjour le monde' }), context({ ai }))
    const group = submenu(menu)
    expect(group.label).toBe('Dainamo AI')
    expect(ids(group.items)).toEqual([
      'ai-explain',
      'ai-translate',
      'ai-rewrite',
      '-',
      'ai-ask-selection',
    ])
    expect(find(group.items, 'ai-translate').label).toBe('Translate to German')
    expect(find(group.items, 'ai-explain').action).toEqual({
      kind: 'ai',
      request: { kind: 'selection', action: 'explain', text: 'Bonjour le monde' },
    })
    expect(ids(menu)).not.toContain('ai-summarize')
  })

  it('bounds the selection it carries and sanitizes the language label', () => {
    const menu = buildContextMenu(
      params({ selectionText: 'w'.repeat(100_000) }),
      context({ ai: { language: 'Ger\u202eman\n&x', topFrame: true } }),
    )
    const group = submenu(menu)
    const action = find(group.items, 'ai-rewrite').action
    const text =
      action.kind === 'ai' && action.request.kind === 'selection' ? action.request.text : ''
    expect(text).toHaveLength(AI_SELECTION_INPUT_LENGTH)
    expect(find(group.items, 'ai-translate').label).not.toMatch(/[\u202e\n]/)
  })

  it('offers selection actions in the top frame only', () => {
    const menu = buildContextMenu(
      params({ selectionText: 'framed text' }),
      context({ ai: { language: 'German', topFrame: false } }),
    )
    expect(menu.some((entry) => entry.type === 'submenu')).toBe(false)
    expect(ids(menu)).toContain('search')
  })

  it('never offers them in an editable field (the user’s own typing)', () => {
    const menu = buildContextMenu(
      params({ selectionText: 'my draft', isEditable: true }),
      context({ ai }),
    )
    expect(menu.some((entry) => entry.type === 'submenu')).toBe(false)
  })
})
