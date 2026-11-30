import { app, BrowserWindow, dialog, ipcMain, session, webContents } from 'electron'
import { join } from 'node:path'
import { resolveSearchEngine } from '@shared/settings/schema'
import { originOf } from '@shared/url-origin'
import { createBrowserCommands } from './app/browser-commands'
import { createContentsRegistry } from './app/contents-registry'
import { installApplicationMenu } from './app/menu'
import { installShutdownSequence, onShutdown } from './app/lifecycle'
import { buildPaths, devServerOrigin } from './app/paths'
import { browsingSession } from './app/sessions'
import { registerAppHandlers } from './ipc/handlers/app'
import { registerBookmarkHandlers } from './ipc/handlers/bookmarks'
import { registerHistoryHandlers } from './ipc/handlers/history'
import { registerNewTabHandlers } from './ipc/handlers/new-tab'
import { registerPageHandlers } from './ipc/handlers/pages'
import { registerSettingsHandlers } from './ipc/handlers/settings'
import { registerShortcutHandlers } from './ipc/handlers/shortcuts'
import { registerTabHandlers } from './ipc/handlers/tabs'
import { registerWindowHandlers } from './ipc/handlers/window'
import { createIpcRouter } from './ipc/router'
import { installSettingsEvents } from './ipc/settings-events'
import { createSurfaceResolver } from './ipc/surface-resolver'
import { createLogger, flushLogs, initFileLogging } from './logging'
import { installInternalRequestGate } from './protocols/internal-request-gate'
import { registerInternalScheme, serveInternalProtocol } from './protocols/internal-protocol'
import { BROWSER_UI_URL } from './protocols/internal-routes'
import { applyUserAgent } from './navigation/user-agent'
import { installSecurityHardening } from './security/hardening'
import { applyPermissionPolicy } from './security/permissions'
import { createBrowsingDataCleaner } from './services/browsing-data'
import { createWallpaperStore } from './services/wallpaper'
import { DatabaseTooNewError } from './storage/migrate'
import { openProfileStorage, type ProfileStorage } from './storage/profile'
import { createFaviconLoader } from './tabs/favicon-loader'
import { tabForContents, tabManagerForContents, type TabManager } from './tabs/tab-manager'
import { chooseDirectory, chooseImageFile } from './windows/file-dialogs'
import { createMainWindow } from './windows/main-window'

const log = createLogger('app')

// Both must happen before the app is ready.
registerInternalScheme()
// Force the Chromium sandbox for every renderer, including ones created by future code paths.
app.enableSandbox()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  start()
}

