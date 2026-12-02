import { loginOriginOf } from '@shared/passwords'
import type { Logger } from '../logging'
import {
  CAPTURE_INSTALL_SCRIPT,
  CAPTURE_PEEK_SCRIPT,
  CAPTURE_TAKE_SCRIPT,
  capturedLoginAnswer,
  LOGIN_FORM_SHOWN_SCRIPT,
  fillAnswer,
  fillScript,
  PASSWORDS_WORLD_ID,
  type CapturedLogin,
  type FillAnswer,
} from './page-scripts'

/** The webContents events a tab's login capture follows. */
interface ContentsEvents {
  'dom-ready': () => void
  'did-finish-load': () => void
  'input-event': (event: unknown, input: { type: string; key?: string }) => void
  'did-start-navigation': (details: {
    isMainFrame: boolean
    isSameDocument: boolean
    /** The frame that started it; null or absent when the browser did (typed, reload, …). */
    initiator?: unknown
  }) => void
  'did-navigate': (event: unknown, url: string, httpResponseCode: number) => void
  'did-fail-provisional-load': (
    event: unknown,
    errorCode: number,
    description: string,
    url: string,
    isMainFrame: boolean,
  ) => void
  'render-process-gone': () => void
  destroyed: () => void
}

/** What login capture uses of a tab's webContents (structurally Electron's). */
export interface LoginContents {
  readonly id: number
  isDestroyed(): boolean
  /** The committed main-frame URL. */
  getURL(): string
  /** The main frame's origin: `"null"` when opaque (e.g. a `Content-Security-Policy: sandbox` page). */
  readonly mainFrame: { readonly origin: string }
  on<E extends keyof ContentsEvents>(event: E, listener: ContentsEvents[E]): unknown
  off<E extends keyof ContentsEvents>(event: E, listener: ContentsEvents[E]): unknown
  executeJavaScriptInIsolatedWorld(
    worldId: number,
    scripts: { code: string }[],
    userGesture?: boolean,
  ): Promise<unknown>
}

/** A login the user submitted on `origin`, waiting for the page to show it worked. */
export interface SubmittedLogin {
  readonly origin: string
  readonly username: string
  readonly password: string
  readonly source: 'form' | 'http-auth'
}

export interface TabLoginsHost {
  /** Whether the tab may capture at all: a regular window's tab, saving turned on. */
  mayCapture(): boolean
  /** A login seems to have succeeded on the page: offer to save it (or count its use). */
  submitted(login: SubmittedLogin): void
  /** The tab's page changed (its key button may change). */
  pageChanged(): void
  /** A new document committed: an offer shown long enough ago ends. */
  committed(): void
  readonly log: Pick<Logger, 'debug' | 'info' | 'warn'>
}

/** How long main waits for a page script. */
const SCRIPT_TIMEOUT_MS = 1_000
/** After a click or Enter: when to read what the page remembered (submit handlers run first). */
const PEEK_DELAYS_MS = [60, 400] as const
/** After a click or Enter without a navigation: when to look for the password field gone. */
const GONE_CHECK_DELAYS_MS = [1_200, 2_500, 5_000] as const
/** While the user types in the page, it is read this long after the last key. */
const TYPING_PEEK_DELAY_MS = 300
/** A peeked login stands in for the take at navigation for this long. */
const PEEK_FALLBACK_MS = 10_000
/** A submitted login waits this long for its page to commit. */
const SUBMITTED_TTL_MS = 30_000
/** After a sign-in's next page commits: how long it may load before its form is looked for. */
const NEXT_PAGE_CHECK_MS = 10_000

/**
 * One tab's login capture and filling (D-105, D-106). Capture runs only while `mayCapture()`
 * (never in private windows) and on a page whose origin is not opaque. Main reads the page only
 * at these moments: when the user presses the mouse or Enter in the page, shortly after a
 * click or Enter (a submit), when they pause typing in it, when the page starts a main-frame
 * navigation (not one the browser started: typed, reload, back or forward), a few seconds
 * after a submit without navigation (a single-page app's sign-in), and once the next page of
 * a sign-in has loaded. What it reads is the submitted login, or else the form of the
 * password field the user typed into. A login is offered only once the next page commits
 * with a status under 400 and, on the login's origin, shows no password field (a sign-in form
 * shown again means it failed), or when its password field disappeared.
 */
