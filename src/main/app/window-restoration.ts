import type { SystemPreferences } from 'electron'

/**
 * The macOS user default that turns off AppKit's own window restoration (D-068) for this
 * run: AppKit skips its saved window state at launch, and with it the modal "quit
 * unexpectedly while reopening windows" alert it shows after a crash. That alert runs
 * before the app is `ready`, so startup waits until someone answers it.
 */
export const WINDOW_RESTORATION_DEFAULTS = { ApplePersistenceIgnoreState: true } as const

/**
 * Leaves window restoration to Dainamo's own session restore (D-063). AppKit cannot
 * recreate Electron windows anyway: it only finds state to restore, and prompts about it
 * after a crash. A registered default (not a written one) applies to this process only and
 * never changes the user's preferences. Must run before the app finishes launching.
 */
export function disableSystemWindowRestoration(
  platform: NodeJS.Platform,
  preferences: Pick<SystemPreferences, 'registerDefaults'>,
): void {
  if (platform !== 'darwin') return
  preferences.registerDefaults({ ...WINDOW_RESTORATION_DEFAULTS })
}
