import { app, dialog } from 'electron'
import type { Logger } from '../logging'
import { forbiddenSandboxSwitches } from './sandbox-switches'

/**
 * Refuses to run a packaged build whose command line turns Chromium's sandbox off (D-036),
 * whoever added the switch: a launcher script, a desktop file, or a packaging tool's
 * fallback. Shows an error and exits; returns false when the app is exiting. Runs before
 * the app is ready, so no window or web content exists yet.
 */
export function enforceSandbox(log: Logger): boolean {
  const found = forbiddenSandboxSwitches(app.isPackaged, (name) => app.commandLine.hasSwitch(name))
  if (found.length === 0) return true
  const listed = found.map((name) => `--${name}`).join(', ')
  log.error('refusing to start with the sandbox disabled', { switches: found })
  dialog.showErrorBox(
    'Dainamo Browser cannot start',
    `It was started with ${listed}, which turns off Chromium's sandbox. Dainamo Browser never runs without its sandbox. Start it without that option.` +
      (process.platform === 'linux'
        ? '\n\nIf it fails to start without the option, your system blocks the sandbox (for example AppArmor on Ubuntu 23.10 and later). Install the .deb package, which sets this up.'
        : ''),
  )
  app.exit(1)
  return false
}