export class TabLogins {
  private disposed = false
  private timers = new Set<ReturnType<typeof setTimeout>>()
  /** The latest login read after the user's click or Enter, and when. */
  private peeked: { readonly login: CapturedLogin; readonly at: number } | null = null
  /** A login submitted by a navigation that has not committed yet. */
  private submittedLogin: (SubmittedLogin & { readonly at: number }) | null = null
  /** A sign-in whose next page committed: offered once that page shows no login form. */
  private nextPage: { readonly login: SubmittedLogin; readonly commits: number } | null = null
  private peekExpiry: ReturnType<typeof setTimeout> | undefined
  private submittedExpiry: ReturnType<typeof setTimeout> | undefined
  private readonly listeners: { [E in keyof ContentsEvents]: ContentsEvents[E] }
  private typingTimer: ReturnType<typeof setTimeout> | undefined
  /** Main-frame commits so far: tells whether a take answered before the next commit. */
  private commits = 0

  constructor(
    private readonly contents: LoginContents,
    private readonly host: TabLoginsHost,
    private readonly now: () => number = Date.now,
  ) {
    this.listeners = {
      'dom-ready': () => {
        this.install()
      },
      'did-finish-load': () => {
        this.install()
        void this.checkNextPage()
      },
      'input-event': (_event, input) => {
        const enter = input.type === 'keyDown' && (input.key === 'Enter' || input.key === 'Return')
        // A press may submit: read what the page holds before the click or Enter is handled
        // (a fast server can replace the page before a later read is answered).
        if (input.type === 'mouseDown' || enter) this.peekNow()
        else if (input.type === 'keyDown') this.peekAfterTyping()
        if (input.type === 'mouseUp' || enter) this.userMaySubmit()
      },
      'did-start-navigation': (details) => {
        if (!details.isMainFrame || details.isSameDocument) return
        // Typed, reloaded, back or forward from the browser UI: no frame started it, and
        // what the user typed in the page was not submitted.
        if (details.initiator === null || details.initiator === undefined) this.setPeeked(null)
        else void this.navigationStarted()
      },
      'did-navigate': (_event, url, httpResponseCode) => {
        this.committed(url, httpResponseCode)
      },
      'did-fail-provisional-load': (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame) this.setSubmitted(null)
      },
      'render-process-gone': () => {
        this.reset()
      },
      destroyed: () => {
        this.dispose()
      },
    }
    for (const [event, listener] of Object.entries(this.listeners)) {
      contents.on(event as keyof ContentsEvents, listener)
    }
  }

  /**
   * The login origin of the committed page: null for anything but http(s), and for a page
   * whose origin is opaque although its URL is not (a `Content-Security-Policy: sandbox`
   * document): its script cannot be told apart from another site's.
   */
  get origin(): string | null {
    if (this.contents.isDestroyed()) return null
    const origin = loginOriginOf(this.contents.getURL())
    if (origin === null) return null
    let frameOrigin: string
    try {
      frameOrigin = this.contents.mainFrame.origin
    } catch (error) {
      // The frame went away (the tab is closing): no page to log in to.
      this.host.log.debug('no main frame origin', { contentsId: this.contents.id, error })
      return null
    }
    return frameOrigin === origin ? origin : null
  }

  /**
   * The user answered an HTTP sign-in prompt for `origin` (D-046): offered once the page it
   * was for commits without another refusal.
   */
  authAnswered(origin: string, username: string, password: string): void {
    if (!this.host.mayCapture() || username === '' || password === '') return
    this.setSubmitted({ origin, username, password, source: 'http-auth', at: this.now() })
  }

  /**
   * Fills a login into the page (only ever called for the user's own action in the browser
   * UI). The caller has checked `origin` against the committed page; the script checks it
   * again in the document it runs in.
   */
  async fill(origin: string, username: string, password: string): Promise<FillAnswer | null> {
    if (this.contents.isDestroyed()) return null
    const answer = await this.run(fillScript(origin, username, password), 'fill')
    return fillAnswer(answer)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.reset()
    for (const [event, listener] of Object.entries(this.listeners)) {
      this.contents.off(event as keyof ContentsEvents, listener)
    }
  }

  private reset(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    clearTimeout(this.typingTimer)
    this.typingTimer = undefined
    this.setPeeked(null)
    this.setSubmitted(null)
    this.nextPage = null
  }

  /** Remembers a peeked login, forgotten after PEEK_FALLBACK_MS. */
  private setPeeked(login: CapturedLogin | null): void {
    clearTimeout(this.peekExpiry)
    this.peekExpiry = undefined
    this.peeked = login === null ? null : { login, at: this.now() }
    if (login === null) return
    this.peekExpiry = setTimeout(() => {
      this.peekExpiry = undefined
      this.peeked = null
    }, PEEK_FALLBACK_MS)
  }

  /** Remembers a submitted login, forgotten after SUBMITTED_TTL_MS. */
  private setSubmitted(login: (SubmittedLogin & { readonly at: number }) | null): void {
    clearTimeout(this.submittedExpiry)
    this.submittedExpiry = undefined
    this.submittedLogin = login
    if (login === null) return
    this.submittedExpiry = setTimeout(() => {
      this.submittedExpiry = undefined
      this.submittedLogin = null
    }, SUBMITTED_TTL_MS)
  }

  private schedule(delayMs: number, task: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      if (!this.disposed && !this.contents.isDestroyed()) task()
    }, delayMs)
    this.timers.add(timer)
  }

  private install(): void {
    if (!this.host.mayCapture() || this.origin === null) return
    void this.run(CAPTURE_INSTALL_SCRIPT, 'install')
  }

  private peekNow(): void {
    const origin = this.origin
    if (!this.host.mayCapture() || origin === null) return
    void this.peek(origin)
  }

  /** The user is typing in the page: read it once they pause. */
  private peekAfterTyping(): void {
    if (!this.host.mayCapture() || this.origin === null) return
    if (this.typingTimer !== undefined) {
      clearTimeout(this.typingTimer)
      this.timers.delete(this.typingTimer)
    }
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      this.typingTimer = undefined
      if (!this.disposed && !this.contents.isDestroyed()) this.peekNow()
    }, TYPING_PEEK_DELAY_MS)
    this.typingTimer = timer
    this.timers.add(timer)
  }

  /** A click or Enter reached the page: it may have submitted a login. */
  private userMaySubmit(): void {
    if (!this.host.mayCapture() || this.origin === null) return
    const origin = this.origin
    for (const delay of PEEK_DELAYS_MS) {
      this.schedule(delay, () => {
        void this.peek(origin)
      })
    }
    for (const delay of GONE_CHECK_DELAYS_MS) {
      this.schedule(delay, () => {
        void this.checkGone(origin)
      })
    }
  }

  /** Reads what the page remembers, if the same document is still shown. */
  private async read(script: string, what: string, origin: string): Promise<CapturedLogin | null> {
    if (this.origin !== origin) return null
    const login = capturedLoginAnswer(await this.run(script, what))
    // The page answers for its own document only: one on another origin (it navigated
    // meanwhile, or a frame lied) is not this tab's login.
    if (login?.origin !== origin) return null
    return login
  }

  private async peek(origin: string): Promise<void> {
    const login = await this.read(CAPTURE_PEEK_SCRIPT, 'peek', origin)
    if (login !== null) this.setPeeked(login)
  }

  /** A single-page app: the password field left the page without a navigation. */
  private async checkGone(origin: string): Promise<void> {
    if (this.submittedLogin !== null) return
    const login = await this.read(CAPTURE_PEEK_SCRIPT, 'check', origin)
    if (login?.gone !== true) return
    const taken = await this.read(CAPTURE_TAKE_SCRIPT, 'take', origin)
    if (taken === null) return
    this.setPeeked(null)
    this.host.submitted({ ...this.submittedOf(taken), source: 'form' })
  }

  private submittedOf(login: CapturedLogin): Omit<SubmittedLogin, 'source'> {
    return { origin: login.origin, username: login.username, password: login.password }
  }

  private async navigationStarted(): Promise<void> {
    if (!this.host.mayCapture()) return
    const origin = this.origin
    if (origin === null) return
    // What the page held at the user's last press or pause in typing stands for the login
    // at once: Electron runs page scripts only once a loading page has committed, so the
    // take below may answer only after the next page is there (and then from it: null).
    const peeked = this.peeked
    this.setPeeked(null)
    if (
      peeked !== null &&
      peeked.login.origin === origin &&
      this.now() - peeked.at < PEEK_FALLBACK_MS
    ) {
      this.setSubmitted({ ...this.submittedOf(peeked.login), source: 'form', at: this.now() })
    }
    // If the old document answers before the commit, its submitted login is the one.
    const commits = this.commits
    const taken = await this.read(CAPTURE_TAKE_SCRIPT, 'take', origin).catch(() => null)
    if (taken === null || this.commits !== commits) return
    this.setSubmitted({ ...this.submittedOf(taken), source: 'form', at: this.now() })
  }

  private committed(url: string, httpResponseCode: number): void {
    this.commits += 1
    this.setPeeked(null)
    this.nextPage = null
    this.host.committed()
    this.host.pageChanged()
    const submitted = this.submittedLogin
    if (submitted === null) return
    if (this.now() - submitted.at > SUBMITTED_TTL_MS) {
      this.setSubmitted(null)
      return
    }
    // An HTTP sign-in is answered by the reload of its own page: a 401 means refused.
    if (submitted.source === 'http-auth' && loginOriginOf(url) !== submitted.origin) return
    this.setSubmitted(null)
    if (httpResponseCode >= 400) return
    const { origin, username, password, source } = submitted
    const login = { origin, username, password, source }
    // Many sites answer a wrong password with 200 and the sign-in form again: offering then
    // would replace a good saved password ("Update"). Wait for the page to show no form.
    if (source === 'form' && loginOriginOf(url) === origin) {
      const commits = this.commits
      this.nextPage = { login, commits }
      this.schedule(NEXT_PAGE_CHECK_MS, () => {
        if (this.nextPage?.commits === commits) void this.checkNextPage()
      })
      return
    }
    this.host.submitted(login)
  }

  /** The next page of a sign-in has loaded: offer its login unless it shows a login form. */
  private async checkNextPage(): Promise<void> {
    const waiting = this.nextPage
    if (waiting === null) return
    this.nextPage = null
    if (this.commits !== waiting.commits || this.origin !== waiting.login.origin) return
    const shown = await this.run(LOGIN_FORM_SHOWN_SCRIPT, 'form-check')
    if (this.commits !== waiting.commits) return
    if (shown !== false) {
      this.host.log.info('a sign-in form was shown again: no offer', {
        contentsId: this.contents.id,
        answered: shown === true,
      })
      return
    }
    this.host.submitted(waiting.login)
  }

  /** Runs one fixed script in the passwords world: its answer, or null (failed, too slow). */
  private async run(code: string, what: string): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.contents.executeJavaScriptInIsolatedWorld(PASSWORDS_WORLD_ID, [{ code }]),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            resolve(null)
          }, SCRIPT_TIMEOUT_MS)
        }),
      ])
    } catch (error) {
      // The page navigated or closed meanwhile. Never the script: it may hold a password.
      if (!this.contents.isDestroyed()) {
        this.host.log.debug('a login script failed', {
          contentsId: this.contents.id,
          what,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      }
      return null
    } finally {
      clearTimeout(timer)
    }
  }
}
