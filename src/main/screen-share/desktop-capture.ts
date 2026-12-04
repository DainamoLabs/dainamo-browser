import { SCREEN_SHARE_LIMITS } from '@shared/screen-share'
import type { Logger } from '../logging'
import { nativeWindowIdOf, type DesktopSource, type WindowExclusion } from './capture-sources'
import type { DesktopCapture } from './screen-sharing'

/** System Settings → Privacy & Security → Screen & System Audio Recording (macOS). */
export const MAC_SCREEN_RECORDING_SETTINGS =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'

/**
 * e2e only: `DAINAMO_E2E_SCREEN_SOURCES` replaces the OS's screens and windows (D-159), so
 * tests neither depend on what a runner can capture nor make macOS ask for Screen Recording:
 * `fake` lists a fake screen, a fake window and Dainamo's own windows; `needed` behaves as if
 * the OS permission were off (and the System Settings button does nothing). Unpackaged builds
 * only, like the other `DAINAMO_E2E_*` overrides.
 */
export function testScreenSources(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): 'fake' | 'needed' | undefined {
  if (isPackaged) return undefined
  const value = env.DAINAMO_E2E_SCREEN_SOURCES
  return value === 'fake' || value === 'needed' ? value : undefined
}

/** A BrowserWindow, the parts used. */
export interface OwnWindow {
  getMediaSourceId(): string
  getTitle(): string
  readonly isPrivate: boolean
}

export interface DesktopCaptureDeps {
  readonly platform: NodeJS.Platform
  /** `desktopCapturer.getSources`. */
  readonly getSources: (options: {
    types: ('screen' | 'window')[]
    thumbnailSize: { width: number; height: number }
    fetchWindowIcons: boolean
  }) => Promise<readonly DesktopSource[]>
  /** `systemPreferences.getMediaAccessStatus('screen')` (macOS). */
  readonly screenAccessStatus: () => string
  /** Dainamo's open windows. */
  readonly ownWindows: () => readonly OwnWindow[]
  readonly openExternal: (url: string) => Promise<void>
  readonly test?: 'fake' | 'needed'
  readonly log: Logger
}

/**
 * Screens and windows to share (D-157), from Electron's `desktopCapturer`. On macOS, listing
 * needs the Screen Recording permission: without it nothing is listed and the picker explains
 * where to allow it; while macOS has not asked yet, listing makes it ask. Private windows are
 * never offered.
 */
export function createDesktopCapture(deps: DesktopCaptureDeps): DesktopCapture {
  // Matching a private window to a desktop source relies on both carrying the same native
  // window id. That holds for Electron's formats on macOS, Windows and X11, but real
  // `getSources` ids were never checked per OS in tests (CI cannot capture), and Wayland's
  // portal ids need not match: an id that cannot be read offers no windows at all.
  const excludedWindows = (): WindowExclusion => {
    const ids = new Set<string>()
    let unmatched = false
    for (const win of deps.ownWindows()) {
      if (!win.isPrivate) continue
      const id = nativeWindowIdOf(win.getMediaSourceId())
      if (id === null) unmatched = true
      else ids.add(id)
    }
    if (unmatched) deps.log.info('a private window could not be matched: no window is offered')
    return { ids, unmatched }
  }

  if (deps.test === 'fake') {
    return {
      access: () => 'granted',
      list: () =>
        Promise.resolve([
          // Ids no OS uses: shared by mistake in a dev run, they capture nothing real.
          { id: 'screen:dainamo-fake:0', name: 'Entire Screen', thumbnail: null },
          // A window title is untrusted: a bidi override must not survive.
          { id: 'window:dainamo-fake:0', name: 'Notes \u202Etxt.exe', thumbnail: null },
          ...deps.ownWindows().map((win) => ({
            id: win.getMediaSourceId(),
            name: win.getTitle(),
            thumbnail: null,
          })),
        ]),
      excludedWindows,
    }
  }
  if (deps.test === 'needed') {
    return {
      access: () => 'needed',
      list: () => Promise.resolve([]),
      excludedWindows,
      openSystemSettings: () => {
        deps.log.info('would open the screen recording settings (e2e)')
      },
    }
  }

  const isMac = deps.platform === 'darwin'
  return {
    access: () => {
      if (!isMac) return 'granted'
      const status = deps.screenAccessStatus()
      if (status === 'granted') return 'granted'
      return status === 'not-determined' ? 'ask' : 'needed'
    },
    list: () =>
      deps.getSources({
        types: ['screen', 'window'],
        thumbnailSize: {
          width: SCREEN_SHARE_LIMITS.thumbnailWidth,
          height: SCREEN_SHARE_LIMITS.thumbnailHeight,
        },
        fetchWindowIcons: false,
      }),
    excludedWindows,
    ...(isMac && {
      openSystemSettings: () => {
        deps.openExternal(MAC_SCREEN_RECORDING_SETTINGS).catch((error: unknown) => {
          deps.log.error('could not open the screen recording settings', { error })
        })
      },
    }),
  }
}
