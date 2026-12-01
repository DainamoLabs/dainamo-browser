import type { Session } from 'electron'
import { urlForLog, type Logger } from '../logging'

/**
 * The browser UI's session gets no permissions at all (docs/security.md, "Permissions"). The
 * tabs' session uses the site permission policy in `src/main/permissions` (D-032).
 */
export function denyAllPermissions(target: Session, log: Logger): void {
  target.setPermissionRequestHandler((_contents, permission, callback, details) => {
    log.info('denied browser UI permission request', {
      permission,
      url: urlForLog(details.requestingUrl),
    })
    callback(false)
  })
  target.setPermissionCheckHandler(() => false)
  target.setDevicePermissionHandler(() => false)
}
