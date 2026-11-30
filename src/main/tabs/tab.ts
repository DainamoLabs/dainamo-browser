import type { WebContents, WebContentsView, WindowOpenHandlerResponse } from 'electron'
import type { TabId, TabState } from '@shared/ipc/contract'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import { urlForLog, type Logger } from '../logging'
import type { FaviconLoader } from './favicon-loader'

/** Chromium's net error for a navigation superseded by another one; not a real failure. */
const ERR_ABORTED = -3

/** Longer titles are truncated; they only feed the tab strip and the window title. */
export const MAX_TITLE_LENGTH = 1024

/** Background shown before a page paints: dark for internal pages, white for the web. */
const INTERNAL_BACKGROUND = '#121214'
const WEB_BACKGROUND = '#ffffff'

export interface TabHooks {
  /** Something in this tab's state changed. */
  onChange(tab: Tab): void
  /** The page called window.open / followed a target=_blank link. */
  onWindowOpen(tab: Tab, details: Electron.HandlerDetails): WindowOpenHandlerResponse
}

export interface TabOptions {
  readonly id: TabId
  readonly view: WebContentsView
  readonly hooks: TabHooks
  readonly favicons: FaviconLoader
  readonly log: Logger
}

type MutableState = Omit<TabState, 'id'>

/** One tab: exactly one WebContentsView and its webContents (docs/architecture.md). */
export class Tab {
  readonly id: TabId
  readonly view: WebContentsView
  /**
   * Captured at construction: `view.webContents` returns undefined once the webContents is
   * destroyed, but this reference stays valid for `isDestroyed()` checks.
   */
  readonly contents: WebContents
  readonly contentsId: number
  private state: MutableState
  private faviconRequest = 0
  private faviconAbort: AbortController | undefined
  private disposed = false

  constructor(private readonly options: TabOptions) {
    this.id = options.id
    this.view = options.view
    this.contents = options.view.webContents
    this.contentsId = this.contents.id
    this.state = {
      url: this.contents.getURL(),
      title: '',
      favicon: null,
      isLoading: this.contents.isLoading(),
      canGoBack: false,
      canGoForward: false,
      isCrashed: false,
      isAudible: false,
    }
    this.view.setBackgroundColor(WEB_BACKGROUND)
    this.attachListeners()
  }

  get isCrashed(): boolean {
    return this.state.isCrashed
  }

  snapshot(): TabState {
    return { id: this.id, ...this.state }
  }

  /** Browser-initiated navigation. Callers validate the URL (isOpenableUrl). */
  load(url: string): void {
    this.setBackgroundFor(url)
    this.contents.loadURL(url).catch((error: unknown) => {
      if (isAbort(error)) return
      this.options.log.warn('tab load failed', { tabId: this.id, url: urlForLog(url), error })
    })
  }

  reload(): void {
    this.contents.reload()
  }

  focus(): void {
    if (!this.contents.isDestroyed()) this.contents.focus()
  }

  /** Destroys the webContents. Safe to call more than once. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.faviconAbort?.abort()
    if (!this.contents.isDestroyed()) this.contents.close()
  }

  private update(patch: Partial<MutableState>): void {
    if (this.disposed) return
    const next = { ...this.state, ...patch }
    const changed = (Object.keys(patch) as (keyof MutableState)[]).some(
      (key) => next[key] !== this.state[key],
    )
    if (!changed) return
    this.state = next
    this.options.hooks.onChange(this)
  }

  private navigationState(): Partial<MutableState> {
    const history = this.contents.navigationHistory
    return {
      url: this.contents.getURL(),
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
    }
  }

  private setBackgroundFor(url: string): void {
    this.view.setBackgroundColor(
      url.startsWith(`${INTERNAL_SCHEME}:`) ? INTERNAL_BACKGROUND : WEB_BACKGROUND,
    )
  }

  private attachListeners(): void {
    const contents = this.contents

    // Replaces the deny-all handler installed by the global hardening for this webContents.
    contents.setWindowOpenHandler((details) => this.options.hooks.onWindowOpen(this, details))

    contents.on('did-start-loading', () => {
      this.update({ isLoading: true, isCrashed: false })
    })
    contents.on('did-stop-loading', () => {
      this.update({ isLoading: false, ...this.navigationState() })
    })
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.setBackgroundFor(details.url)
    })
    contents.on('did-navigate', () => {
      // A new document: its icon and title are unknown until the page reports them.
      this.faviconRequest += 1
      this.faviconAbort?.abort()
      this.update({
        ...this.navigationState(),
        favicon: null,
        title: this.contents.getTitle().slice(0, MAX_TITLE_LENGTH),
      })
    })
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) this.update(this.navigationState())
    })
    contents.on('page-title-updated', (_event, title) => {
      this.update({ title: title.slice(0, MAX_TITLE_LENGTH) })
    })
    contents.on('page-favicon-updated', (_event, favicons) => {
      void this.loadFavicon(favicons)
    })
    contents.on('audio-state-changed', (event) => {
      this.update({ isAudible: event.audible })
    })
    contents.on('did-fail-load', (_event, errorCode, _description, url, isMainFrame) => {
      if (!isMainFrame || errorCode === ERR_ABORTED) return
      // The error panel arrives in M3; for now record it in the log.
      this.options.log.info('main frame failed to load', {
        tabId: this.id,
        errorCode,
        url: urlForLog(url),
      })
    })
    contents.on('render-process-gone', (_event, details) => {
      this.options.log.warn('tab renderer process gone', { tabId: this.id, reason: details.reason })
      this.update({ isCrashed: true, isLoading: false })
    })
  }

  private async loadFavicon(candidates: readonly string[]): Promise<void> {
    // Only the latest icon matters; a page changing its icon cancels the previous fetch.
    this.faviconAbort?.abort()
    const abort = new AbortController()
    this.faviconAbort = abort
    const request = ++this.faviconRequest
    const session = this.contents.session
    const icon = await this.options.favicons.load(candidates, {
      fetchIcon: (url, init) => session.fetch(url, init),
      signal: abort.signal,
      pageUrl: this.contents.getURL(),
    })
    // Ignore results for a page the tab has since navigated away from.
    if (request === this.faviconRequest && !abort.signal.aborted) this.update({ favicon: icon })
  }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && 'errno' in error && error.errno === ERR_ABORTED
}
