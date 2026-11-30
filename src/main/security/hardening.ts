import {
  app,
  type Event as ElectronEvent,
  type WebContents,
  type WebContentsWillFrameNavigateEventParams,
} from 'electron'
import { evaluateNavigation, evaluateRedirect } from '@shared/security/navigation-policy'
import type { ContentsRole } from '../app/contents-registry'
import { urlForLog, type Logger } from '../logging'

export interface HardeningOptions {
  readonly roleOf: (webContentsId: number) => ContentsRole | undefined
  readonly log: Logger
}

/**
 * App-wide protections (docs/security.md, "Renderer configuration" and "Navigation"):
 * - no <webview> tags;
 * - window.open / target=_blank denied (M2 turns allowed ones into tabs);
 * - the browser UI can never navigate away from itself;
 * - other contents follow the shared navigation and redirect policy, failing closed;
 * - TLS client certificates are never sent automatically.
 */
export function installSecurityHardening({ roleOf, log }: HardeningOptions): void {
  // Electron's default picks the first certificate in the store, silently handing the
  // user's identity to any site that requests mutual TLS. Until there is a picker, send none.
  app.on('select-client-certificate', (event, _contents, url, _list, callback) => {
    event.preventDefault()
    log.info('declined TLS client certificate request', { url: urlForLog(url) })
    callback()
  })

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
      log.warn('blocked <webview> attachment', { contentsId: contents.id })
    })

    contents.setWindowOpenHandler(({ url }) => {
      log.info('blocked window.open', { contentsId: contents.id, url: urlForLog(url) })
      return { action: 'deny' }
    })

    contents.on('will-frame-navigate', (details) => {
      try {
        guardNavigation(contents, details, roleOf, log)
      } catch (error) {
        details.preventDefault()
        log.error('navigation guard failed; navigation blocked', error)
      }
    })

    contents.on('will-redirect', (details) => {
      const decision = evaluateRedirect(details.url)
      if (decision.action === 'allow') return
      details.preventDefault()
      log.warn('blocked redirect', { url: urlForLog(details.url), contentsId: contents.id })
    })
  })
}

function guardNavigation(
  contents: WebContents,
  details: ElectronEvent<WebContentsWillFrameNavigateEventParams>,
  roleOf: HardeningOptions['roleOf'],
  log: Logger,
): void {
  const role = roleOf(contents.id)
  if (role === 'browser-ui') {
    details.preventDefault()
    log.warn('blocked browser UI navigation', { url: urlForLog(details.url) })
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
    // Confirmation UI for external protocols arrives in M3; until then they are refused.
    log.info('external protocol navigation refused', { scheme: decision.url.split(':')[0] })
  } else {
    log.warn('blocked navigation', { url: urlForLog(details.url), reason: decision.reason, role })
  }
}
