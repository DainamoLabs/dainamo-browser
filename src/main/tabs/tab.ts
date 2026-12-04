import {
  nativeTheme,
  webFrameMain,
  type WebContents,
  type WebContentsView,
  type WindowOpenHandlerResponse,
} from 'electron'
import type { FindDirection } from '@shared/find'
import type { AuthCredentials, TabId, TabState, ZoomDirection } from '@shared/ipc/contract'
import {
  INTERNAL_SCHEME,
  NEW_TAB_URL,
  parseInternalUrl,
  type InternalHost,
} from '@shared/internal-url'
import type { SitePermission } from '@shared/permissions'
import { isExternalSchemeUrl, isPdfViewerUrl } from '@shared/security/navigation-policy'
import { originOf } from '@shared/url-origin'
import { committedTitle, fileNameTitle } from '@shared/url/web-page-url'
import { currentThemeColors } from '../app/theme'
import { DownloadBudget, isUserAction } from '../downloads/download-budget'
import { isTyping } from './typing'
import type { InputCheck, UnloadResult } from './tab-discarder'
import type { DiscardHold } from './tab-manager'
import {
  PAGE_ACTIVATION_SCRIPT,
  PAGE_ROUND_TRIP_SCRIPT,
  UNSAVED_INPUT_SCRIPT,
  UNSAVED_INPUT_WORLD_ID,
  unsavedInputAnswer,
} from './unsaved-input'
import {
  activatesPage,
  pendingLeave,
  PENDING_LEAVE_MS,
  unloadVerdict,
  type LeaveAction,
} from './unload-policy'
import { urlForLog, type Logger } from '../logging'
import type { VisitRecorder } from '../services/history'
import { AuthPrompts, type AuthChallengeInTab } from './auth-prompts'
import type { FaviconLoader } from './favicon-loader'
import { FindInPage } from './find-in-page'
import { isPrintablePage } from './print-guard'
import {
  isRemovedEntry,
  sanitizeSessionTab,
  type HistoryRemoval,
  type SessionTab,
} from './session-entries'
import { TypedNavigation } from './typed-navigation'
import { VisitTracker, type CommitKind } from './visit-tracker'
import { nextZoomFactor, zoomPercentOf } from './zoom'

/** `url` without its `#fragment`. */
function withoutFragment(url: string): string {
  const hash = url.indexOf('#')
  return hash === -1 ? url : url.slice(0, hash)
}

/** Chromium's net error for a navigation superseded by another one; not a real failure. */
const ERR_ABORTED = -3

/** Longer titles are truncated; they only feed the tab strip and the window title. */
export const MAX_TITLE_LENGTH = 1024

/**
 * Background shown before a page paints: the theme's page color for internal pages (D-059),
 * white for the web.
 */
const internalBackground = () => currentThemeColors(nativeTheme).internalPage
const WEB_BACKGROUND = '#ffffff'

export interface TabHooks {
  /** Something in this tab's state changed. */
  onChange(tab: Tab): void
  /** The page called window.open / followed a target=_blank link. */
  onWindowOpen(tab: Tab, details: Electron.HandlerDetails): WindowOpenHandlerResponse
  /**
   * The tab now shows a sign-in prompt; `takeFocus`: the page had the keyboard focus, so the
   * browser UI takes it for the prompt (D-046).
   */
  onAuthPrompt?(tab: Tab, takeFocus: boolean): void
  /** Whether the site of a committed page is muted (D-067). */
  isSiteMuted?(url: string): boolean
  /**
   * The page's `beforeunload` objected to `action`, which the user started on a page they
   * acted on: the TabManager asks "Leave site?" and repeats the action on Leave (D-081).
   */
  onLeaveRefused?(tab: Tab, action: LeaveAction): void
  /** Whether the tab is the one its window shows (fullscreen is only for it, D-081). */
  isShown?(tab: Tab): boolean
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
  /** Receives the tab's visits for browsing history (docs/architecture.md, "History"). */
  readonly history?: VisitRecorder
  /** Whether a committed URL is bookmarked (the address bar's star). */
  readonly isBookmarked?: (url: string) => boolean
  /** The URL the tab is about to load, known before it is activated. */
  readonly initialUrl?: string
  /** Opened by a page: shows about:blank until its first document commits. */
  readonly isPopup?: boolean
  /** Title and icon to show until the page reports its own (a restored tab). */
  readonly initialTitle?: string
  readonly initialFavicon?: string | null
}

/** After the user declines an external-app request, further ones are ignored this long. */
const EXTERNAL_COOLDOWN_MS = 3_000

let nextExternalRequestId = 1
let nextPermissionRequestId = 1

/** How a permission prompt ended: the user's answer, or dropped without one. */
/**
 * A prompt's outcome: the user's answer, 'dismissed' (the page navigated, crashed or closed
 * first) or 'busy' (another prompt was showing, so this one was never shown).
 */
export type PermissionAnswer = 'allow' | 'block' | 'dismissed' | 'busy'

interface PendingPermission {
  readonly origin: string
  readonly permissions: readonly SitePermission[]
  readonly resolvers: ((answer: PermissionAnswer) => void)[]
}

type MutableState = Omit<TabState, 'id' | 'isBookmarked' | 'isPinned' | 'groupId' | 'isDiscarded'>

/** A tab's state without its pinned flag and group, which the TabManager owns (D-055). */
export type TabSnapshot = Omit<TabState, 'isPinned' | 'groupId'>

