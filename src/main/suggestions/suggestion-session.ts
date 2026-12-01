import type {
  SuggestionAnchor,
  SuggestionOpenOutcome,
  SuggestionOverlayState,
  SuggestionPointer,
  SuggestionsResult,
  TabId,
  TabsSnapshot,
} from '@shared/ipc/contract'
import type { SearchEngine } from '@shared/search-engines'
import { searchUrl } from '@shared/search-engines'
import { isOpenableUrl } from '@shared/security/openable-url'
import type { RankedSuggestion } from '@shared/suggestions/rank'
import { urlForLog, type Logger } from '../logging'
import type { SuggestionProvider } from './suggestion-provider'

/** A suggestion intent main will not carry out (stale result, gone tab, unsafe URL). */
export class SuggestionRefused extends Error {}

/** The window's tabs as the session uses them (a TabManager). */
export interface SuggestionTabs {
  snapshot(): TabsSnapshot
  has(id: TabId): boolean
  activate(id: TabId): void
  /** Address-bar navigation (classified like Enter); throws NavigationRefused. */
  navigate(id: TabId, input: string): void
  /** Opens a URL as typed; throws NavigationRefused for URLs a tab must not load. */
  openTyped(id: TabId, url: string): boolean
}

/** Shows and hides the dropdown overlay view (src/main/suggestions/suggestion-overlay.ts). */
export interface SuggestionOverlay {
  show(state: SuggestionOverlayState, anchor: SuggestionAnchor): void
  hide(): void
  readonly contentsId: number | null
}

export interface SuggestionSessionOptions {
  readonly provider: SuggestionProvider
  readonly tabs: SuggestionTabs
  readonly history: { deleteUrl(url: string): Promise<boolean> }
  readonly engine: () => SearchEngine
  readonly overlay: SuggestionOverlay
  /** Relays a dropdown click to the browser UI. */
  readonly onPointer: (pointer: SuggestionPointer) => void
  /** Tells the browser UI main closed the dropdown. */
  readonly onDismissed: () => void
  readonly log: Logger
}

interface LatestResult {
  readonly requestId: number
  readonly text: string
  readonly suggestions: readonly RankedSuggestion[]
}

/** http(s) only: history and bookmark rows never hold anything else. */
function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) && isOpenableUrl(url)
}

/**
 * How many of a window's newest results main keeps. The browser UI may act on a result
 * that is no longer the newest: the user highlighted a row (or removed one) while a newer
 * answer was on its way, and the UI drops that answer to keep what the user picked.
 */
export const RECENT_RESULTS = 4

/**
 * One window's address-bar suggestions (docs/architecture.md, "Address-bar suggestions").
 * Main keeps the newest results (RECENT_RESULTS, by request id), so the browser UI and the
 * overlay refer to rows by request id and index, never by URL: what a row opens is decided
 * here, re-validated with the navigation policy. An answer to a request older than all the
 * kept ones is returned but not kept.
 */
export class SuggestionSession {
  private readonly recent = new Map<number, LatestResult>()
  /** What the overlay shows, or null while it is hidden. */
  private shown: SuggestionOverlayState | null = null
  private disposed = false

  constructor(private readonly options: SuggestionSessionOptions) {}

  /** The overlay's webContents id, once it exists (to route its IPC to this window). */
  get overlayContentsId(): number | null {
    return this.options.overlay.contentsId
  }

  async query(request: {
    readonly requestId: number
    readonly tabId: TabId
    readonly text: string
    readonly allowInline: boolean
  }): Promise<SuggestionsResult> {
    const { requestId, tabId, text, allowInline } = request
    if (!this.options.tabs.has(tabId)) throw new SuggestionRefused('no such tab in this window')
    const result = await this.options.provider(text, {
      tabs: this.options.tabs.snapshot().tabs,
      currentTabId: tabId,
      allowInline,
    })
    if (!this.disposed) {
      this.recent.set(requestId, { requestId, text, suggestions: result.suggestions })
      // Only the newest are kept: an older request that finished late is dropped first.
      while (this.recent.size > RECENT_RESULTS) this.recent.delete(Math.min(...this.recent.keys()))
    }
    return {
      requestId,
      rows: result.suggestions.map((suggestion) => suggestion.row),
      inline: result.inline,
    }
  }

