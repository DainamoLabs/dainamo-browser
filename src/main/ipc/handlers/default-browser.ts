import type { DefaultBrowser } from '../../app/default-browser'
import { IpcRejection, type IpcRouter } from '../router'

/** dainamo://settings' default-browser card (D-052). */
export function registerDefaultBrowserHandlers(
  router: IpcRouter,
  defaultBrowser: DefaultBrowser,
): void {
  router.handle('default-browser:get-status', () => defaultBrowser.status())
  router.handle('default-browser:make-default', () => {
    if (!defaultBrowser.status().canSetDefault) {
      throw new IpcRejection(
        'invalid-request',
        'a development run cannot become the default browser',
      )
    }
    return defaultBrowser.makeDefault()
  })
}
