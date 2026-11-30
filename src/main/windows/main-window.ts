import { BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'
import type { Platform } from '@shared/platform'
import { parsePlatform } from '@shared/platform'
import { TITLE_BAR_HEIGHT } from '@shared/window-chrome'
import type { ContentsRegistry } from '../app/contents-registry'
import { buildPaths } from '../app/paths'
import { windowStateOf } from '../ipc/handlers/window'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import { BROWSER_UI_URL } from '../protocols/internal-routes'
import { secureWebPreferences } from '../security/web-preferences'

/** Mirrors --surface-0 and --text-muted in src/renderer/ui/styles/theme.css. */
const FRAME_COLOR = '#0b0b0d'
const FRAME_SYMBOL_COLOR = '#a3a3aa'

/**
 * Platform title-bar treatment (docs/architecture.md, "Window chrome"). Every platform uses
 * a hidden title bar with native window controls and the Window Controls Overlay CSS
 * variables, so the browser UI can lay the tab strip out around the controls.
 */
export function titleBarOptions(platform: Platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') {
    const buttonHeight = 14
    return {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 14, y: Math.round((TITLE_BAR_HEIGHT - buttonHeight) / 2) },
      titleBarOverlay: true,
    }
  }
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: FRAME_COLOR,
      symbolColor: FRAME_SYMBOL_COLOR,
      height: TITLE_BAR_HEIGHT,
    },
  }
}

export interface MainWindowDeps {
  readonly registry: ContentsRegistry
  readonly router: IpcRouter
  readonly log: Logger
  readonly devServerOrigin: string | undefined
}

/** Creates a browser window hosting the trusted browser UI. */
export function createMainWindow({
  registry,
  router,
  log,
  devServerOrigin,
}: MainWindowDeps): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: FRAME_COLOR,
    title: 'Dainamo Browser',
    ...titleBarOptions(parsePlatform(process.platform)),
    webPreferences: secureWebPreferences({ preload: buildPaths.preload.chrome }),
  })
  registry.register(win.webContents, 'browser-ui')

  const emitState = () => {
    router.emit(win.webContents, { kind: 'chrome' }, 'window:state-changed', windowStateOf(win))
  }
  win.on('maximize', emitState)
  win.on('unmaximize', emitState)
  win.on('enter-full-screen', emitState)
  win.on('leave-full-screen', emitState)
  win.on('focus', emitState)
  win.on('blur', emitState)

  win.once('ready-to-show', () => {
    win.show()
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    log.error('browser UI renderer process gone', details)
  })

  const url =
    devServerOrigin !== undefined ? `${devServerOrigin}/chrome/index.html` : BROWSER_UI_URL
  win.loadURL(url).catch((error: unknown) => {
    log.error('failed to load browser UI', { url, error })
  })

  return win
}
