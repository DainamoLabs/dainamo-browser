import type { WebContents, WebContentsView, WindowOpenHandlerResponse } from 'electron'
import type { TabId, TabState } from '@shared/ipc/contract'
import { INTERNAL_SCHEME, NEW_TAB_URL } from '@shared/internal-url'
import { isExternalSchemeUrl } from '@shared/security/navigation-policy'
import { originOf } from '@shared/url-origin'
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

/** Hands URLs to the OS (shell.openExternal) and names the app that would open them. */
export interface ExternalApps {
  appNameFor(url: string): string | null
  open(url: string): Promise<void>
}

export interface TabOptions {
  readonly id: TabId
  readonly view: WebContentsView
  readonly hooks: TabHooks
  readonly favicons: FaviconLoader
  readonly externalApps: ExternalApps
  readonly log: Logger
  /** The URL the tab is about to load, known before it is activated. */
  readonly initialUrl?: string
  /** Opened by a page: shows about:blank until its first document commits. */
  readonly isPopup?: boolean
}

/** After the user declines an external-app request, further ones are ignored this long. */
const EXTERNAL_COOLDOWN_MS = 3_000

let nextExternalRequestId = 1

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
  /** The URL the browser last asked this tab to load, before it commits. */
  private requestedUrl = ''
  /** The URL behind `state.externalRequest`; never sent to the browser UI. */
  private externalUrl: string | null = null
  private externalCooldownUntil = 0
  private loggedIgnoredExternal = false

  constructor(private readonly options: TabOptions) {
    this.id = options.id
    this.view = options.view
    this.contents = options.view.webContents
    this.contentsId = this.contents.id
    this.requestedUrl = options.initialUrl ?? ''
    this.state = {
      url: this.currentUrl(),
      title: '',
      favicon: null,
      isLoading: this.contents.isLoading(),
      canGoBack: false,
      canGoForward: false,
      isCrashed: false,
      isAudible: false,
      error: null,
      externalRequest: null,
    }
    this.view.setBackgroundColor(WEB_BACKGROUND)
    this.attachListeners()
  }

  /** The page cannot be shown: the browser UI draws a crash or error panel instead. */
  get hidesView(): boolean {
    return this.state.isCrashed || this.state.error !== null
  }

  get title(): string {
    return this.state.title
  }

  /** New-tab pages put the cursor in the address bar instead of the page. */
  get wantsAddressBarFocus(): boolean {
    const url = this.contents.isDestroyed() ? '' : this.contents.getURL()
    return (url === '' ? this.requestedUrl : url) === NEW_TAB_URL
  }

  snapshot(): TabState {
    return { id: this.id, ...this.state }
  }

  /** Browser-initiated navigation. Callers validate the URL (isOpenableUrl). */
  load(url: string): void {
    this.requestedUrl = url
    this.setBackgroundFor(url)
    this.contents.loadURL(url).catch((error: unknown) => {
      if (isAbort(error)) return
      this.options.log.warn('tab load failed', { tabId: this.id, url: urlForLog(url), error })
    })
  }

  reload(bypassCache = false): void {
    // Reloading a failed load retries it; the error panel goes away when it starts.
    if (bypassCache) this.contents.reloadIgnoringCache()
    else this.contents.reload()
  }

  goBack(): void {
    if (this.contents.navigationHistory.canGoBack()) this.contents.navigationHistory.goBack()
  }

  goForward(): void {
    if (this.contents.navigationHistory.canGoForward()) this.contents.navigationHistory.goForward()
  }

  stop(): void {
    this.contents.stop()
  }

  /**
   * A page asked to open an external app (docs/security.md, "Navigation"). The browser UI
   * shows a prompt; nothing opens until the user allows it. One request at a time, and
   * none shortly after the user declined one, so a page cannot nag.
   */
  requestExternal(url: string, initiatorUrl: string): void {
    if (!isExternalSchemeUrl(url)) return
    if (this.externalUrl !== null || Date.now() < this.externalCooldownUntil) {
      // Logged once per burst so a looping page cannot flood the log.
      if (!this.loggedIgnoredExternal) {
        this.loggedIgnoredExternal = true
        this.options.log.info('ignored external app request', { tabId: this.id })
      }
      return
    }
    this.loggedIgnoredExternal = false
    this.externalUrl = url
    this.update({
      externalRequest: {
        id: nextExternalRequestId++,
        scheme: url.slice(0, url.indexOf(':')).toLowerCase(),
        appName: this.options.externalApps.appNameFor(url),
        origin: originOf(initiatorUrl) ?? originOf(this.contents.getURL()) ?? 'This page',
      },
    })
  }

  resolveExternal(requestId: number, allow: boolean): void {
    const url = this.externalUrl
    if (url === null || this.state.externalRequest?.id !== requestId) return
    this.externalUrl = null
    this.update({ externalRequest: null })
    // A cooldown after either answer: a page cannot chain prompts under the user's cursor.
    this.externalCooldownUntil = Date.now() + EXTERNAL_COOLDOWN_MS
    if (!allow) return
    this.options.externalApps.open(url).catch((error: unknown) => {
      this.options.log.warn('failed to open external app', { tabId: this.id, error })
    })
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
      url: this.currentUrl(),
      canGoBack: history.canGoBack(),
      canGoForward: history.canGoForward(),
    }
  }

  /**
   * The last committed URL. A popup's initial document (possibly written by its opener) has
   * no URL yet; it is shown as about:blank, never as an empty new-tab-looking field.
   */
  private currentUrl(): string {
    const url = this.contents.getURL()
    return url === '' && this.options.isPopup === true ? 'about:blank' : url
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
      if (!details.isMainFrame || details.isSameDocument) return
      this.setBackgroundFor(details.url)
      // A prompt belongs to the page that raised it. The error state is kept until another
      // document commits: a navigation that never commits (stopped, 204, download) must not
      // reveal the blank error document with the failed URL's security indicator.
      this.dropExternalRequest()
    })
    contents.on('did-navigate', () => {
      // A new document: its icon and title are unknown until the page reports them.
      this.faviconRequest += 1
      this.faviconAbort?.abort()
      // Electron reports error-page commits through did-fail-provisional-load, not here.
      this.update({
        ...this.navigationState(),
        error: null,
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
    // Only navigations that failed before committing get the error panel. A document that
    // committed and then failed (e.g. a truncated body) stays visible, as in Chrome.
    contents.on(
      'did-fail-provisional-load',
      (_event, errorCode, _description, url, isMainFrame) => {
        if (!isMainFrame || errorCode === ERR_ABORTED) return
        this.options.log.info('main frame failed to load', {
          tabId: this.id,
          errorCode,
          url: urlForLog(url),
        })
        // The previous page's title must not label the error; the strip falls back to the host.
        this.update({
          error: { code: errorCode, url },
          title: '',
          isLoading: false,
          ...this.navigationState(),
        })
      },
    )
    contents.on('render-process-gone', (_event, details) => {
      this.options.log.warn('tab renderer process gone', { tabId: this.id, reason: details.reason })
      this.update({ isCrashed: true, isLoading: false })
    })
  }

  private dropExternalRequest(): void {
    if (this.externalUrl === null) return
    this.externalUrl = null
    this.update({ externalRequest: null })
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
