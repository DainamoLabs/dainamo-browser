import { searchUrl } from '@shared/search-engines'
import {
  MAX_TAB_GROUP_NAME_LENGTH,
  TAB_GROUP_COLOR_LABELS,
  TAB_GROUP_COLORS,
  type TabGroupColor,
} from '@shared/tab-groups'
import { isNewTabTarget, isOpenableUrl } from '@shared/security/openable-url'
import { classifyInput } from '@shared/url/classify-input'
import { MAX_LANGUAGE_NAME_LENGTH, MAX_SELECTION_TEXT_LENGTH } from '@shared/page-context'
import {
  cleanText,
  MAX_SELECTION_INPUT_LENGTH,
  menuLabelText,
  prefix,
  selectionQuery,
} from './menu-text'

/**
 * Context menus (docs/architecture.md, "Context menus"): pure functions from what was
 * right-clicked to menu entries. `context-menu.ts` turns entries into a native menu and
 * performs their actions; nothing here touches Electron.
 */

/**
 * The parts of Electron's `ContextMenuParams` the menus use. All of it comes from the page,
 * so `buildContextMenu` bounds every string before looking at it.
 */
export interface ContextMenuInput {
  /** Where the menu opened, in the webContents' coordinates. */
  readonly x: number
  readonly y: number
  readonly linkURL: string
  readonly srcURL: string
  /** 'none', 'image', 'audio', 'video', 'canvas', 'file' or 'plugin'. */
  readonly mediaType: string
  readonly hasImageContents: boolean
  readonly isEditable: boolean
  readonly selectionText: string
  readonly misspelledWord: string
  readonly dictionarySuggestions: readonly string[]
  readonly editFlags: {
    readonly canUndo: boolean
    readonly canRedo: boolean
    readonly canCut: boolean
    readonly canCopy: boolean
    readonly canPaste: boolean
    readonly canSelectAll: boolean
  }
}

export interface ContextMenuContext {
  /** A tab's page (web or internal), or the browser UI's own fields. */
  readonly surface: 'page' | 'browser-ui'
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  /** The configured search engine (its name is shown, its template used). */
  readonly searchEngine: { readonly name: string; readonly template: string }
  /** "Ask where to save each file" (the image item's label says whether a dialog follows). */
  readonly askWhereToSave: boolean
  /** Unpackaged (development) runs only: "Inspect" opens DevTools on the page. */
  readonly allowInspect: boolean
  /** The page can be printed (not the new-tab page, an error or a crash panel; D-045). */
  readonly canPrint: boolean
  /**
   * "Add to Dictionary" is offered. Never in a private window (D-051): the word would be
   * written to the profile's dictionary (and, on macOS, the user's system dictionary).
   */
  readonly canLearnWords: boolean
  /**
   * The AI items (P2-3, D-122, D-123): offered on web (http(s)) pages that show no error
   * panel, with the language "Translate to …" names; null elsewhere (internal pages, the
   * browser UI).
   */
  readonly ai?: {
    readonly language: string
    /**
     * Whether the menu opened in the top frame: selection actions are offered only there,
     * like page reads (D-120, D-123).
     */
    readonly topFrame: boolean
  } | null
}

/** What an AI item asks of the sidebar (P2-3). */
export type AiMenuRequest =
  | { readonly kind: 'summarize' }
  | {
      readonly kind: 'selection'
      readonly action: 'explain' | 'translate' | 'rewrite' | 'ask'
      /** A bounded prefix of the selection from the menu's parameters (D-123). */
      readonly text: string
    }

export type EditCommand =
  'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'selectAll'

export type ContextAction =
  /** A new background tab next to the page's tab, as a middle click would open. */
  | { readonly kind: 'open-in-background'; readonly url: string }
  | { readonly kind: 'copy-text'; readonly text: string }
  /** Downloads `url` through the download pipeline (Save Image). */
  | { readonly kind: 'save-url'; readonly url: string }
  | { readonly kind: 'copy-image-at'; readonly x: number; readonly y: number }
  | { readonly kind: 'edit'; readonly command: EditCommand }
  | { readonly kind: 'replace-misspelling'; readonly word: string }
  | { readonly kind: 'add-to-dictionary'; readonly word: string }
  | { readonly kind: 'navigate'; readonly command: 'back' | 'forward' | 'reload' }
  | { readonly kind: 'inspect'; readonly x: number; readonly y: number }
  /** The system print dialog for the page (D-045). */
  | { readonly kind: 'print' }
  /** An AI sidebar action on the page or its selection (P2-3). */
  | { readonly kind: 'ai'; readonly request: AiMenuRequest }

