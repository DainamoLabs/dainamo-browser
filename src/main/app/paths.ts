import { app } from 'electron'
import { join } from 'node:path'
import { originOf } from '@shared/url-origin'
import { developmentUserDataDir } from './profile-location'

/** Build output layout produced by electron-vite (see electron.vite.config.ts). */
const outDir = join(import.meta.dirname, '..')

export const buildPaths = {
  preload: {
    chrome: join(outDir, 'preload', 'chrome.cjs'),
    internal: join(outDir, 'preload', 'internal.cjs'),
    suggestions: join(outDir, 'preload', 'suggestions.cjs'),
    importSandbox: join(outDir, 'preload', 'import-sandbox.cjs'),
  },
  rendererDir: join(outDir, 'renderer'),
  /** The filter engine built from the bundled lists at build time (D-095). */
  adblockEngine: join(outDir, 'main', 'adblock', 'engine.bin'),
} as const

/**
 * Origin of the Vite dev server while `npm run dev` runs. Never honoured in packaged builds,
 * so an environment variable cannot redirect a released app's UI.
 */
export function devServerOrigin(): string | undefined {
  if (app.isPackaged) return undefined
  const url = process.env.ELECTRON_RENDERER_URL
  if (url === undefined || url === '') return undefined
  return originOf(url) ?? undefined
}

/**
 * Moves unpackaged runs to their own profile directory (D-034). Must run before the app is
 * ready and before the single-instance lock, which lives in the profile directory.
 */
export function separateDevelopmentProfile(): void {
  const directory = developmentUserDataDir({
    isPackaged: app.isPackaged,
    hasUserDataDirSwitch: app.commandLine.hasSwitch('user-data-dir'),
    appDataDir: app.getPath('appData'),
    appName: app.getName(),
  })
  if (directory !== undefined) app.setPath('userData', directory)
}
