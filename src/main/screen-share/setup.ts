import {
  BrowserWindow,
  desktopCapturer,
  shell,
  systemPreferences,
  webContents,
  type WebFrameMain,
} from 'electron'
import type { ScreenShareState } from '@shared/ipc/contract'
import { registerScreenShareHandlers } from '../ipc/handlers/screen-share'
import type { EventTarget, IpcRouter } from '../ipc/router'
import { privateLogger, type Logger } from '../logging'
import type { TabManager } from '../tabs/tab-manager'
import { tabForContents, tabManagerForContents } from '../tabs/tab-manager'
import type { TabSource } from './capture-sources'
import { createDesktopCapture, testScreenSources } from './desktop-capture'
import { createScreenSharing, type ScreenSharing } from './screen-sharing'

/** The isolated world that reads a page's user activation (D-156). */
export const SCREEN_SHARE_WORLD_ID = 1118

/** How long reading the page's user activation may take before the request is refused. */
const ACTIVATION_TIMEOUT_MS = 1_000

const WEB_PAGE = /^https?:\/\//i

export interface ScreenShareSetupDeps {
  readonly router: IpcRouter
  /** Each browser window's tabs, by its browser UI's webContents id. */
  readonly windows: ReadonlyMap<number, TabManager>
  /** The browser UI webContents id of the window holding tab `contentsId`. */
  readonly windowUiOf: (contentsId: number) => number | undefined
  readonly isFocused: (uiId: number) => boolean
  readonly uiContents: (uiId: number) => EventTarget | undefined
  readonly env: Readonly<Record<string, string | undefined>>
  readonly isPackaged: boolean
  readonly log: Logger
}

export interface ScreenShareFeature {
  readonly sharing: ScreenSharing<WebFrameMain>
  dispose(): void
}