export type ContextMenuEntry =
  | {
      readonly type: 'item'
      /** Stable id (tests find items by it). */
      readonly id: string
      readonly label: string
      readonly enabled: boolean
      readonly action: ContextAction
    }
  | {
      readonly type: 'submenu'
      readonly id: string
      readonly label: string
      readonly items: readonly ContextMenuEntry[]
    }
  | { readonly type: 'separator' }

/**
 * Whether an action works on the live document (its selection, focused field, the point
 * clicked) rather than on data captured when the menu opened. Those run only if the page has
 * not changed since; a captured URL or word is fine to use after a navigation.
 */
export function actsOnDocument(action: ContextAction): boolean {
  switch (action.kind) {
    case 'open-in-background':
    case 'copy-text':
    case 'save-url':
    case 'add-to-dictionary':
      return false
    default:
      return true
  }
}

/**
 * The part of a selection an AI item takes (UTF-16 code units): one more than the bound
 * (`MAX_SELECTION_TEXT_LENGTH`) so main can tell it was cut.
 */
export const AI_SELECTION_INPUT_LENGTH = MAX_SELECTION_TEXT_LENGTH + 1

/** Characters of the selection shown in "Search … for “…”". */
const SELECTION_LABEL_LENGTH = 32
/** Characters of a host shown in "Go to …". */
const HOST_LABEL_LENGTH = 40
/** Characters of a search engine's name shown in a label. */
const ENGINE_LABEL_LENGTH = 40
/** Spelling suggestions offered at most. */
const MAX_SUGGESTIONS = 5
/** Longer words (from the page) are not replaced or added to the dictionary. */
const MAX_WORD_LENGTH = 100
/** A selection longer than this is not considered for "Go to". */
const MAX_GO_TO_LENGTH = 2048
/** Chromium's own URL length limit (`url::kMaxURLChars`); longer link or image URLs are ignored. */
export const MAX_URL_LENGTH = 2 * 1024 * 1024
/** Suggestions looked at (before empty or overlong ones are dropped). */
const MAX_SUGGESTIONS_SCANNED = 4 * MAX_SUGGESTIONS

/**
 * Whether "Open Link in New Tab" (or "Open Image in New Tab") may open `url`: the same rule
 * as `window.open` and `target=_blank` (`isNewTabTarget`), web pages only. Internal pages'
 * own `dainamo:` links are not opened in new tabs, as their popups are not.
 */
export function canOpenFromPage(url: string): boolean {
  return url !== 'about:blank' && isNewTabTarget(url)
}

/** Images Save Image downloads: web URLs and inline data: images. */
export function isSavableImageUrl(url: string): boolean {
  return /^(?:https?:\/\/|data:image\/)/i.test(url)
}

/** The http(s) URL a selection names, if it reads as one (for "Go to …"). */
function goToUrlOf(selection: string, template: string): string | null {
  const text = selection.trim()
  if (text === '' || /\s/.test(text)) return null
  const classified = classifyInput(text, template)
  if (classified?.kind !== 'url' || !/^https?:\/\//i.test(classified.url)) return null
  return isOpenableUrl(classified.url) ? classified.url : null
}

/**
 * A URL's host for a label, cut from the left when long so its registrable end stays
 * visible (`…evil.example`, never `accounts.google.com…`), as the browser UI's OriginText.
 */
export function hostLabel(url: string): string {
  const host = new URL(url).hostname
  const chars = Array.from(host)
  return chars.length <= HOST_LABEL_LENGTH
    ? host
    : `…${chars.slice(chars.length - (HOST_LABEL_LENGTH - 1)).join('')}`
}

/** The search URL for a selection, or null without a usable engine or query. */
function searchUrlOf(selection: string, template: string): string | null {
  const query = selectionQuery(selection)
  if (query === '') return null
  try {
    return searchUrl(template, query)
  } catch {
    // Settings only hold valid templates; an invalid one just means no search item.
    return null
  }
}

const item = (
  id: string,
  label: string,
  action: ContextAction,
  enabled = true,
): ContextMenuEntry => ({ type: 'item', id, label, enabled, action })

/** Separators between non-empty groups only. */
function joinGroups(groups: readonly (readonly ContextMenuEntry[])[]): ContextMenuEntry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ type: 'separator' } as const, ...group]))
}

