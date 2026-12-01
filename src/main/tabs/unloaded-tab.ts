import type { TabId } from '@shared/ipc/contract'
import { NEW_TAB_URL, parseInternalUrl, type InternalHost } from '@shared/internal-url'
import {
  currentEntry,
  withoutRemovedEntries,
  type HistoryRemoval,
  type SessionTab,
} from './session-entries'
import { MAX_TITLE_LENGTH, type TabSnapshot } from './tab'

export interface UnloadedTabOptions {
  readonly id: TabId
  readonly saved: SessionTab
  /** The title the tab strip showed when the session was saved. */
  readonly title: string
  readonly isBookmarked?: (url: string) => boolean
  /**
   * Discarded to free memory (D-066), rather than restored from a saved session: the strip
   * may show it differently. Its icon and the user's mute (not its site's) are carried over.
   */
  readonly discarded?: { readonly favicon: string | null; readonly muted: boolean }
  /** Its page's site is muted (D-067): shown muted, and muted again when it loads. */
  readonly siteMuted?: boolean
  /** Something in the tab's state changed (its stored icon arrived). */
  readonly onChange: (tab: UnloadedTab) => void
}

/**
 * A restored tab that has not been activated yet (docs/architecture.md, "Session restore"):
 * it has no WebContentsView and no webContents, only its saved back/forward list, title and
 * stored icon. TabManager replaces it with a real Tab on first activation.
 */
export class UnloadedTab {
  readonly id: TabId
  private savedTab: SessionTab
  /** Unloaded tabs never show a page, so there is nothing to hide. */
  readonly hidesView = false
  private icon: string | null = null
  private disposed = false
  private mutedFlag = false
  private siteMutedFlag: boolean

  constructor(private readonly options: UnloadedTabOptions) {
    this.id = options.id
    this.savedTab = options.saved
    this.siteMutedFlag = options.siteMuted === true
    if (options.discarded !== undefined) {
      this.icon = options.discarded.favicon
      this.mutedFlag = options.discarded.muted
    }
  }

  /** Whether the tab was discarded (D-066) rather than restored. */
  get discarded(): boolean {
    return this.options.discarded !== undefined
  }

  /** The back/forward list the tab loads when it is activated. */
  get saved(): SessionTab {
    return this.savedTab
  }

  /** Pages were deleted from browsing history: drop their back/forward entries. */
  forgetHistory(removed: HistoryRemoval): void {
    this.savedTab = withoutRemovedEntries(this.savedTab, removed) ?? this.savedTab
  }

  /** The page the tab will load. */
  get url(): string {
    return currentEntry(this.saved).url
  }

  get title(): string {
    const title = this.options.title === '' ? currentEntry(this.saved).title : this.options.title
    return title.slice(0, MAX_TITLE_LENGTH)
  }

  /** The stored icon, once looked up. */
  get favicon(): string | null {
    return this.icon
  }

  get wantsAddressBarFocus(): boolean {
    return this.url === NEW_TAB_URL
  }

  get internalHost(): InternalHost | null {
    return parseInternalUrl(this.url)
  }

  /**
   * Whether the user muted the tab (the tab menu's Mute, D-055): it is muted when it loads.
   * Its site's mute (D-067) is not included; the page's commit applies that again.
   */
  get muted(): boolean {
    return this.mutedFlag
  }

  /** The user's Mute or Unmute; it replaces a site's mute, as on a loaded tab. */
  setMuted(muted: boolean): void {
    if (this.disposed || (muted === this.mutedFlag && !this.siteMutedFlag)) return
    this.mutedFlag = muted
    this.siteMutedFlag = false
    this.options.onChange(this)
  }

  /** Its page's site was muted or unmuted (D-067). */
  setSiteMuted(muted: boolean): void {
    if (this.disposed || muted === this.siteMutedFlag) return
    this.siteMutedFlag = muted
    this.options.onChange(this)
  }

  /** The icon the favicon store has for the page (arrives after construction). */
  setFavicon(favicon: string | null): void {
    if (this.disposed || favicon === this.icon) return
    this.icon = favicon
    this.options.onChange(this)
  }

  snapshot(): TabSnapshot {
    const { entries, index } = this.saved
    return {
      id: this.id,
      url: this.url,
      title: this.title,
      favicon: this.icon,
      isLoading: false,
      canGoBack: index > 0,
      canGoForward: index < entries.length - 1,
      isCrashed: false,
      isAudible: false,
      isMuted: this.mutedFlag || this.siteMutedFlag,
      isBookmarked: this.options.isBookmarked?.(this.url) ?? false,
      isDiscarded: this.discarded,
      error: null,
      externalRequest: null,
      zoomPercent: 100,
      permissionRequest: null,
      find: null,
      authRequest: null,
    }
  }

  sessionTab(): SessionTab {
    return this.saved
  }

  /** Nothing to focus: the tab has no page until it is activated. */
  focus(): void {
    // An unloaded tab is never the active tab for long: activation loads it first.
  }

  dispose(): void {
    this.disposed = true
  }
}