/** What a tab discarded by an unload keeps (D-081): read before its page goes. */
export interface DiscardedPage {
  readonly session: SessionTab
  readonly title: string
  readonly favicon: string | null
  /** The user's own mute (D-055), not its site's (D-067). */
  readonly muted: boolean
}

/**
 * An unload (D-081) that has not ended (the page has not answered): for discarding, or for
 * the window closing or the app quitting (`leave`).
 */
interface UnloadAttempt {
  readonly purpose: 'discard' | 'leave'
  /** Ends the caller's wait (once; later calls do nothing). */
  settle(result: UnloadResult): void
}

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
  /** The prompt behind `state.permissionRequest` and the requests waiting for its answer. */
  private pendingPermission: PendingPermission | null = null
  private loggedIgnoredPermission = false
  /** Sign-in prompts: the requests behind `state.authRequest` (D-046). */
  private readonly auth: AuthPrompts
  /** Ends the browser-started print dialog's hold on the window (D-045); at most once. */
  private endPrint: (() => void) | null = null
  /** Where the main frame is navigating (after redirects), until it commits or fails. */
  private mainFrameTarget: string | null = null
  /** The file name shown as the title of a PDF in the built-in viewer (D-047). */
  private fileTitle: string | null = null
  /** Turns this tab's commits into history visits (none without a recorder). */
  private readonly visits: VisitTracker | undefined
  /** The current document's own title ('' while Chromium only shows its URL). */
  private pageTitle = ''
  /** Session-history position after the last main-frame commit: tells replaceState apart. */
  private entry = { index: -1, count: 0 }
  /**
   * The URL of a restored back/forward list's entry while it loads: that commit revisits a
   * page the user saw before, so it is not a new history visit. Cleared by any other
   * navigation, and when the load fails or is stopped.
   */
  private restoringUrl: string | null = null
  /** Whether the committing document came from the address bar (typed history visits). */
  private readonly typedNavigation = new TypedNavigation()
  /** Automatic downloads this tab may still start (D-028). */
  readonly downloadBudget = new DownloadBudget()
  /** Find in page: the state behind `state.find`. */
  private readonly finder: FindInPage
  /**
   * Counts main-frame cross-document commits: a context menu's live-document actions
   * (copy, paste, …) only run if the page has not changed since the menu opened.
   */
  private documentGeneration = 0
  /** The owning window's callbacks; replaced when the tab moves to another window. */
  private hooks: TabHooks
  /**
   * The tab is muted because its site is (D-067), not by the user: a page of another site
   * plays sound again. The tab's own Mute (D-055) clears it.
   */
  private mutedBySite = false
  /**
   * The page was granted the camera, microphone or screen capture since its document loaded
   * (D-066): it may be in a call, so it is never discarded. Electron 45 has no "capturing
   * now" signal (D-083), so the grant counts until the next document.
   */
  private grantedCapture = false
  /**
   * The tab's view has been in a window (it was shown at least once). On macOS only such a
   * tab can be shared: Chromium never starts capturing a view that was never attached (D-157).
   */
  private viewWasAttached = false
  /** The user typed or pasted into the page since its document loaded (D-066). */
  private typedInto = false
  /**
   * Why the page is kept from discarding (D-081, D-082): it had unsaved form input, refused
   * to unload, or did not answer. Ends when the page navigates or the tab is activated.
   */
  private discardHold: DiscardHold | null = null
  /** An unload for discarding waiting for the page's `beforeunload` (D-081). */
  private unloadAttempt: UnloadAttempt | null = null
  /** Set when an unload for discarding started; the page is gone once it is destroyed. */
  private discardedPage: DiscardedPage | null = null
  /**
   * Main saw the user act on this document (a mouse button, key or touch reached it): only
   * then may its `beforeunload` keep it (Chrome's gesture rule, D-081).
   */
  private userActed = false
  /** Read before an unload for discarding: the page had user activation (D-081). */
  private activeBeforeUnload = true
  /**
   * When the user chose Leave: the page's next objection within `PENDING_LEAVE_MS` is
   * ignored (D-081).
   */
  private leaveAllowedAt: number | null = null
  /** A "Leave site?" dialog about this page is up: no fullscreen or popups (D-081). */
  private leavePromptShowing = false
  /** The last browser action that unloads the page, repeated if the user chooses Leave. */
  private recordedLeave: { readonly action: LeaveAction; readonly at: number } | null = null
  /** Closes the tab anyway if its page never answers a close (D-081). */
  private closeTimer: NodeJS.Timeout | undefined
  /** The back/forward list when closing started: the page is gone when the tab closes. */
  private sessionAtClose: SessionTab | null = null

  constructor(private readonly options: TabOptions) {
    this.id = options.id
    this.view = options.view
    this.hooks = options.hooks
    this.auth = new AuthPrompts({
      tabId: options.id,
      log: options.log,
      publish: (request) => {
        this.update({ authRequest: request })
      },
      pageHasFocus: () => !this.contents.isDestroyed() && this.contents.isFocused(),
      reload: () => {
        if (!this.contents.isDestroyed()) this.contents.reload()
      },
      shown: (takeFocus) => {
        this.hooks.onAuthPrompt?.(this, takeFocus)
      },
    })
    this.contents = options.view.webContents
    this.contentsId = this.contents.id
    this.requestedUrl = options.initialUrl ?? ''
    this.visits = options.history === undefined ? undefined : new VisitTracker(options.history)
    this.state = {
      url: this.currentUrl(),
      title: (options.initialTitle ?? '').slice(0, MAX_TITLE_LENGTH),
      favicon: options.initialFavicon ?? null,
      isLoading: this.contents.isLoading(),
      canGoBack: false,
      canGoForward: false,
      isCrashed: false,
      isAudible: false,
      isMuted: false,
      error: null,
      externalRequest: null,
      zoomPercent: 100,
      permissionRequest: null,
      find: null,
      authRequest: null,
    }
    this.finder = new FindInPage({
      target: this.contents,
      onChange: (find) => {
        this.update({ find })
      },
    })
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
    return this.pageUrl() === NEW_TAB_URL
  }

  /** The internal page this tab shows (or is loading first), if any. */
  get internalHost(): InternalHost | null {
    return parseInternalUrl(this.pageUrl())
  }

  snapshot(): TabSnapshot {
    const isBookmarked =
      this.state.error === null && (this.options.isBookmarked?.(this.state.url) ?? false)
    return { id: this.id, ...this.state, isBookmarked, isDiscarded: false }
  }

  /**
   * Browser-initiated navigation. Callers validate the URL (isOpenableUrl). `typed`: the
   * user typed or picked it in the address bar, so its history visit counts as typed.
   */
  load(url: string, typed = false): void {
    this.recordLeave({ kind: 'load', url, typed })
    this.requestedUrl = url
    this.restoringUrl = null
    this.typedNavigation.loaded(url, typed)
    // The user typed or picked this URL: a download it leads to is the user's.
    this.downloadBudget.userNavigated()
    this.setBackgroundFor(url)
    this.contents.loadURL(url).catch((error: unknown) => {
      if (isAbort(error)) return
      this.options.log.warn('tab load failed', { tabId: this.id, url: urlForLog(url), error })
    })
  }

  /**
   * Loads a saved back/forward list (session restore, reopen closed tab) and its current
   * entry. Callers pass a list sanitised by `sanitizeSessionTab`.
   */
  restore(saved: SessionTab): void {
    const current = saved.entries[saved.index]
    if (current === undefined) return
    this.requestedUrl = current.url
    this.restoringUrl = current.url
    this.setBackgroundFor(current.url)
    this.contents.navigationHistory
      .restore({
        entries: saved.entries.map(({ url, title }) => ({ url, title })),
        index: saved.index,
      })
      .catch((error: unknown) => {
        // Load failures show the error panel like any other; this only records them.
        if (isAbort(error)) return
        this.options.log.info('restored tab did not load', {
          tabId: this.id,
          url: urlForLog(current.url),
          error,
        })
      })
  }

  /**
   * The tab's back/forward list as a session keeps it (sanitised, without page state), or
   * null if it has nothing worth keeping (e.g. a popup that never committed a page).
   */
  sessionTab(): SessionTab | null {
    if (this.contents.isDestroyed()) return this.sessionAtClose
    const history = this.contents.navigationHistory
    const entries = history.getAllEntries()
    if (entries.length === 0) {
      return this.requestedUrl === ''
        ? null
        : sanitizeSessionTab([{ url: this.requestedUrl, title: this.state.title }], 0)
    }
    return sanitizeSessionTab(
      entries.map(({ url, title }) => ({ url, title })),
      history.getActiveIndex(),
    )
  }

  /**
   * Pages were deleted from browsing history: their back/forward entries go too, as in
   * Chrome (D-029). The current entry stays; the page is still open.
   */
  forgetHistory(removed: HistoryRemoval): void {
    if (this.contents.isDestroyed()) return
    const history = this.contents.navigationHistory
    const active = history.getActiveIndex()
    const entries = history.getAllEntries()
    // From the end, so indexes of entries not yet looked at stay valid.
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]
      if (index === active || entry === undefined || !isRemovedEntry(entry.url, removed)) continue
      history.removeEntryAtIndex(index)
    }
    this.update(this.navigationState())
  }

  reload(bypassCache = false): void {
    // Reloading a failed load retries it; the error panel goes away when it starts.
    this.recordLeave({ kind: 'reload', bypassCache })
    if (bypassCache) this.contents.reloadIgnoringCache()
    else this.contents.reload()
  }

  goBack(): void {
    if (!this.contents.navigationHistory.canGoBack()) return
    this.recordLeave({ kind: 'back' })
    this.contents.navigationHistory.goBack()
  }

  goForward(): void {
    if (!this.contents.navigationHistory.canGoForward()) return
    this.recordLeave({ kind: 'forward' })
    this.contents.navigationHistory.goForward()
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

  /**
   * A page asked for site permissions (D-032); the browser UI shows a prompt bar. Resolves
   * with the user's answer, or 'dismissed' if the page navigates, crashes or closes first.
   * One prompt per tab: the same request again joins it, any other gets 'busy' at once.
   */
  requestPermission(
    origin: string,
    permissions: readonly SitePermission[],
  ): Promise<PermissionAnswer> {
    return new Promise((resolve) => {
      const pending = this.pendingPermission
      if (this.disposed || this.contents.isDestroyed()) {
        resolve('dismissed')
        return
      }
      if (pending !== null) {
        if (pending.origin === origin && sameMembers(pending.permissions, permissions)) {
          pending.resolvers.push(resolve)
          return
        }
        // Logged once per prompt so a looping page cannot flood the log.
        if (!this.loggedIgnoredPermission) {
          this.loggedIgnoredPermission = true
          this.options.log.info('dismissed a permission request: a prompt is already shown', {
            tabId: this.id,
          })
        }
        resolve('busy')
        return
      }
      this.loggedIgnoredPermission = false
      this.pendingPermission = { origin, permissions, resolvers: [resolve] }
      this.update({
        permissionRequest: { id: nextPermissionRequestId++, origin, permissions: [...permissions] },
      })
    })
  }

  /**
   * The user answered the prompt `requestId` (ignored if it is no longer shown). An answer
   * only counts while the tab still shows a page of the origin that asked; otherwise the
   * prompt is dismissed unanswered.
   */
  resolvePermission(requestId: number, allow: boolean): void {
    const request = this.state.permissionRequest
    if (request?.id !== requestId || this.contents.isDestroyed()) return
    if (originOf(this.contents.mainFrame.url) !== request.origin) {
      this.options.log.warn('dropped a permission answer: the tab shows another site now', {
        tabId: this.id,
      })
      this.settlePermission('dismissed')
      return
    }
    this.settlePermission(allow ? 'allow' : 'block')
  }

  /** The committed top-level URL ('' before anything committed). */
  get topLevelUrl(): string {
    return this.contents.isDestroyed() ? '' : this.contents.mainFrame.url
  }

  /** Where the main frame is navigating, or null when no main-frame navigation is under way. */
  get pendingMainFrameUrl(): string | null {
    return this.mainFrameTarget
  }

  /**
   * A server or proxy asked for credentials and the auth policy allowed a prompt (D-046): the
   * browser UI shows the sign-in bar (see `AuthPrompts`). `respond` is Electron's `login`
   * callback.
   */
  challengeAuth(challenge: AuthChallengeInTab): void {
    if (this.disposed || this.contents.isDestroyed()) {
      challenge.respond()
      return
    }
    this.auth.challenge(challenge)
  }

  /**
   * The user answered the sign-in prompt `requestId` (ignored if it is no longer shown):
   * credentials go to the waiting request (or the reload of the 401 page), null cancels.
   */
  resolveAuth(requestId: number, credentials: AuthCredentials | null): void {
    this.auth.resolve(requestId, credentials)
  }

  /**
   * Opens the system print dialog for the page (D-045); `onDone` runs when it closes. False
   * (and `onDone` never runs) if there is nothing to print: the new-tab page, or an error or
   * crash panel in place of the page.
   */
  print(onDone: () => void): boolean {
    if (this.disposed || this.contents.isDestroyed() || this.hidesView) return false
    if (!isPrintablePage(this.pageUrl())) return false
    // Released when the dialog closes, and also when the page goes away (navigation, crash,
    // close), in case Chromium never calls back.
    let done = false
    const end = () => {
      if (done) return
      done = true
      if (this.endPrint === end) this.endPrint = null
      onDone()
    }
    this.endPrint = end
    this.contents.print({}, (success, failureReason) => {
      if (!success && failureReason !== 'cancelled') {
        this.options.log.info('printing did not complete', { tabId: this.id, failureReason })
      }
      end()
    })
    return true
  }

  /** Whether the user muted the tab (its own Mute, D-055), not its site (D-067). */
  get userMuted(): boolean {
    return !this.contents.isDestroyed() && this.contents.isAudioMuted() && !this.mutedBySite
  }

  /**
   * What discarding the page could lose that only main sees (D-066): a call (camera,
   * microphone or screen capture was granted) or typing (form input, rich-text editors).
   * Unsaved form controls and `beforeunload` are asked of the page (D-081, D-082).
   */
  get holdsUserState(): { readonly capture: boolean; readonly typed: boolean } {
    return { capture: this.grantedCapture, typed: this.typedInto }
  }

  /** Whether the tab's view has been shown in a window (it can be shared on macOS, D-157). */
  get wasShown(): boolean {
    return this.viewWasAttached
  }

  /** Whether its window shows the tab now (it can be shared on Windows and Linux, D-157). */
  get isShownNow(): boolean {
    return this.hooks.isShown?.(this) ?? false
  }

  /** Its window attached the tab's view (it is shown). */
  noteViewAttached(): void {
    this.viewWasAttached = true
  }

  /** The page was granted the camera, microphone or screen capture (D-066). */
  noteCaptureGranted(): void {
    this.grantedCapture = true
  }

  /** What keeps the tab from discarding (D-081, D-082), and whether it is being unloaded. */
  get discardState(): { readonly hold: DiscardHold | null; readonly unloading: boolean } {
    return { hold: this.discardHold, unloading: this.unloadAttempt !== null }
  }

  /** Keeps the tab from discarding until its page loads a new document or the tab is activated. */
  holdFromDiscard(hold: DiscardHold): void {
    this.discardHold = hold
  }

  /** The user came back to the tab: whatever kept it may have changed (D-081, D-082). */
  releaseDiscardHold(): void {
    this.discardHold = null
  }

  /**
   * What the tab keeps if its webContents was destroyed by an unload for discarding or for
   * the window closing (D-081): the TabManager then replaces it with an UnloadedTab instead
   * of closing it.
   */
  get discarded(): DiscardedPage | null {
    return this.discardedPage
  }

  /**
   * Whether the page's `beforeunload` may keep it when the user leaves (D-081): the user
   * acted on its document. Other pages are closed and left without asking them.
   */
  get mayObjectToLeaving(): boolean {
    return this.userActed && !this.disposed && !this.contents.isDestroyed() && !this.state.isCrashed
  }

  /**
   * Whether the page may go fullscreen (D-081): its window shows it and no "Leave site?"
   * dialog about it is up. Running a page's `beforeunload` gives it user activation, so a
   * hidden or questioned page could otherwise take over the screen.
   */
  get mayGoFullscreen(): boolean {
    return !this.leavePromptShowing && (this.hooks.isShown?.(this) ?? true)
  }

  /** Whether the page may open a popup now: not while a "Leave site?" dialog is up. */
  get mayOpenPopups(): boolean {
    return !this.leavePromptShowing
  }

  /**
   * The user chose Leave: the page's next `beforeunload` objection, within
   * `PENDING_LEAVE_MS`, is ignored (D-081).
   */
  allowNextUnload(): void {
    this.leaveAllowedAt = Date.now()
  }

  /** A "Leave site?" dialog about this page is shown, or no longer (D-081). */
  setLeavePromptShowing(showing: boolean): void {
    this.leavePromptShowing = showing
  }

  /** The user closed the tab and its page has not answered yet (D-081). */
  get closing(): boolean {
    return this.closeTimer !== undefined
  }

  /**
   * The user came back to the tab or started a browser action on it (D-081): a discard
   * still waiting on the page's `beforeunload` no longer decides what an objection means
   * (it goes to "Leave site?"), and the discarder moves on. If the page goes anyway, the
   * tab still becomes an unloaded one (and loads again if it is shown).
   */
  abandonDiscard(): void {
    const attempt = this.unloadAttempt
    if (attempt?.purpose !== 'discard') return
    this.unloadAttempt = null
    attempt.settle('skipped')
  }

  /**
   * Resolves once the page has answered everything sent to it before (D-081): Chromium
   * finishes a cancelled unload only when the page's answer arrives, and drops or cancels an
   * unload started before that. A fixed no-op in the isolated world, at most `timeoutMs`.
   */
  async settleUnload(timeoutMs = 1_000): Promise<void> {
    if (this.disposed || this.contents.isDestroyed()) return
    await this.askPage(PAGE_ROUND_TRIP_SCRIPT, timeoutMs, 'round trip')
  }

  /**
   * Asks the page whether it has unsaved form input (D-082): a fixed, read-only script in
   * an isolated world of the main frame (same-origin frames included) that returns a
   * boolean. `unanswered` if it fails, answers anything else or takes over `timeoutMs`.
   * A clean page is also asked whether it had user activation (D-081), which a discard
   * needs before its unload grants activation; no answer counts as activation.
   */
  async checkUnsavedInput(timeoutMs: number): Promise<InputCheck> {
    if (this.disposed || this.contents.isDestroyed()) return 'gone'
    // Internal pages keep nothing a discard could lose: their changes are saved at once.
    if (this.internalHost !== null) {
      this.activeBeforeUnload = false
      return 'clean'
    }
    const unsaved = await this.askPage(UNSAVED_INPUT_SCRIPT, timeoutMs, 'unsaved-input')
    if (unsaved === 'gone') return 'gone'
    if (unsaved === null) return 'unanswered'
    if (unsaved) return 'unsaved'
    const active = await this.askPage(PAGE_ACTIVATION_SCRIPT, timeoutMs, 'activation')
    if (active === 'gone') return 'gone'
    this.activeBeforeUnload = active !== false
    return 'clean'
  }

  /**
   * Runs one fixed read-only script in the page's isolated world (D-082): its boolean
   * answer, null if it failed, answered anything else or took over `timeoutMs`, or `gone`.
   */
  private async askPage(
    code: string,
    timeoutMs: number,
    what: string,
  ): Promise<boolean | null | 'gone'> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout')
      }, timeoutMs)
    })
    try {
      const result: unknown = await Promise.race([
        this.contents.executeJavaScriptInIsolatedWorld(UNSAVED_INPUT_WORLD_ID, [{ code }]),
        timeout,
      ])
      if (result === 'timeout') {
        this.options.log.info('the page did not answer a check', { tabId: this.id, what })
        return null
      }
      const answer = unsavedInputAnswer(result)
      if (answer === null) {
        this.options.log.warn('a page check gave no answer', { tabId: this.id, what })
      }
      return answer
    } catch (error) {
      if (this.contents.isDestroyed()) return 'gone'
      this.options.log.warn('a page check failed', { tabId: this.id, what, error })
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Unloads the page for discarding (D-081): `close({ waitForBeforeUnload: true })` runs
   * its `beforeunload` handlers first. If one objects on a page the user acted on (or that
   * had activation), the unload is cancelled (no dialog), the page stays and the tab is
   * held; an objection from any other page is overruled. If the page goes, its webContents
   * is destroyed and the TabManager turns the tab into an UnloadedTab with `discarded`.
   * `timeout`: neither happened within `timeoutMs`; the attempt goes on (Chromium ends a
   * hung handler after about 1 s) and either outcome is still handled when it comes.
   */
  unloadForDiscard(timeoutMs: number): Promise<UnloadResult> {
    return this.unload('discard', timeoutMs)
  }

  /**
   * Unloads the page because its window is closing or the app is quitting (D-081), as a
   * discard does, but an objection is reported (`refused`) for the caller to ask the user;
   * after Leave (`allowNextUnload`) the next attempt goes through.
   */
  unloadForLeave(timeoutMs: number): Promise<UnloadResult> {
    return this.unload('leave', timeoutMs)
  }

  private unload(purpose: UnloadAttempt['purpose'], timeoutMs: number): Promise<UnloadResult> {
    if (
      this.disposed ||
      this.contents.isDestroyed() ||
      this.unloadAttempt !== null ||
      this.discardedPage !== null
    ) {
      return Promise.resolve('skipped')
    }
    const session = this.sessionTab()
    if (session === null) return Promise.resolve('skipped')
    const page: DiscardedPage = {
      session,
      title: this.title,
      favicon: this.state.favicon,
      muted: this.userMuted,
    }
    const contents = this.contents
    return new Promise<UnloadResult>((resolve) => {
      let settled = false
      const onDestroyed = () => {
        settle('unloaded')
      }
      const timer = setTimeout(() => {
        settle('timeout')
      }, timeoutMs)
      const settle = (result: UnloadResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        contents.off('destroyed', onDestroyed)
        resolve(result)
      }
      this.unloadAttempt = { purpose, settle }
      this.discardedPage = page
      contents.once('destroyed', onDestroyed)
      contents.close({ waitForBeforeUnload: true })
    })
  }

  /** The TabManager replaced the tab after its page was unloaded (D-081). */
  unloadFinished(): void {
    this.endUnloadAttempt('unloaded')
  }

  /**
   * Closes the tab's page after asking its `beforeunload` (D-081). The TabManager closes
   * the tab when the page is destroyed; if the page objects, the user is asked
   * (`onLeaveRefused`). `force` runs if the page answers nothing within `timeoutMs`.
   */
  closeWithBeforeUnload(timeoutMs: number, force: () => void): void {
    if (this.disposed || this.contents.isDestroyed() || this.closeTimer !== undefined) return
    this.sessionAtClose = this.sessionTab()
    this.recordLeave({ kind: 'close' })
    // The user closes the tab: an abandoned discard's page must not come back unloaded.
    this.discardedPage = null
    this.closeTimer = setTimeout(() => {
      this.closeTimer = undefined
      this.options.log.info('the page did not answer closing: closing it', { tabId: this.id })
      force()
    }, timeoutMs)
    this.contents.close({ waitForBeforeUnload: true })
  }

  /** Ends a pending unload (D-081) with `result`, if there is one. */
  private endUnloadAttempt(result: UnloadResult): void {
    // Also for an abandoned discard (`abandonDiscard`): its page is no longer going.
    if (result !== 'unloaded') this.discardedPage = null
    const attempt = this.unloadAttempt
    if (attempt === null) return
    this.unloadAttempt = null
    attempt.settle(result)
  }

  /** Remembers a browser action that unloads the page, for "Leave site?" (D-081). */
  private recordLeave(action: LeaveAction): void {
    this.abandonDiscard()
    this.recordedLeave = { action, at: Date.now() }
  }

  /**
   * The page's `beforeunload` objects (`will-prevent-unload`, D-081). By `unloadVerdict`:
   * `proceed` calls preventDefault() and the page unloads; otherwise the unload is
   * cancelled, a discard holds the tab, a window close reports `refused`, and a browser
   * action the user started asks "Leave site?" through the TabManager. A navigation the
   * page started itself (a link) stays cancelled: its target is not known here.
   */
  private onUnloadObjection(event: Electron.Event): void {
    const attempt = this.unloadAttempt
    const now = Date.now()
    const bypass = this.leaveAllowedAt !== null && now - this.leaveAllowedAt <= PENDING_LEAVE_MS
    this.leaveAllowedAt = null
    const action = attempt === null ? pendingLeave(this.recordedLeave, now) : null
    this.recordedLeave = null
    const verdict = unloadVerdict({
      purpose: attempt?.purpose ?? 'user',
      userActed: this.userActed,
      pageWasActive: attempt?.purpose === 'discard' && this.activeBeforeUnload,
      bypass,
    })
    if (verdict === 'proceed') {
      event.preventDefault()
      return
    }
    // Any unload in flight (an abandoned discard included) was cancelled: the page stays.
    if (attempt === null) this.discardedPage = null
    if (attempt !== null) {
      if (attempt.purpose === 'discard') {
        this.discardHold = { reason: 'beforeunload', at: Date.now() }
        this.options.log.info('the page refused to unload: the tab is kept', { tabId: this.id })
      }
      this.endUnloadAttempt('refused')
      return
    }
    if (action?.kind === 'close') {
      clearTimeout(this.closeTimer)
      this.closeTimer = undefined
      this.sessionAtClose = null
    }
    if (action === null) {
      this.options.log.info('the page kept a navigation it started from unloading it', {
        tabId: this.id,
      })
      return
    }
    this.hooks.onLeaveRefused?.(this, action)
  }

  /** Mutes or unmutes the tab's audio (the speaker button, the tab menu; D-055). */
  setMuted(muted: boolean): void {
    if (this.contents.isDestroyed()) return
    this.mutedBySite = false
    this.contents.setAudioMuted(muted)
    this.update({ isMuted: this.contents.isAudioMuted() })
  }

  /**
   * The site of the tab's page was muted or unmuted (D-067), or the tab committed a page:
   * a muted site mutes the tab; unmuting it only unmutes a tab its site had muted.
   */
  applySiteMute(siteMuted: boolean): void {
    if (this.contents.isDestroyed()) return
    if (siteMuted) {
      if (this.contents.isAudioMuted()) return
      this.contents.setAudioMuted(true)
      this.mutedBySite = true
    } else {
      if (!this.mutedBySite) return
      this.contents.setAudioMuted(false)
      this.mutedBySite = false
    }
    this.update({ isMuted: this.contents.isAudioMuted() })
  }

  /** The page's URL as its site's mute sees it ('' when nothing committed). */
  get committedUrl(): string {
    return this.contents.isDestroyed() ? '' : this.contents.getURL()
  }

  /** Zooms the page one step, or back to 100%. Chromium keeps zoom per host. */
  zoom(direction: ZoomDirection): void {
    if (this.contents.isDestroyed()) return
    this.contents.setZoomFactor(nextZoomFactor(this.contents.getZoomFactor(), direction))
    this.refreshZoom()
  }

  /** Re-reads the zoom (another tab of the same host may have changed it). */
  refreshZoom(): void {
    if (this.contents.isDestroyed()) return
    this.update({ zoomPercent: zoomPercentOf(this.contents.getZoomFactor()) })
  }

  focus(): void {
    if (!this.contents.isDestroyed()) this.contents.focus()
  }

  /** Which document the tab shows (see `documentGeneration`). */
  get document(): number {
    return this.documentGeneration
  }

  /**
   * Opens the find bar (Cmd/Ctrl+F). False if the page cannot be searched: an error or crash
   * panel shows instead of it.
   */
  openFind(): boolean {
    if (this.disposed || this.contents.isDestroyed() || this.hidesView) return false
    this.finder.openBar()
    return true
  }

  setFindQuery(query: string): void {
    if (this.disposed || this.contents.isDestroyed()) return
    this.finder.setQuery(query)
  }

  /** Next or previous match; opens the bar if it is closed. False if the page cannot be searched. */
  stepFind(direction: FindDirection): boolean {
    if (this.disposed || this.contents.isDestroyed() || this.hidesView) return false
    this.finder.step(direction)
    return true
  }

  /** Closes the find bar; the active match stays selected. */
  closeFind(): void {
    if (this.disposed || this.contents.isDestroyed()) return
    this.finder.close()
  }

  /** Whether the find bar is open with something to search for. */
  get hasFindQuery(): boolean {
    return this.finder.isOpen && (this.finder.state?.query ?? '') !== ''
  }

  /** The tab moved to another window (D-048): that window's manager gets its events now. */
  setHooks(hooks: TabHooks): void {
    this.hooks = hooks
  }

  /** Destroys the webContents. Safe to call more than once. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearTimeout(this.closeTimer)
    this.closeTimer = undefined
    // A pending unload ends without the page: the caller moves on (D-081).
    this.endUnloadAttempt('skipped')
    // Chromium waits for an answer to every request; no state update after disposal.
    this.settlePermission('dismissed')
    this.auth.ended()
    this.endPrint?.()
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
    this.hooks.onChange(this)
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

  /** The committed URL, or the one first requested before anything committed. */
  private pageUrl(): string {
    const url = this.contents.isDestroyed() ? '' : this.contents.getURL()
    return url === '' ? this.requestedUrl : url
  }

  private setBackgroundFor(url: string): void {
    this.view.setBackgroundColor(
      url.startsWith(`${INTERNAL_SCHEME}:`) ? internalBackground() : WEB_BACKGROUND,
    )
  }

  private attachListeners(): void {
    const contents = this.contents

    // Replaces the deny-all handler installed by the global hardening for this webContents.
    contents.setWindowOpenHandler((details) => this.hooks.onWindowOpen(this, details))

    contents.on('did-start-loading', () => {
      this.update({ isLoading: true, isCrashed: false })
    })
    contents.on('did-stop-loading', () => {
      this.update({ isLoading: false, ...this.navigationState() })
    })
    contents.on('input-event', (_event, input) => {
      if (isUserAction(input.type)) this.downloadBudget.userActed()
      // Chromium's activation rule: not a modifier key alone (the Cmd of Cmd+W), not Esc.
      if (activatesPage(input)) this.userActed = true
      if (isTyping(input)) this.typedInto = true
    })
    // A `beforeunload` handler objects (D-081). preventDefault() unloads the page anyway;
    // otherwise the unload is cancelled (Electron shows no dialog).
    contents.on('will-prevent-unload', (event) => {
      this.onUnloadObjection(event)
    })
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame) return
      this.typedNavigation.started(details.url, details.isSameDocument)
      if (details.isSameDocument) return
      // Another navigation (typed URL, Back, a link) replaces the restored entry's load.
      if (this.restoringUrl !== null && details.url !== this.restoringUrl) {
        this.restoringUrl = null
      }
      this.setBackgroundFor(details.url)
      this.mainFrameTarget = details.url
      // The navigation got past the page's beforeunload: nothing is waiting on it.
      this.recordedLeave = null
      this.leaveAllowedAt = null
      // A prompt belongs to the page that raised it. The error state is kept until another
      // document commits: a navigation that never commits (stopped, 204, download) must not
      // reveal the blank error document with the failed URL's security indicator.
      this.dropExternalRequest()
      this.settlePermission('dismissed')
      this.auth.navigationStarted()
    })
    contents.on('did-redirect-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.mainFrameTarget = details.url
    })
    contents.on('did-navigate', (_event, url) => {
      this.documentGeneration += 1
      this.grantedCapture = false
      this.typedInto = false
      this.userActed = false
      this.discardHold = null
      // An unload that never ended belongs to the old document (D-081).
      this.endUnloadAttempt('skipped')
      this.mainFrameTarget = null
      this.fileTitle = null
      this.downloadBudget.pdfViewerShows(null)
      this.endPrint?.()
      // Find results belong to the document; the bar stays open with its query. Only on
      // commit: a navigation that never commits (204, a download) keeps the page and them.
      this.finder.onNewDocument()
      // The old document can still ask after the navigation started (a timer, pagehide):
      // its prompt must not outlive it.
      this.settlePermission('dismissed')
      // Ends the old page's prompt; shows the one for this page's 401, if it was challenged.
      this.auth.committed(url)
      // A muted site mutes its pages, whichever tab shows them (D-067).
      if (this.hooks.isSiteMuted !== undefined) this.applySiteMute(this.hooks.isSiteMuted(url))
      // Electron reports error-page commits through did-fail-provisional-load, not here, so
      // failed loads never reach history. Back, forward and reload commit an entry that
      // already has its title, and send no title update if it does not change.
      this.pageTitle = committedTitle(this.contents.getTitle(), url).slice(0, MAX_TITLE_LENGTH)
      const kind = this.commitKind(false)
      // Redirects keep it: the page the typed address ended up at is the typed visit.
      const typed = this.typedNavigation.committed()
      if (this.restoringUrl !== null) {
        // The page was visited in an earlier session; later title updates are not recorded.
        this.restoringUrl = null
        this.visits?.reset()
      } else {
        this.visits?.commit(url, kind, this.pageTitle, typed)
      }
      // A new document: its icon and title are unknown until the page reports them.
      this.faviconRequest += 1
      this.faviconAbort?.abort()
      // Electron reports error-page commits through did-fail-provisional-load, not here.
      this.update({
        ...this.navigationState(),
        error: null,
        favicon: null,
        title: this.contents.getTitle().slice(0, MAX_TITLE_LENGTH),
        // Zoom is kept per host, so a new document may have another.
        zoomPercent: zoomPercentOf(this.contents.getZoomFactor()),
      })
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      this.typedNavigation.inPage()
      // Holds stay: a single-page app that only changes its URL keeps its form and handler.
      this.visits?.commit(url, this.commitKind(true), this.pageTitle)
      this.update(this.navigationState())
    })
    contents.on('page-title-updated', (_event, title) => {
      const bounded = title.slice(0, MAX_TITLE_LENGTH)
      // A PDF's file name stays rather than the URL Chromium makes its title from.
      if (this.fileTitle !== null && committedTitle(bounded, this.contents.getURL()) === '') return
      this.update({ title: bounded })
      // (Electron's explicitSet is false only for titles it makes up for file: URLs, which
      // history never records.) A page clearing its title keeps the known one in history.
      if (bounded === '') return
      this.pageTitle = bounded
      this.visits?.title(bounded)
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
        if (!isMainFrame) return
        // A restore that failed or was stopped is over; what loads next is a new visit.
        this.restoringUrl = null
        this.typedNavigation.failed()
        // The navigation is over (stopped, failed, or became a download): so is its prompt.
        this.mainFrameTarget = null
        this.auth.ended()
        if (errorCode === ERR_ABORTED) return
        // The error document replaces the page: its title must not land on that page's row.
        this.pageTitle = ''
        this.visits?.reset()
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
    // The built-in PDF viewer (D-047). Its frame is a child of the main frame for a PDF
    // document, and also for any page with a PDF <embed> or <object> of its own; the viewer's
    // child frame holds the PDF itself.
    contents.on(
      'did-frame-navigate',
      (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
        if (isMainFrame) return
        const frame = webFrameMain.fromId(frameProcessId, frameRoutingId)
        const mainFrameId = this.contents.mainFrame.frameTreeNodeId
        const pageUrl = this.contents.getURL()
        // The viewer showing the tab's own document (not an embed): its Download button may
        // save it even when the page's download budget is spent (input in the viewer's
        // out-of-process frame never reaches 'input-event').
        const viewer = frame?.parent
        if (
          viewer !== null &&
          viewer !== undefined &&
          isPdfViewerUrl(viewer.url) &&
          viewer.parent?.frameTreeNodeId === mainFrameId &&
          withoutFragment(url) === withoutFragment(pageUrl)
        ) {
          this.downloadBudget.pdfViewerShows(pageUrl)
          return
        }
        if (!isPdfViewerUrl(url) || frame?.parent?.frameTreeNodeId !== mainFrameId) return
        // A PDF has no title of its own; Chromium shows its URL. Like Chrome, show the file
        // name (the URL's, not a Content-Disposition name: Electron does not expose it here).
        // The document's own title, if it has one, wins (a page around a PDF embed).
        if (committedTitle(this.pageTitle, pageUrl) !== '') return
        const title = fileNameTitle(pageUrl).slice(0, MAX_TITLE_LENGTH)
        if (title === '') return
        this.fileTitle = title
        this.pageTitle = title
        this.visits?.title(title)
        this.update({ title })
      },
    )
    contents.on('found-in-page', (_event, result) => {
      this.finder.onResult(result)
    })
    contents.on('render-process-gone', (_event, details) => {
      this.options.log.warn('tab renderer process gone', { tabId: this.id, reason: details.reason })
      this.settlePermission('dismissed')
      this.auth.ended()
      this.endPrint?.()
      this.finder.onPageGone()
      // A crashed page cannot answer an unload: it is no longer being unloaded (D-081).
      this.endUnloadAttempt('skipped')
      this.update({ isCrashed: true, isLoading: false })
    })
  }

  /** Classifies a main-frame commit for history; replaceState keeps the entry in place. */
  private commitKind(sameDocument: boolean): CommitKind {
    const history = this.contents.navigationHistory
    const entry = { index: history.getActiveIndex(), count: history.length() }
    const replaced = entry.index === this.entry.index && entry.count === this.entry.count
    this.entry = entry
    if (!sameDocument) return 'document'
    return replaced ? 'replace' : 'push'
  }

  /** Ends the pending permission prompt, if any, answering every request waiting on it. */
  private settlePermission(answer: PermissionAnswer): void {
    const pending = this.pendingPermission
    if (pending === null) return
    this.pendingPermission = null
    this.update({ permissionRequest: null })
    for (const resolve of pending.resolvers) resolve(answer)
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

function sameMembers<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item))
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && 'errno' in error && error.errno === ERR_ABORTED
}
