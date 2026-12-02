import type { DownloadItem, Event as ElectronEvent, Session, WebContents } from 'electron'
import { PRIVATE_INTERNAL_HOSTS } from '@shared/internal-url'
import type { Platform } from '@shared/platform'
import type { SessionBlocker } from '../adblock/request-blocker'
import type { DownloadManager } from '../downloads/download-manager'
import type { Logger } from '../logging'
import {
  installWebPermissions,
  type PermissionHandlerDeps,
} from '../permissions/permission-handlers'
import { createLocalNetworkGate } from '../permissions/local-network-gate'
import type { AddressSpaceOf } from '../permissions/local-network-policy'
import { createTargetResolver } from '../permissions/local-network-resolver'
import { serveInternalProtocol, type ServeOptions } from '../protocols/internal-protocol'
import { installRequestGate } from '../security/request-gate'
import { configureSpellcheck } from '../security/spellcheck'
import { warmCookieStore } from './cookie-store-warm-up'

/** Which tabs a session serves: the regular profile's, or private windows' (D-049). */
export type BrowsingSessionKind = 'regular' | 'private'

export interface BrowsingSessionDeps {
  readonly kind: BrowsingSessionKind
  /** Site permission prompts and the decisions they remember (on disk, or in memory). */
  readonly permissions: PermissionHandlerDeps
  /** The Chrome-compatible user agent (`browserUserAgent()`). */
  readonly userAgent: string
  readonly platform: Platform | NodeJS.Platform
  /** dainamo:// pages for tabs (the `pages` zone). */
  readonly protocol: Omit<ServeOptions, 'hosts'>
  /**
   * How the local network gate classifies hosts (D-060); by name and address literal unless
   * the e2e tests reclassify a fixture origin as public (`testPublicOrigins`).
   */
  readonly addressSpaceOf?: AddressSpaceOf
  /**
   * e2e only: host names whose pre-connection lookup reports a public address (a rebinding
   * DNS's first answer), so the connected-address check can be tested (`testRebindingHosts`).
   */
  readonly rebindingHostsForTests?: ReadonlySet<string>
  /**
   * Subscribes to signs that the network or its proxy settings may have changed (the machine
   * waking up); remembered proxy routes are dropped then (D-078). Returns an unsubscribe.
   */
  readonly onNetworkChange?: (listener: () => void) => () => void
  /** Downloads started in the session's tabs. */
  readonly downloads: Pick<DownloadManager, 'handle'>
  /** Ad and tracker blocking for the session's requests (D-095); off if absent. */
  readonly adblock?: Pick<SessionBlocker, 'check' | 'responseStarted'>
  /** The request gate's log (scope `security`). */
  readonly log: Logger
  /** The session's own events, such as the cookie database warm-up (`browsing-session`). */
  readonly sessionLog: Logger
}

/**
 * Everything a tabs' session needs, applied the same way to the regular browsing session and
 * to every private one (D-049), so a private window never misses a protection:
 * - site permission request, check and device handlers (D-032);
 * - the Chrome-compatible user agent;
 * - spell checking policy (D-038; also applied on `session-created`);
 * - internal pages (`pages` zone; a private session serves only newtab and downloads, D-050)
 *   and the request gate: web pages load no internal resources, the filter lists' ads and
 *   trackers are blocked (D-095; exceptions kept like the others), and public sites reach
 *   the local network only with the user's permission (D-060);
 * - downloads through the download manager (save path, budget D-028, quarantine);
 * - on Windows, the regular session's cookie database starts opening at once, not on the
 *   first page load, which would wait for it (D-101; macOS and Linux stay lazy, since there
 *   opening it may ask the Keychain or keyring; a private session keeps cookies in memory).
 *
 * App-wide protections cover every session without per-session setup: certificate errors
 * and client certificates (`hardening.ts`), HTTP authentication (`http-auth.ts`), the
 * navigation and window-open guards (`web-contents-created`), and the PDF viewer, which
 * Electron provides in every session. Returns a function that removes what it installed.
 */
export function setupBrowsingSession(target: Session, deps: BrowsingSessionDeps): () => void {
  const disposers: (() => void)[] = []
  disposers.push(installWebPermissions(target, deps.permissions))
  target.setUserAgent(deps.userAgent)
  configureSpellcheck(target, deps.platform)
  disposers.push(
    serveInternalProtocol(target, 'pages', {
      ...deps.protocol,
      ...(deps.kind === 'private' && { hosts: PRIVATE_INTERNAL_HOSTS }),
    }),
  )
  // Host names are resolved through this session's own resolver and proxy settings, so a
  // private window's lookups stay in its own network context (D-078).
  const resolver = createTargetResolver({
    session: target,
    log: deps.permissions.log,
    ...(deps.rebindingHostsForTests !== undefined && {
      rebindingHostsForTests: deps.rebindingHostsForTests,
    }),
  })
  if (deps.onNetworkChange !== undefined) {
    disposers.push(
      deps.onNetworkChange(() => {
        resolver.clear()
      }),
    )
  }
  disposers.push(
    installRequestGate(target, {
      localNetwork: createLocalNetworkGate({
        decisions: deps.permissions.decisions,
        tabOf: deps.permissions.tabOf,
        ...(deps.addressSpaceOf !== undefined && { spaceOf: deps.addressSpaceOf }),
        resolver,
        log: deps.permissions.log,
      }),
      ...(deps.adblock !== undefined && { adblock: deps.adblock }),
      log: deps.log,
    }),
  )
  const onWillDownload = (
    event: ElectronEvent,
    item: DownloadItem,
    contents: WebContents | undefined,
  ) => {
    // Refused downloads are cancelled before Chromium writes anything.
    if (!deps.downloads.handle(item, contents?.id)) event.preventDefault()
  }
  target.on('will-download', onWillDownload)
  disposers.push(() => {
    target.off('will-download', onWillDownload)
  })
  if (deps.kind === 'regular' && deps.platform === 'win32') {
    void warmCookieStore(target, deps.sessionLog)
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch (error) {
        deps.log.error('could not remove a session handler', { kind: deps.kind, error })
      }
    }
  }
}