/** The menu for a right click in a page or in one of the browser UI's fields. */
export function buildContextMenu(
  input: ContextMenuInput,
  context: ContextMenuContext,
): ContextMenuEntry[] {
  const page = context.surface === 'page'
  // A page can hand over megabytes (it may select its whole body): look at bounded prefixes
  // only, so a right click never blocks the main process.
  const selectionText = prefix(input.selectionText, MAX_SELECTION_INPUT_LENGTH)
  const selection = cleanText(selectionText)
  const linkURL = input.linkURL.length <= MAX_URL_LENGTH ? input.linkURL : ''
  const srcURL = input.srcURL.length <= MAX_URL_LENGTH ? input.srcURL : ''
  const groups: ContextMenuEntry[][] = []

  // Spelling, first (as in Chrome and Safari).
  const word = input.misspelledWord
  if (input.isEditable && word !== '' && word.length <= MAX_WORD_LENGTH) {
    const suggestions = input.dictionarySuggestions
      .slice(0, MAX_SUGGESTIONS_SCANNED)
      .filter((suggestion) => suggestion !== '' && suggestion.length <= MAX_WORD_LENGTH)
      .slice(0, MAX_SUGGESTIONS)
    groups.push([
      ...(suggestions.length === 0
        ? [item('no-suggestions', 'No Guesses Found', { kind: 'edit', command: 'copy' }, false)]
        : suggestions.map((suggestion, index) =>
            item(`suggestion-${String(index)}`, menuLabelText(suggestion, MAX_WORD_LENGTH), {
              kind: 'replace-misspelling',
              word: suggestion,
            }),
          )),
      ...(context.canLearnWords
        ? [item('add-to-dictionary', 'Add to Dictionary', { kind: 'add-to-dictionary', word })]
        : []),
    ])
  }

  if (page && linkURL !== '') {
    groups.push([
      ...(canOpenFromPage(linkURL)
        ? [item('open-link', 'Open Link in New Tab', { kind: 'open-in-background', url: linkURL })]
        : []),
      item('copy-link', 'Copy Link Address', { kind: 'copy-text', text: linkURL }),
    ])
  }

  const image = page && input.mediaType === 'image' && srcURL !== ''
  if (image) {
    groups.push([
      ...(canOpenFromPage(srcURL)
        ? [
            item('open-image', 'Open Image in New Tab', {
              kind: 'open-in-background',
              url: srcURL,
            }),
          ]
        : []),
      ...(isSavableImageUrl(srcURL)
        ? [
            item('save-image', context.askWhereToSave ? 'Save Image As…' : 'Save Image', {
              kind: 'save-url',
              url: srcURL,
            }),
          ]
        : []),
      item(
        'copy-image',
        'Copy Image',
        { kind: 'copy-image-at', x: input.x, y: input.y },
        input.hasImageContents,
      ),
      item('copy-image-address', 'Copy Image Address', { kind: 'copy-text', text: srcURL }),
    ])
  }

  const flags = input.editFlags
  if (input.isEditable) {
    groups.push([
      item('undo', 'Undo', { kind: 'edit', command: 'undo' }, flags.canUndo),
      item('redo', 'Redo', { kind: 'edit', command: 'redo' }, flags.canRedo),
    ])
    groups.push([
      item('cut', 'Cut', { kind: 'edit', command: 'cut' }, flags.canCut),
      item('copy', 'Copy', { kind: 'edit', command: 'copy' }, flags.canCopy),
      item('paste', 'Paste', { kind: 'edit', command: 'paste' }, flags.canPaste),
      item(
        'paste-and-match-style',
        'Paste and Match Style',
        { kind: 'edit', command: 'pasteAndMatchStyle' },
        flags.canPaste,
      ),
      item('select-all', 'Select All', { kind: 'edit', command: 'selectAll' }, flags.canSelectAll),
    ])
  } else if (selection !== '') {
    groups.push([item('copy', 'Copy', { kind: 'edit', command: 'copy' }, flags.canCopy)])
  }

  if (page && selection !== '') {
    const searches: ContextMenuEntry[] = []
    // The whole selection must be the address (a long one cut short must not become one).
    const goTo =
      input.selectionText.length <= MAX_GO_TO_LENGTH
        ? goToUrlOf(selection, context.searchEngine.template)
        : null
    if (goTo !== null) {
      searches.push(
        item('go-to', `Go to ${menuLabelText(hostLabel(goTo), HOST_LABEL_LENGTH)}`, {
          kind: 'open-in-background',
          url: goTo,
        }),
      )
    }
    const search = searchUrlOf(selectionText, context.searchEngine.template)
    if (search !== null) {
      const engine = menuLabelText(context.searchEngine.name, ENGINE_LABEL_LENGTH)
      const quoted = menuLabelText(selection, SELECTION_LABEL_LENGTH)
      searches.push(
        item('search', `Search ${engine} for “${quoted}”`, {
          kind: 'open-in-background',
          url: search,
        }),
      )
    }
    groups.push(searches)
    // AI actions on the selection, sent from main's copy of it (D-123). Not in form fields
    // (their text is the user's own typing), and not in frames (only the top frame is read).
    if (context.ai != null && context.ai.topFrame && !input.isEditable) {
      const text = prefix(input.selectionText, AI_SELECTION_INPUT_LENGTH)
      const ai = (action: 'explain' | 'translate' | 'rewrite' | 'ask'): ContextAction => ({
        kind: 'ai',
        request: { kind: 'selection', action, text },
      })
      const language = menuLabelText(context.ai.language, MAX_LANGUAGE_NAME_LENGTH)
      groups.push([
        {
          type: 'submenu',
          id: 'ai-selection',
          label: 'Dainamo AI',
          items: [
            item('ai-explain', 'Explain', ai('explain')),
            item('ai-translate', `Translate to ${language}`, ai('translate')),
            item('ai-rewrite', 'Rewrite (Clearer)', ai('rewrite')),
            { type: 'separator' },
            item('ai-ask-selection', 'Ask AI About Selection…', ai('ask')),
          ],
        },
      ])
    }
  }

  // Nothing particular under the pointer: the page itself.
  if (page && linkURL === '' && !image && !input.isEditable && selection === '') {
    groups.push([
      item('back', 'Back', { kind: 'navigate', command: 'back' }, context.canGoBack),
      item('forward', 'Forward', { kind: 'navigate', command: 'forward' }, context.canGoForward),
      item('reload', 'Reload', { kind: 'navigate', command: 'reload' }),
    ])
    if (context.canPrint) groups.push([item('print', 'Print…', { kind: 'print' })])
    if (context.ai != null) {
      groups.push([
        item('ai-summarize', 'Summarize Page with AI', {
          kind: 'ai',
          request: { kind: 'summarize' },
        }),
      ])
    }
  }

  if (page && context.allowInspect) {
    groups.push([item('inspect', 'Inspect', { kind: 'inspect', x: input.x, y: input.y })])
  }

  return joinGroups(groups)
}

