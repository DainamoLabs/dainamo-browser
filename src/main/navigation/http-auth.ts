import type { App, AuthInfo, AuthenticationResponseDetails, Event, WebContents } from 'electron'
import { evaluateAuthChallenge, MAX_AUTH_REALM_LENGTH } from '@shared/http-auth'
import { isPermissionOrigin } from '@shared/permissions'
import { untrustedLine } from '../context-menu/menu-text'
import { urlForLogFrom, type Logger } from '../logging'
import type { AuthPromptContent, AuthResponder } from '../tabs/auth-prompts'
import type { Tab } from '../tabs/tab'

/** What the handler needs of a tab (the real `Tab`, or a fake in tests). */
export type AuthTab = Pick<Tab, 'id' | 'topLevelUrl' | 'pendingMainFrameUrl' | 'challengeAuth'>

export interface HttpAuthOptions {
  /** The tab whose webContents id this is, if it is one. */
  readonly tabOf: (contentsId: number) => AuthTab | undefined
  readonly log: Logger
}

/**
 * HTTP authentication (Basic, Digest, NTLM, Negotiate) and proxy authentication challenges
 * (D-046). Every challenge Chromium cannot answer from its own cache comes here, for every
 * session: only a tab's allowed challenges (`evaluateAuthChallenge`) reach the user as a
 * prompt; everything else (the browser UI, internal pages, cross-origin subresources,
 * requests without a webContents such as service workers) is cancelled, so the page gets
 * the 401 or 407 response. Credentials pass from the prompt straight to Electron's callback.
 */
export function createLoginHandler({ tabOf, log }: HttpAuthOptions) {
  return (
    event: Event,
    contents: WebContents | null,
    details: AuthenticationResponseDetails,
    authInfo: AuthInfo,
    respond: AuthResponder,
  ): void => {
    // Electron's default would cancel too, but only if nobody handles it: decide here.
    event.preventDefault()
    const tab = contents === null ? undefined : tabOf(contents.id)
    if (tab === undefined) {
      log.info('cancelled a sign-in request outside a tab', {
        url: urlForLogFrom(contents, details.url),
      })
      respond()
      return
    }
    const decision = evaluateAuthChallenge({
      requestUrl: details.url,
      isNavigation: details.isRequestForNavigation,
      isProxy: authInfo.isProxy,
      topLevelUrl: tab.topLevelUrl,
      pendingMainFrameUrl: tab.pendingMainFrameUrl,
    })
    if (decision.action === 'cancel') {
      log.info('cancelled a sign-in request without a prompt', {
        tabId: tab.id,
        url: urlForLogFrom(contents, details.url),
        reason: decision.reason,
      })
      respond()
      return
    }
    tab.challengeAuth({
      url: details.url,
      mainFrame: decision.mainFrame,
      content: authRequestOf(details.url, authInfo, !details.firstAuthAttempt),
      respond,
    })
  }
}

/**
 * What the prompt shows: who asks (the site's origin or the proxy), its cleaned realm,
 * whether the credentials just sent were refused, and whether the connection is unencrypted
 * (a site on plain http other than loopback; a proxy's connection is not known).
 */
export function authRequestOf(
  requestUrl: string,
  authInfo: AuthInfo,
  retry = false,
): AuthPromptContent {
  const realm = untrustedLine(authInfo.realm, MAX_AUTH_REALM_LENGTH)
  if (authInfo.isProxy) {
    const host = authInfo.host.includes(':') ? `[${authInfo.host}]` : authInfo.host
    return {
      kind: 'proxy',
      origin: `${host}:${String(authInfo.port)}`,
      realm,
      retry,
      insecure: false,
    }
  }
  const origin = new URL(requestUrl).origin
  // https, or http on a loopback host: what browsers treat as a secure context.
  return { kind: 'server', origin, realm, retry, insecure: !isPermissionOrigin(origin) }
}

/** Installs the handler on `app` (which also receives every webContents' `login`). */
export function installHttpAuth(app: Pick<App, 'on' | 'off'>, options: HttpAuthOptions) {
  const handler = createLoginHandler(options)
  app.on('login', handler)
  return () => {
    app.off('login', handler)
  }
}
