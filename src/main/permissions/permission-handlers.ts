import type { DisplayMediaRequestHandlerHandlerRequest, Session, Streams } from 'electron'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import { urlForLog, type Logger } from '../logging'
import type { SitePermissionService } from '../services/site-permissions'
import type { PermissionAnswer } from '../tabs/tab'
import { evaluatePermissionCheck, evaluatePermissionRequest } from './permission-policy'

/** A tab that can show a permission prompt (structurally `Tab`). */
export interface PromptingTab {
  requestPermission(
    origin: string,
    permissions: readonly SitePermission[],
  ): Promise<PermissionAnswer>
  /** The page was granted the camera, microphone or screen capture (D-066). */
  noteCaptureGranted(): void
  /**
   * Whether the page may go fullscreen: its window shows the tab and no "Leave site?"
   * dialog about it is up (D-081).
   */
  readonly mayGoFullscreen: boolean
}

/** Requests that let a page capture media: its tab may be in a call (D-066). */
const CAPTURE_PERMISSIONS: ReadonlySet<string> = new Set(['media', 'display-capture'])

/** The parts of a webContents the handlers read (structurally Electron's `WebContents`). */
export interface RequestingContents {
  readonly id: number
  getURL(): string
}

/**
 * Screen sharing (D18): the `display-capture` permission request opens the picker, and the
 * display-media request that follows the grant is answered with the user's choice.
 */
export interface DisplayCapture {
  request(
    contentsId: number,
    details: RequestDetails,
    topUrl: string,
    callback: (granted: boolean) => void,
  ): void
  handleDisplayMedia(
    request: DisplayMediaRequestHandlerHandlerRequest,
    callback: (streams: Streams | null) => void,
  ): void
}

export interface PermissionHandlerDeps {
  readonly decisions: Pick<SitePermissionService, 'decision' | 'remember'>
  /** The tab whose webContents is `contentsId`; undefined for anything that is not a tab. */
  readonly tabOf: (contentsId: number) => PromptingTab | undefined
  /** Screen sharing; without it every screen capture request is refused. */
  readonly displayCapture?: DisplayCapture
  readonly log: Logger
}

export interface RequestDetails {
  readonly requestingUrl?: string
  /** The requesting frame's origin (Electron's media and display-capture requests). */
  readonly securityOrigin?: string
  readonly mediaTypes?: readonly string[]
}

export interface CheckDetails {
  readonly embeddingOrigin?: string
  readonly mediaType?: string
}

/**
 * The browsing session's permission request and check handlers (D-032). Requests the
 * policy cannot settle become a prompt in the requesting tab; the user's answer is
 * remembered for the top-level origin, which checks then report.
 */
export function createPermissionHandlers({
  decisions,
  tabOf,
  displayCapture,
  log,
}: PermissionHandlerDeps) {
  const decisionOf = (origin: string, permission: SitePermission) =>
    decisions.decision(origin, permission)

  const remember = (
    origin: string,
    permissions: readonly SitePermission[],
    decision: PermissionDecision,
  ) => {
    decisions.remember(origin, permissions, decision).catch((error: unknown) => {
      log.error('a permission decision was not stored', { permissions, decision, error })
    })
  }

  return {
    request(
      contents: RequestingContents | null,
      permission: string,
      callback: (granted: boolean) => void,
      details: RequestDetails,
    ): void {
      const topUrl = contents?.getURL() ?? ''
      // Screen capture is never a remembered permission: each request goes to the picker
      // (D-157), which is also the only way to answer it.
      if (permission === 'display-capture') {
        if (contents === null || displayCapture === undefined) {
          log.info('denied a screen capture request', { reason: 'no screen sharing' })
          callback(false)
          return
        }
        displayCapture.request(contents.id, details, topUrl, callback)
        return
      }
      // A background tab, or one the user is being asked "Leave site?" about, never goes
      // fullscreen, whatever user activation it has (closing or discarding it runs its
      // beforeunload, which gives it activation, D-081).
      if (
        permission === 'fullscreen' &&
        contents !== null &&
        tabOf(contents.id)?.mayGoFullscreen === false
      ) {
        log.info('denied fullscreen to a tab that is not shown or is being asked to leave')
        callback(false)
        return
      }
      const grant = () => {
        if (contents !== null && CAPTURE_PERMISSIONS.has(permission)) {
          tabOf(contents.id)?.noteCaptureGranted()
        }
        callback(true)
      }
      const verdict = evaluatePermissionRequest(
        {
          permission,
          topUrl,
          requestingUrl: details.requestingUrl ?? '',
          ...(details.mediaTypes !== undefined && { mediaTypes: details.mediaTypes }),
        },
        decisionOf,
      )
      if (verdict.kind === 'grant') {
        grant()
        return
      }
      if (verdict.kind === 'deny') {
        log.info('denied permission request', {
          permission,
          reason: verdict.reason,
          url: urlForLog(details.requestingUrl ?? topUrl),
        })
        callback(false)
        return
      }
      const tab = contents === null ? undefined : tabOf(contents.id)
      if (tab === undefined) {
        log.info('denied permission request from outside a tab', { permission })
        callback(false)
        return
      }
      tab.requestPermission(verdict.origin, verdict.permissions).then(
        (answer) => {
          if (answer === 'dismissed' || answer === 'busy') {
            callback(false)
            return
          }
          // The answer covers everything the request needed; remembered allows stay allows.
          remember(verdict.origin, verdict.permissions, answer)
          if (answer === 'allow') grant()
          else callback(false)
        },
        (error: unknown) => {
          log.error('permission prompt failed', { permission, error })
          callback(false)
        },
      )
    },

    check(
      contents: RequestingContents | null,
      permission: string,
      requestingOrigin: string,
      details: CheckDetails,
    ): boolean {
      // A check without a webContents comes from a worker. Electron 45 gives service
      // workers their own origin as `embeddingOrigin` (observed); should a worker check
      // arrive without one, it is first-party for its own origin, for notifications only,
      // and the policy still requires a stored allow.
      const workerTopOrigin = () =>
        contents === null && permission === 'notifications' ? requestingOrigin : undefined
      const topOrigin = details.embeddingOrigin ?? contents?.getURL() ?? workerTopOrigin()
      return evaluatePermissionCheck(
        {
          permission,
          requestingOrigin,
          topOrigin,
          ...(details.mediaType !== undefined && { mediaType: details.mediaType }),
        },
        decisionOf,
      )
    },
  }
}

/**
 * Installs the handlers on the tabs' session. Device (HID/USB/serial) access stays denied.
 * Display media (`getDisplayMedia`) is answered by screen sharing's picker, never by the
 * macOS system picker, which Electron would show without asking main (D-155).
 */
export function installWebPermissions(target: Session, deps: PermissionHandlerDeps): () => void {
  const handlers = createPermissionHandlers(deps)
  const displayCapture = deps.displayCapture
  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    handlers.request(contents, permission, callback, details)
  })
  target.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    handlers.check(contents, permission, requestingOrigin, details),
  )
  target.setDevicePermissionHandler(() => false)
  target.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (displayCapture === undefined) {
        callback(null)
        return
      }
      displayCapture.handleDisplayMedia(request, callback)
    },
    { useSystemPicker: false },
  )
  return () => {
    target.setDisplayMediaRequestHandler(null)
    // Back to deny-all while the app shuts down (tabs may still be closing).
    target.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false)
    })
    target.setPermissionCheckHandler(() => false)
  }
}
