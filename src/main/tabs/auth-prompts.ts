import { AUTH_PROMPT_TIMEOUT_MS, AUTH_REPLAY_TTL_MS } from '@shared/http-auth'
import type { AuthCredentials, AuthRequest } from '@shared/ipc/contract'
import type { Logger } from '../logging'

/** Electron's `login` callback: a user name and password sign in, no arguments cancel. */
export type AuthResponder = (username?: string, password?: string) => void

/** What a prompt shows, as main resolved it (`authRequestOf`). */
export type AuthPromptContent = Omit<AuthRequest, 'id' | 'takeFocus'>

/** A challenge in this tab that the auth policy allowed to prompt. */
export interface AuthChallengeInTab {
  readonly url: string
  /** The tab's own main-frame navigation (`evaluateAuthChallenge`). */
  readonly mainFrame: boolean
  readonly content: AuthPromptContent
  readonly respond: AuthResponder
}

export interface AuthPromptsHost {
  readonly tabId: number
  readonly log: Pick<Logger, 'info' | 'warn'>
  /** Shows the prompt in the tab's state, or hides it (null). */
  publish(request: AuthRequest | null): void
  /** Whether the tab's page has the keyboard focus right now. */
  pageHasFocus(): boolean
  /** Reloads the main frame, to send credentials typed over a committed 401 page. */
  reload(): void
  /** A prompt appeared; `takeFocus`: the browser UI should take the keyboard. */
  shown(takeFocus: boolean): void
}

type Shown =
  | {
      readonly id: number
      /** A request is waiting on Electron's callback (a subresource, a frame, a proxy). */
      readonly kind: 'request'
      readonly respond: AuthResponder
      readonly timer: ReturnType<typeof setTimeout>
    }
  | {
      readonly id: number
      /** Over the committed 401 page of the main frame: signing in reloads it. */
      readonly kind: 'page'
      readonly url: string
    }

let nextAuthRequestId = 1

/**
 * One tab's sign-in prompts (D-046), Electron-free:
 *
 * - **Main-frame challenges** (from a site, not a proxy) are cancelled at once, so the
 *   server's 401 page commits and the address bar, security chip and page all show the site
 *   that asks; the prompt then appears over that page. Signing in keeps the credentials (in
 *   memory, for AUTH_REPLAY_TTL_MS) and reloads; the reload's challenge for that URL is
 *   answered with them, once. This is Chrome's model.
 * - **Other challenges** (same-origin subresources and frames, proxies) hold Electron's
 *   callback while the prompt shows, for at most AUTH_PROMPT_TIMEOUT_MS: Electron gives no
 *   signal when the page abandons the request.
 * - One prompt per tab: other challenges meanwhile are cancelled (the page gets the 401).
 *   Navigation, a crash or closing the tab ends it.
 */
export class AuthPrompts {
  private shownPrompt: Shown | null = null
  /** A cancelled main-frame challenge: prompt once its 401 page commits at `url`. */
  private deferred: { readonly url: string; readonly content: AuthPromptContent } | null = null
  /** Credentials for the reload of a committed 401 page. */
  private replay: {
    readonly url: string
    readonly credentials: AuthCredentials
    readonly expires: number
  } | null = null
  /** The last prompt was answered with credentials (a refusal asks again, focused). */
  private signedInLast = false
  private loggedIgnored = false

  constructor(
    private readonly host: AuthPromptsHost,
    private readonly now: () => number = Date.now,
  ) {}

  /** The id of the prompt shown, if any. */
  get shownId(): number | null {
    return this.shownPrompt?.id ?? null
  }

  challenge(challenge: AuthChallengeInTab): void {
    if (challenge.mainFrame && challenge.content.kind === 'server') {
      const replay = this.replay
      this.replay = null
      if (replay !== null && replay.url === challenge.url && replay.expires > this.now()) {
        this.answer(challenge.respond, replay.credentials)
        return
      }
      // Let the 401 page commit, then ask over it.
      this.deferred = { url: challenge.url, content: challenge.content }
      this.answer(challenge.respond, null)
      return
    }
    if (this.shownPrompt !== null) {
      // Logged once per prompt so a looping page cannot flood the log.
      if (!this.loggedIgnored) {
        this.loggedIgnored = true
        this.host.log.info('cancelled a sign-in request: a prompt is already shown', {
          tabId: this.host.tabId,
        })
      }
      this.answer(challenge.respond, null)
      return
    }
    const id = nextAuthRequestId++
    const timer = setTimeout(() => {
      if (this.shownPrompt?.id !== id) return
      this.host.log.info('a sign-in prompt timed out', { tabId: this.host.tabId })
      this.settle(null)
    }, AUTH_PROMPT_TIMEOUT_MS)
    this.shownPrompt = { id, kind: 'request', respond: challenge.respond, timer }
    this.show(id, challenge.content)
  }

  /** The user answered prompt `requestId` (ignored unless it is the one shown). */
  resolve(requestId: number, credentials: AuthCredentials | null): void {
    const shown = this.shownPrompt
    if (shown?.id !== requestId) return
    this.signedInLast = credentials !== null
    if (shown.kind === 'request') {
      this.settle(credentials)
      return
    }
    this.settle(null)
    if (credentials === null) return
    this.replay = { url: shown.url, credentials, expires: this.now() + AUTH_REPLAY_TTL_MS }
    this.host.reload()
  }

  /** A main-frame navigation started: the shown prompt belongs to the page that is leaving. */
  navigationStarted(): void {
    this.settle(null)
    this.deferred = null
  }

  /** A new main-frame document committed at `url`. */
  committed(url: string): void {
    this.settle(null)
    this.replay = null
    const deferred = this.deferred
    this.deferred = null
    if (deferred?.url !== url) return
    const id = nextAuthRequestId++
    this.shownPrompt = { id, kind: 'page', url }
    this.show(id, deferred.content)
  }

  /** The main-frame navigation failed or was stopped; or the page crashed or closed. */
  ended(): void {
    this.settle(null)
    this.deferred = null
    this.replay = null
  }

  private show(id: number, content: AuthPromptContent): void {
    this.loggedIgnored = false
    // The prompt takes the keyboard only from the page: never from the address bar or another
    // browser UI field the user is typing in. A refusal of what the user just sent asks again
    // with the focus (it was in the prompt).
    const takeFocus = this.host.pageHasFocus() || (content.retry && this.signedInLast)
    this.signedInLast = false
    // Who asks, never what is answered.
    this.host.log.info('showing a sign-in prompt', { tabId: this.host.tabId, kind: content.kind })
    this.host.publish({ id, ...content, takeFocus })
    this.host.shown(takeFocus)
  }

  /** Ends the shown prompt, if any: signs its request in with `credentials`, or cancels. */
  private settle(credentials: AuthCredentials | null): void {
    const shown = this.shownPrompt
    if (shown === null) return
    this.shownPrompt = null
    this.host.publish(null)
    if (shown.kind === 'request') {
      clearTimeout(shown.timer)
      this.answer(shown.respond, credentials)
    }
  }

  private answer(respond: AuthResponder, credentials: AuthCredentials | null): void {
    try {
      if (credentials === null) respond()
      else respond(credentials.username, credentials.password)
    } catch (error) {
      // The request may be gone (Chromium cancelled it); nothing is waiting any more.
      this.host.log.warn('could not answer a sign-in request', { tabId: this.host.tabId, error })
    }
  }
}
