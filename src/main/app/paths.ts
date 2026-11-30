import { join } from 'node:path'

/** Build output layout produced by electron-vite (see electron.vite.config.ts). */
const outDir = join(import.meta.dirname, '..')

export const buildPaths = {
  preload: {
    chrome: join(outDir, 'preload', 'chrome.cjs'),
    internal: join(outDir, 'preload', 'internal.cjs'),
  },
  renderer: {
    chrome: join(outDir, 'renderer', 'chrome', 'index.html'),
  },
} as const

/** Set by electron-vite while `npm run dev` is running. */
export function devRendererUrl(): string | undefined {
  const url = process.env.ELECTRON_RENDERER_URL
  return url !== undefined && url !== '' ? url : undefined
}
