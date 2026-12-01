import type { App } from 'electron'
import type { DefaultBrowserStatus } from '@shared/ipc/contract'
import type { Platform } from '@shared/platform'
import type { Logger } from '../logging'

/** The link schemes a default browser handles. */
export const WEB_SCHEMES = ['http', 'https'] as const

/**
 * Windows' "Default apps" settings page. A fixed constant: the only non-web URL main ever
 * hands to the system (D-052).
 */
export const WINDOWS_DEFAULT_APPS_URL = 'ms-settings:defaultapps'

export type ProtocolClientApp = Pick<
  App,
  'isDefaultProtocolClient' | 'setAsDefaultProtocolClient' | 'isPackaged'
>

export interface DefaultBrowserDeps {
  readonly app: ProtocolClientApp
  readonly platform: Platform
  /** Opens Windows' default-apps settings (`shell.openExternal(WINDOWS_DEFAULT_APPS_URL)`). */
  readonly openSystemSettings: () => Promise<void>
  readonly log: Logger
}

export interface DefaultBrowser {
  status(): DefaultBrowserStatus
  /**
   * macOS and Linux: registers the app for http and https links (macOS then asks the user to
   * confirm, so the status may only change after that). Windows: opens its default-apps
   * settings, where only the user can choose. Throws in development runs: registering would
   * make the development Electron binary the system's browser.
   */
  makeDefault(): Promise<DefaultBrowserStatus>
}

/**
 * Default-browser status and registration (D-052), for dainamo://settings.
 *
 * - **macOS:** Launch Services answers quickly; the status is read every time.
 * - **Windows:** `isDefaultProtocolClient` and `setAsDefaultProtocolClient` use the user's
 *   `Software\Classes` keys, which Windows 10 and 11 ignore in favour of the user's choice
 *   in Settings: the status is unknown and the button opens Settings. Untested.
 * - **Linux:** Electron runs `xdg-settings`/`xdg-mime` synchronously on the main thread, so
 *   the status is read once and again only after "Make default". A change made in the
 *   desktop's settings shows after a restart. Untested.
 */
export function createDefaultBrowser(deps: DefaultBrowserDeps): DefaultBrowser {
  const { app, platform, log } = deps
  const isWindows = platform === 'win32'
  const read = (): DefaultBrowserStatus => ({
    isDefault: isWindows
      ? null
      : WEB_SCHEMES.every((scheme) => app.isDefaultProtocolClient(scheme)),
    canSetDefault: app.isPackaged,
    action: isWindows ? 'system-settings' : 'register',
  })
  let cached: DefaultBrowserStatus | null = null
  const status = (): DefaultBrowserStatus => {
    if (platform !== 'linux') return read()
    cached ??= read()
    return cached
  }
  return {
    status,
    async makeDefault() {
      if (!app.isPackaged) throw new Error('a development run cannot become the default browser')
      if (isWindows) {
        await deps.openSystemSettings()
        log.info('opened the system default-apps settings')
        return status()
      }
      for (const scheme of WEB_SCHEMES) {
        if (!app.setAsDefaultProtocolClient(scheme)) {
          log.warn('the system did not register the browser for a link scheme', { scheme })
        }
      }
      cached = null
      const after = status()
      log.info('asked to become the default browser', { isDefault: after.isDefault })
      return after
    },
  }
}