function start(): void {
  const registry = createContentsRegistry()
  installSecurityHardening({
    roleOf: registry.roleOf,
    log: createLogger('security'),
    onExternalNavigation: (contents, url, initiatorUrl) => {
      tabForContents(contents.id)?.requestExternal(url, initiatorUrl)
    },
  })
  installShutdownSequence(log)

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app
    .whenReady()
    .then(async () => {
      await initFileLogging({ directory: join(app.getPath('userData'), 'logs') })
      const devOrigin = devServerOrigin()
      log.info('starting', { version: app.getVersion(), dev: devOrigin !== undefined })

      const storage = await openStorageOrExplain()
      if (storage === null) return
      onShutdown('storage', () => {
        storage.close()
      })

      const securityLog = createLogger('security')
      applyPermissionPolicy(session.defaultSession, 'browser-ui', securityLog)
      applyPermissionPolicy(browsingSession(), 'web', securityLog)
      applyUserAgent(browsingSession())

      const wallpaper = createWallpaperStore({
        directory: join(app.getPath('userData'), 'profile', 'wallpaper'),
        log: createLogger('wallpaper'),
      })
      const protocolOptions = {
        rendererDir: buildPaths.rendererDir,
        devServerOrigin: devOrigin,
        log: createLogger('protocol'),
        favicons: storage.favicons,
        wallpaper,
      }
      onShutdown(
        'protocol:ui',
        serveInternalProtocol(session.defaultSession, 'ui', protocolOptions),
      )
      onShutdown(
        'protocol:pages',
        serveInternalProtocol(browsingSession(), 'pages', protocolOptions),
      )
      onShutdown('protocol:gate', installInternalRequestGate(browsingSession(), securityLog))

      const browserUiOrigin = devOrigin ?? originOf(BROWSER_UI_URL)
      if (browserUiOrigin === null) throw new Error('browser UI origin could not be determined')
      const resolveSurface = createSurfaceResolver({ roleOf: registry.roleOf, browserUiOrigin })
      const router = createIpcRouter({ ipcMain, resolveSurface, log: createLogger('ipc') })
      registerAppHandlers(router)
      registerWindowHandlers(router)
      const tabManagers = new Map<number, TabManager>()
      /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
      const windowUiOf = (contentsId: number) => {
        const manager = tabManagerForContents(contentsId)
        return [...tabManagers].find(([, candidate]) => candidate === manager)?.[0]
      }
      const searchEngine = () => resolveSearchEngine(storage.settings.get('search.engine'))
      registerTabHandlers(router, (id) => tabManagers.get(id), searchEngine)
      registerHistoryHandlers(router, storage.history)
      registerBookmarkHandlers(router, storage.bookmarks, (uiId, tabId) =>
        tabManagers.get(uiId)?.pageOf(tabId),
      )
      registerPageHandlers(
        router,
        (contentsId, url, disposition) =>
          tabManagerForContents(contentsId)?.openFromTab(contentsId, url, disposition) ?? false,
      )
      registerShortcutHandlers(router, storage.shortcuts)
      registerNewTabHandlers(router, {
        navigateFromTab: (contentsId, input) =>
          tabManagerForContents(contentsId)?.navigateFromTab(contentsId, input) ?? false,
        settings: storage.settings,
        wallpaper,
        pickImage: async (contentsId) => {
          const uiId = windowUiOf(contentsId)
          return uiId === undefined ? undefined : chooseImageFile(uiId)
        },
      })
      registerSettingsHandlers(router, {
        settings: storage.settings,
        chooseDirectory: async (contentsId) => {
          const uiId = windowUiOf(contentsId)
          const current = storage.settings.get('downloads.directory') ?? app.getPath('downloads')
          return uiId === undefined ? undefined : chooseDirectory(uiId, current)
        },
        clearBrowsingData: createBrowsingDataCleaner({
          session: browsingSession,
          history: storage.history,
          log: createLogger('browsing-data'),
        }),
      })
      onShutdown(
        'settings-events',
        installSettingsEvents({
          settings: storage.settings,
          router,
          allContents: () => webContents.getAllWebContents(),
          resolveSurface,
          log: createLogger('settings'),
        }),
      )
      installApplicationMenu(
        createBrowserCommands({
          router,
          tabManagers,
          log: createLogger('commands'),
          openWindow: (url) => {
            openWindow(url)
          },
        }),
      )
      const favicons = createFaviconLoader({
        log: createLogger('favicons'),
        store: storage.favicons,
      })
      onShutdown('ipc', () => {
        router.dispose()
      })

      const openWindow = (initialUrl?: string) =>
        createMainWindow({
          registry,
          router,
          log: createLogger('window'),
          devServerOrigin: devOrigin,
          favicons,
          searchEngine,
          tabManagers,
          history: storage.history,
          bookmarks: storage.bookmarks,
          ...(initialUrl !== undefined && { initialUrl }),
        })

      app.on('second-instance', () => {
        const [win] = BrowserWindow.getAllWindows()
        if (win === undefined) {
          openWindow()
          return
        }
        if (win.isMinimized()) win.restore()
        win.focus()
      })
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) openWindow()
      })

      openWindow()
    })
    .catch((error: unknown) => {
      log.error('startup failed', error)
      // eslint-disable-next-line no-console -- the file logger may be what failed to start
      console.error('[app] startup failed', error)
      app.exit(1)
    })
}

/**
 * Opens the profile database. A profile from a newer Dainamo is left untouched: the user is
 * told and the app quits (returns null), rather than risking a downgrade of their data.
 */
async function openStorageOrExplain(): Promise<ProfileStorage | null> {
  const storageLog = createLogger('storage')
  try {
    return await openProfileStorage(app.getPath('userData'), storageLog)
  } catch (error) {
    if (!(error instanceof DatabaseTooNewError)) throw error
    storageLog.error('profile is from a newer version; refusing to open it', {
      found: error.found,
      supported: error.supported,
    })
    // The dialog may block the main thread (macOS alerts run modally), so write the log first.
    await flushLogs()
    await dialog.showMessageBox({
      type: 'error',
      message: 'This profile was created by a newer version of Dainamo Browser',
      detail:
        'To keep your data safe, this version will not open it. Update Dainamo Browser, or start it with a different profile.',
      buttons: ['Quit'],
    })
    app.exit(1)
    return null
  }
}
