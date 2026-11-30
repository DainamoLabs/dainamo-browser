import { app } from 'electron'
import { join } from 'node:path'
import { originOf } from '@shared/url-origin'

/** Build output layout produced by electron-vite (see electron.vite.config.ts). */
const outDir = join(import.meta.dirname, '..')

export const buildPaths = {
  preload: {
    chrome: join(outDir, 'preload', 'chrome.cjs'),
    internal: join(outDir, 'preload', 'internal.cjs'),
  },
  rendererDir: join(outDir, 'renderer'),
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