  /** Carries out row `index` of result `requestId` in tab `tabId` of this window. */
  open(request: {
    readonly requestId: number
    readonly tabId: TabId
    readonly index: number
  }): SuggestionOpenOutcome {
    const { tabId } = request
    const { suggestion, text } = this.resolve(request.requestId, request.index)
    if (!this.options.tabs.has(tabId)) throw new SuggestionRefused('no such tab in this window')
    const { action } = suggestion
    let outcome: SuggestionOpenOutcome
    switch (action.kind) {
      case 'typed':
        // Exactly what Enter does with the text (main classifies it again).
        this.options.tabs.navigate(tabId, text)
        outcome = 'navigated'
        break
      case 'url':
        if (!isWebUrl(action.url)) {
          this.options.log.warn('refused a suggestion URL', { url: urlForLog(action.url) })
          throw new SuggestionRefused('this address cannot be opened')
        }
        this.options.tabs.openTyped(tabId, action.url)
        outcome = 'navigated'
        break
      case 'search':
        this.options.tabs.openTyped(tabId, searchUrl(this.options.engine().template, action.query))
        outcome = 'navigated'
        break
      case 'tab':
        // Resolved against this window's tabs: another window's tab is never switched to.
        if (!this.options.tabs.has(action.tabId)) throw new SuggestionRefused('the tab is gone')
        this.options.tabs.activate(action.tabId)
        outcome = 'switched'
        break
    }
    this.hideOverlay()
    return outcome
  }

  /** Deletes the page of history row `index` of result `requestId` from history. */
  async remove(request: { readonly requestId: number; readonly index: number }): Promise<void> {
    const { suggestion } = this.resolve(request.requestId, request.index)
    const { action, row } = suggestion
    if (!row.removable || action.kind !== 'url') {
      throw new SuggestionRefused('only history suggestions can be removed')
    }
    await this.options.history.deleteUrl(action.url)
  }

  /** Shows the overlay with the rows of result `requestId`; ignored if it was not kept. */
  showOverlay(request: {
    readonly requestId: number
    readonly selected: number
    readonly anchor: SuggestionAnchor
  }): void {
    const result = this.recent.get(request.requestId)
    if (this.disposed || result === undefined) return
    const rows = result.suggestions.map((suggestion) => suggestion.row)
    if (rows.length === 0) {
      this.hideOverlay()
      return
    }
    const shown = {
      requestId: result.requestId,
      rows,
      selected: Math.min(request.selected, rows.length - 1),
    }
    this.shown = shown
    this.options.overlay.show(shown, request.anchor)
  }

  hideOverlay(): void {
    if (this.shown === null) return
    this.shown = null
    this.options.overlay.hide()
  }

  /** What the overlay shows (it asks when it loads). */
  overlayState(): SuggestionOverlayState | null {
    return this.shown
  }

  /**
   * A click in the overlay: relayed to the browser UI only if it is on a row the overlay
   * shows now (a stale or forged index is dropped).
   */
  overlayPointer(pointer: SuggestionPointer): void {
    const shown = this.shown
    const row = shown?.rows[pointer.index]
    if (shown?.requestId !== pointer.requestId || row === undefined) {
      this.options.log.info('ignored a click on a stale suggestion')
      return
    }
    if (pointer.action === 'remove' && !row.removable) return
    this.options.onPointer(pointer)
  }

  /** Main closes the dropdown (focus left the browser UI, resize, tab switch). */
  dismiss(): void {
    if (this.shown === null) return
    this.hideOverlay()
    this.options.onDismissed()
  }

  /** The browser UI reloaded: its request ids start again. */
  reset(): void {
    this.recent.clear()
    this.hideOverlay()
  }

  dispose(): void {
    this.disposed = true
    this.recent.clear()
    this.shown = null
  }

  private resolve(
    requestId: number,
    index: number,
  ): { readonly suggestion: RankedSuggestion; readonly text: string } {
    const result = this.recent.get(requestId)
    if (result === undefined) throw new SuggestionRefused('stale suggestions')
    const suggestion = result.suggestions[index]
    if (suggestion === undefined) throw new SuggestionRefused('no such suggestion')
    return { suggestion, text: result.text }
  }
}