/** What a tab strip menu item does; the caller runs it through the window's TabManager. */
export type TabMenuAction =
  | 'new-tab-to-right'
  | 'new-group'
  | `add-to-group:${number}`
  | 'remove-from-group'
  | 'organize-tabs'
  | 'reload'
  | 'duplicate'
  | 'move-to-new-window'
  | 'pin'
  | 'unpin'
  | 'mute'
  | 'unmute'
  | 'mute-site'
  | 'unmute-site'
  | 'close'
  | 'close-others'
  | 'close-to-right'
  | 'reopen-closed'

export interface MenuItemEntry<A extends string> {
  readonly type: 'item'
  readonly id: A
  readonly label: string
  readonly enabled: boolean
  /** A radio item that is on (the group's colour). */
  readonly checked?: boolean
}

export interface SubmenuEntry<A extends string> {
  readonly type: 'submenu'
  readonly id: string
  readonly label: string
  readonly items: readonly MenuItemEntry<A>[]
}

export type MenuEntry<A extends string> =
  MenuItemEntry<A> | SubmenuEntry<A> | { readonly type: 'separator' }

export type TabMenuEntry = MenuItemEntry<TabMenuAction>

/** A group as menus name it: its name, or its colour when it has none (D-064). */
export function tabGroupLabel(group: { readonly name: string; readonly color: TabGroupColor }) {
  return group.name === '' ? `${TAB_GROUP_COLOR_LABELS[group.color]} group` : group.name
}

