import { BrowserWindow } from 'electron'
import { buildPaths, devRendererUrl } from '../app/paths'
import { secureWebPreferences } from '../security/web-preferences'

const WINDOW_BACKGROUND = '#0b0b0d'

/**
 * Creates a browser window hosting the trusted browser UI.
 * Platform title-bar handling, tabs and the dainamo:// protocol arrive in M1–M2.
 */
export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
    title: 'Dainamo Browser',
    webPreferences: secureWebPreferences({ preload: buildPaths.preload.chrome }),
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  const devUrl = devRendererUrl()
  const load =
    devUrl !== undefined
      ? win.loadURL(`${devUrl}/chrome/index.html`)
      : win.loadFile(buildPaths.renderer.chrome)

  load.catch((error: unknown) => {
    // A browser UI that fails to load leaves an unusable window; surface it loudly.
    console.error('[main-window] failed to load browser UI', error)
  })

  return win
}