/** Whether a tab's page has transient user activation, read from an isolated world. */
async function hasUserActivation(contentsId: number, log: Logger): Promise<boolean> {
  const contents = webContents.fromId(contentsId)
  if (contents === undefined || contents.isDestroyed()) return false
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      log.info('the page did not report its user activation in time')
      resolve(false)
    }, ACTIVATION_TIMEOUT_MS)
  })
  try {
    const read = contents
      .executeJavaScriptInIsolatedWorld(SCREEN_SHARE_WORLD_ID, [
        { code: 'navigator.userActivation.isActive === true' },
      ])
      .then((value: unknown) => value === true)
    return await Promise.race([read, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Screen sharing (D18): the service, the OS's screens and windows (or the e2e tests' fake
 * ones, D-159), the browser UI's IPC, and events to each window's own browser UI. The
 * sessions' permission and display-media handlers call into `sharing` (installed with the
 * other permission handlers, `installWebPermissions`).
 */
export function setupScreenSharing(deps: ScreenShareSetupDeps): ScreenShareFeature {
  const { router, log } = deps
  const test = testScreenSources(deps.env, deps.isPackaged)
  // The packaged smoke test reads this line: a packaged app never uses the fake sources.
  log.info('screen sharing ready', { testSources: test !== undefined })

  const desktop = createDesktopCapture({
    platform: process.platform,
    getSources: (options) => desktopCapturer.getSources(options),
    screenAccessStatus: () =>
      process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
    ownWindows: () =>
      BrowserWindow.getAllWindows().flatMap((win) => {
        if (win.isDestroyed()) return []
        const manager = deps.windows.get(win.webContents.id)
        return [
          {
            getMediaSourceId: () => win.getMediaSourceId(),
            getTitle: () => win.getTitle(),
            // Anything that is not a regular browser window counts as private: never offered.
            isPrivate: manager?.isPrivate !== false,
          },
        ]
      }),
    openExternal: (url) => shell.openExternal(url),
    ...(test !== undefined && { test }),
    log,
  })

  const liveContents = (contentsId: number) => {
    const contents = webContents.fromId(contentsId)
    return contents === undefined || contents.isDestroyed() ? undefined : contents
  }

  /** The tabs a page may share: the other http(s) pages of its own session, its window's first. */
  /**
   * Whether Chromium can capture a tab (D-157). A view never attached to a window gives no
   * frames ("Timeout starting video source"). On macOS a view shown once keeps rendering
   * after it is detached (a background tab); on Windows and Linux (Aura) a detached view
   * stops, so only a tab its window shows now is offered there.
   */
  const canCapture = (
    tab: { readonly wasShown: boolean; readonly isShownNow: boolean } | undefined,
  ) => tab !== undefined && (process.platform === 'darwin' ? tab.wasShown : tab.isShownNow)

  const shareableTabs = (contentsId: number): TabSource[] => {
    const requesting = liveContents(contentsId)
    const ownUi = deps.windowUiOf(contentsId)
    if (requesting === undefined) return []
    const windows = [...deps.windows].sort(([a], [b]) => Number(b === ownUi) - Number(a === ownUi))
    return windows.flatMap(([, manager]) =>
      manager.tabIds.flatMap((tabId) => {
        const candidateId = manager.contentsIdOf(tabId)
        if (candidateId === undefined || candidateId === contentsId) return []
        const page = manager.pageOf(tabId)
        const candidate = liveContents(candidateId)
        if (page === undefined || page.failed || !WEB_PAGE.test(page.url)) return []
        if (candidate === undefined || candidate.isCrashed()) return []
        if (!canCapture(tabForContents(candidateId))) return []
        // Only the same session: a regular site never sees a private tab, nor the reverse.
        if (candidate.session !== requesting.session) return []
        const tab = tabForContents(candidateId)
        if (tab === undefined) return []
        return [
          { contentsId: candidateId, document: tab.document, title: page.title, url: page.url },
        ]
      }),
    )
  }

  /**
   * Ends the renderer of a page that made a legacy desktop capture request (D-156). Every tab
   * that shares that renderer process (same site) ends with it. On Linux Electron's
   * `forcefullyCrashRenderer` only asks the renderer to crash itself (an IPC), which a
   * compromised renderer could ignore, so its process is also killed there.
   */
  const stopRenderer = (contentsId: number) => {
    const contents = liveContents(contentsId)
    if (contents === undefined) return
    const pid = contents.getOSProcessId()
    contents.forcefullyCrashRenderer()
    if (process.platform !== 'linux' || pid <= 0) return
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      // ESRCH: it is already gone.
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        log.warn('could not kill a stopped renderer', { error })
      }
    }
  }

  const emit = (uiId: number, state: ScreenShareState) => {
    const target = deps.uiContents(uiId)
    if (target === undefined || target.isDestroyed()) return
    try {
      router.emit(target, { kind: 'chrome' }, 'screen-share:state-changed', state)
    } catch (error) {
      log.warn('could not send the screen sharing state', { error })
    }
  }

  const sharing = createScreenSharing<WebFrameMain>({
    tabOf: tabForContents,
    placeOf: (contentsId) => {
      const manager = tabManagerForContents(contentsId)
      const uiId = deps.windowUiOf(contentsId)
      if (manager === undefined || uiId === undefined) return undefined
      return { uiId, isPrivate: manager.isPrivate, focused: deps.isFocused(uiId) }
    },
    shareableTabs,
    desktop,
    hasUserActivation: (contentsId) => hasUserActivation(contentsId, log),
    mainFrameOf: (contentsId) => liveContents(contentsId)?.mainFrame,
    contentsIdOfFrame: (frame) => {
      if (frame.isDestroyed()) return undefined
      return webContents.fromFrame(frame)?.id
    },
    frameUrl: (frame) => (frame.isDestroyed() ? '' : frame.url),
    frameOrigin: (frame) => (frame.isDestroyed() ? 'null' : frame.origin),
    reload: (contentsId) => {
      const tab = tabForContents(contentsId)
      if (tab === undefined) return
      // Stop sharing is the user's Leave: the page's beforeunload cannot keep it (D-081).
      tab.allowNextUnload()
      tab.reload()
    },
    stopRenderer: (contentsId) => {
      stopRenderer(contentsId)
    },
    watch: (contentsId, watch) => {
      const contents = liveContents(contentsId)
      if (contents === undefined) {
        queueMicrotask(() => {
          watch.gone(true)
        })
        return () => undefined
      }
      const onStart = (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (details.isMainFrame && !details.isSameDocument) watch.navigating()
      }
      const onNavigated = (_event: Electron.Event, url: string) => {
        watch.navigated(url)
      }
      const onCrashed = () => {
        watch.gone(false)
      }
      const onDestroyed = () => {
        watch.gone(true)
      }
      contents.on('did-start-navigation', onStart)
      contents.on('did-navigate', onNavigated)
      contents.on('render-process-gone', onCrashed)
      contents.on('destroyed', onDestroyed)
      return () => {
        contents.off('did-start-navigation', onStart)
        contents.off('did-navigate', onNavigated)
        contents.off('render-process-gone', onCrashed)
        contents.off('destroyed', onDestroyed)
      }
    },
    emit,
    focusUi: (uiId) => {
      const ui = webContents.fromId(uiId)
      if (ui !== undefined && !ui.isDestroyed()) ui.focus()
    },
    log,
    privateLog: privateLogger(log),
  })

  registerScreenShareHandlers(router, {
    sharing,
    isWindow: (uiId) => deps.windows.has(uiId),
    isFocused: deps.isFocused,
  })

  return {
    sharing,
    dispose: () => {
      sharing.dispose()
    },
  }
}