/** The tab strip's menu for one tab. */
export function buildTabContextMenu({
  othersToClose,
  rightToClose,
  canReopen,
  canMove,
  pinned,
  muted,
  groupId = null,
  groups = [],
  site = null,
  organize,
}: {
  /** Tabs "Close Other Tabs" would close (pinned tabs are kept, D-055). */
  readonly othersToClose: number
  /** Tabs "Close Tabs to the Right" would close. */
  readonly rightToClose: number
  /** A closed tab can be reopened. */
  readonly canReopen: boolean
  /** The window has another tab, so this one can move to a new window (D-048). */
  readonly canMove: boolean
  readonly pinned: boolean
  readonly muted: boolean
  /** The tab's group (D-064). */
  readonly groupId?: number | null
  /** The window's groups, in strip order. */
  readonly groups?: readonly {
    readonly id: number
    readonly name: string
    readonly color: TabGroupColor
  }[]
  /** The tab's site and whether it is muted (D-067); null for pages without one. */
  readonly site?: { readonly muted: boolean } | null
  /**
   * "Organize Tabs with AI…" (P3-4): enabled when the window has enough ungrouped tabs.
   * Absent: no item.
   */
  readonly organize?: { readonly enabled: boolean }
}): MenuEntry<TabMenuAction>[] {
  const entry = (id: TabMenuAction, label: string, enabled = true): TabMenuEntry => ({
    type: 'item',
    id,
    label,
    enabled,
  })
  const others = groups.filter((group) => group.id !== groupId)
  const groupItems: MenuEntry<TabMenuAction>[] = [entry('new-group', 'Add Tab to New Group')]
  if (others.length > 0) {
    groupItems.push({
      type: 'submenu',
      id: 'add-to-group',
      label: 'Add Tab to Group',
      items: others.map((group) =>
        entry(
          `add-to-group:${group.id}`,
          menuLabelText(tabGroupLabel(group), MAX_TAB_GROUP_NAME_LENGTH),
        ),
      ),
    })
  }
  if (groupId !== null) groupItems.push(entry('remove-from-group', 'Remove from Group'))
  if (organize !== undefined) {
    groupItems.push(entry('organize-tabs', 'Organize Tabs with AI…', organize.enabled))
  }
  return [
    entry('new-tab-to-right', 'New Tab to the Right'),
    ...groupItems,
    { type: 'separator' },
    entry('reload', 'Reload'),
    entry('duplicate', 'Duplicate'),
    entry('move-to-new-window', 'Move Tab to New Window', canMove),
    pinned ? entry('unpin', 'Unpin Tab') : entry('pin', 'Pin Tab'),
    muted ? entry('unmute', 'Unmute Tab') : entry('mute', 'Mute Tab'),
    site?.muted === true
      ? entry('unmute-site', 'Unmute Site')
      : entry('mute-site', 'Mute Site', site !== null),
    { type: 'separator' },
    entry('close', 'Close Tab'),
    entry('close-others', 'Close Other Tabs', othersToClose > 0),
    entry('close-to-right', 'Close Tabs to the Right', rightToClose > 0),
    { type: 'separator' },
    entry('reopen-closed', 'Reopen Closed Tab', canReopen),
  ]
}

/** What a group chip's menu item does (D-064). */
export type TabGroupMenuAction =
  | 'rename'
  | `color:${TabGroupColor}`
  | 'new-tab-in-group'
  | 'ungroup'
  | 'close-group'
  | 'move-group-to-new-window'

/** A group chip's menu. */
export function buildTabGroupContextMenu({
  color,
  canMove,
}: {
  readonly color: TabGroupColor
  /** The window has tabs outside the group, so it can move to a new window. */
  readonly canMove: boolean
}): MenuEntry<TabGroupMenuAction>[] {
  const entry = (
    id: TabGroupMenuAction,
    label: string,
    enabled = true,
  ): MenuItemEntry<TabGroupMenuAction> => ({ type: 'item', id, label, enabled })
  return [
    entry('rename', 'Rename Group…'),
    {
      type: 'submenu',
      id: 'color',
      label: 'Colour',
      items: TAB_GROUP_COLORS.map((option) => ({
        ...entry(`color:${option}`, TAB_GROUP_COLOR_LABELS[option]),
        checked: option === color,
      })),
    },
    { type: 'separator' },
    entry('new-tab-in-group', 'New Tab in Group'),
    entry('move-group-to-new-window', 'Move Group to New Window', canMove),
    { type: 'separator' },
    entry('ungroup', 'Ungroup'),
    entry('close-group', 'Close Group'),
  ]
}
