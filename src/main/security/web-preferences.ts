import type { WebPreferences } from 'electron'
import { spellcheckEnabled } from './spellcheck'

/**
 * The only way webContents in Dainamo should be configured. Every BrowserWindow and
 * WebContentsView takes its webPreferences from here (docs/security.md, "Renderer
 * configuration"). Callers may choose the preload and session partition, nothing else.
 */
export function secureWebPreferences(
  options: Readonly<{ preload?: string; partition?: string }> = {},
): WebPreferences {
  return {
    ...(options.preload !== undefined && { preload: options.preload }),
    ...(options.partition !== undefined && { partition: options.partition }),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    // Lets users suppress dialog floods (alert/confirm loops) from a page.
    safeDialogs: true,
    // macOS only: the OS's own, local checker. Sessions are switched off elsewhere too
    // (`configureSpellcheck`, D-038).
    spellcheck: spellcheckEnabled(process.platform),
  }
}
