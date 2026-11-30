import type { Session } from 'electron'
import { urlForLog, type Logger } from '../logging'

/**
 * Deny-by-default permission policy (docs/security.md, "Permissions"). M9 adds user prompts
 * for media, geolocation and notifications; until then they are denied.
 */
const GRANTED_TO_WEB_CONTENT: ReadonlySet<string> = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
])

export type PermissionZone = 'browser-ui' | 'web'

export function applyPermissionPolicy(target: Session, zone: PermissionZone, log: Logger): void {
  const isGranted = (permission: string) => zone === 'web' && GRANTED_TO_WEB_CONTENT.has(permission)

  target.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const granted = isGranted(permission)
    if (!granted)
      log.info('denied permission request', {
        zone,
        permission,
        url: urlForLog(details.requestingUrl),
      })
    callback(granted)
  })
  target.setPermissionCheckHandler((_contents, permission) => isGranted(permission))
  target.setDevicePermissionHandler(() => false)
}
