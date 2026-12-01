import {
  app,
  type Event as ElectronEvent,
  type WebContents,
  type WebContentsWillFrameNavigateEventParams,
} from 'electron'
import { evaluateNavigation, evaluateRedirect } from '@shared/security/navigation-policy'
import type { ContentsRole } from '../app/contents-registry'
import { urlForLogFrom, type Logger } from '../logging'

/**
 * Every webContents' WebRTC IP handling (D-062): only the default route's interface, and no
 * host candidates for private addresses. Electron's default lists every local address
 * (observed: LAN, VPN and unique-local IPv6) to any page. Calls still connect through STUN
 * and TURN servers; peers on the same network without one do not.
 */
export const WEBRTC_IP_HANDLING_POLICY = 'default_public_interface_only'

export interface HardeningOptions {
  readonly roleOf: (webContentsId: number) => ContentsRole | undefined
  readonly log: Logger
  /** A tab's page tried to open an external app; the tab asks the user. */
  readonly onExternalNavigation: (contents: WebContents, url: string, initiatorUrl: string) => void
}

/**
 * App-wide protections (docs/security.md, "Renderer configuration" and "Navigation"):
 * - no <webview> tags;
 * - window.open / target=_blank denied (M2 turns allowed ones into tabs);
 * - the browser UI (and its suggestion overlay) can never navigate away from itself;
 * - other contents follow the shared navigation and redirect policy, failing closed;
 * - TLS client certificates are never sent automatically;
 * - WebRTC does not reveal local addresses (D-062).
 */
export function installSecurityHardening(options: HardeningOptions): void {
  const { log } = options
  // Certificate errors are never bypassed (docs/security.md, "TLS"). This is Electron's
  // default; handling it explicitly documents and logs it. The tab shows the error panel.
  app.on('certificate-error', (event, contents, url, error, _certificate, callback) => {
    event.preventDefault()
    log.warn('rejected invalid certificate', { url: urlForLogFrom(contents, url), error })
    callback(false)
  })

  // Electron's default picks the first certificate in the store, silently handing the
  // user's identity to any site that requests mutual TLS. Until there is a picker, send none.
  app.on('select-client-certificate', (event, contents, url, _list, callback) => {
    event.preventDefault()
    log.info('declined TLS client certificate request', { url: urlForLogFrom(contents, url) })
    callback()
  })

  app.on('web-contents-created', (_event, contents) => {
    // WebRTC uses only the default route and gathers no local host candidates, so pages
    // cannot list the machine's local addresses (D-062).
    contents.setWebRTCIPHandlingPolicy(WEBRTC_IP_HANDLING_POLICY)

    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      log.warn('blocked <webview> attachment', { contentsId: contents.id })
    })

    contents.setWindowOpenHandler(({ url }) => {
      log.info('blocked window.open', {
        contentsId: contents.id,
        url: urlForLogFrom(contents, url),
      })
      return { action: 'deny' }
    })

    contents.on('will-frame-navigate', (details) => {
      try {
        guardNavigation(contents, details, options)
      } catch (error) {
        details.preventDefault()
        log.error('navigation guard failed; navigation blocked', error)
      }
    })

    contents.on('will-redirect', (details) => {
      const decision = evaluateRedirect(details.url)
      if (decision.action === 'allow') return
      details.preventDefault()
      log.warn('blocked redirect', {
        url: urlForLogFrom(contents, details.url),
        contentsId: contents.id,
      })
    })
  })
}

function guardNavigation(
  contents: WebContents,
  details: ElectronEvent<WebContentsWillFrameNavigateEventParams>,
  { roleOf, log, onExternalNavigation }: HardeningOptions,
): void {
  const role = roleOf(contents.id)
  // The import sandbox (D-087) never navigates either: it parses and is closed. Its page
  // runs code that may be steered by a hostile file, and its self-check tries this on
  // purpose, so the refusal is logged at info level.
  if (role === 'import-sandbox') {
    details.preventDefault()
    log.info('blocked an import sandbox navigation', { scheme: details.url.split(':')[0] })
    return
  }
  if (role === 'browser-ui' || role === 'suggestions') {
    details.preventDefault()
    log.warn('blocked browser UI navigation', { url: urlForLogFrom(contents, details.url), role })
    return
  }
  if (role === undefined && contents.getURL().startsWith('devtools://')) return

  const decision = evaluateNavigation({
    // A navigation without an initiating frame is treated as untrusted: legitimate
    // internal-to-internal links always have one.
    sourceUrl: details.initiator?.url ?? '',
    targetUrl: details.url,
    isMainFrame: details.isMainFrame,
  })
  if (decision.action === 'allow') return

  details.preventDefault()
  if (decision.action === 'external') {
    if (role === 'tab') onExternalNavigation(contents, decision.url, details.initiator?.url ?? '')
    else log.info('external protocol navigation refused', { scheme: decision.url.split(':')[0] })
  } else {
    log.warn('blocked navigation', {
      url: urlForLogFrom(contents, details.url),
      reason: decision.reason,
      role,
    })
  }
}
