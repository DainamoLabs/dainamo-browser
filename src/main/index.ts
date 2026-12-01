import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  webContents,
  type DownloadItem,
  type Event as ElectronEvent,
  type WebContents,
} from 'electron'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { internalUrl } from '@shared/internal-url'
import { APP_ID } from '@shared/project'
import { resolveSearchEngine } from '@shared/settings/schema'
import { parsePlatform } from '@shared/platform'
import { originOf } from '@shared/url-origin'
import { createContentsRegistry } from './app/contents-registry'
import { createBrowserCommands, type WindowContent } from './commands/browser-commands'
import { createCommandRegistry } from './commands/command-registry'
import { installApplicationMenu } from './commands/menu'
import { installShutdownSequence, onShutdown } from './app/lifecycle'
import { buildPaths, devServerOrigin, separateDevelopmentProfile } from './app/paths'
import { browsingSession } from './app/sessions'
import { registerAppHandlers } from './ipc/handlers/app'
import { registerAuthHandlers } from './ipc/handlers/auth'
import { createDownloadManager, discardInterruptedDownloads } from './downloads/download-manager'
import { createDownloadMarker } from './downloads/mark-downloaded'
import { installDownloadEvents } from './ipc/download-events'
import { registerBookmarkHandlers } from './ipc/handlers/bookmarks'
import { registerDownloadHandlers } from './ipc/handlers/downloads'
import { registerHistoryHandlers } from './ipc/handlers/history'
import { registerNewTabHandlers } from './ipc/handlers/new-tab'
import { registerPageHandlers } from './ipc/handlers/pages'
import { registerPermissionHandlers } from './ipc/handlers/permissions'
import { registerSettingsHandlers } from './ipc/handlers/settings'
import { registerShortcutHandlers } from './ipc/handlers/shortcuts'
import { registerSidebarHandlers } from './ipc/handlers/sidebar'
import { registerTabHandlers } from './ipc/handlers/tabs'
import { registerFindHandlers } from './ipc/handlers/find'
import { registerSuggestionHandlers } from './ipc/handlers/suggestions'
import { registerWindowHandlers } from './ipc/handlers/window'
import { createIpcRouter } from './ipc/router'
import { installSettingsEvents } from './ipc/settings-events'
import { createSurfaceResolver } from './ipc/surface-resolver'
import { createLogger, flushLogs, initFileLogging } from './logging'
import { installInternalRequestGate } from './protocols/internal-request-gate'
import { registerInternalScheme, serveInternalProtocol } from './protocols/internal-protocol'
import { BROWSER_UI_URL } from './protocols/internal-routes'
import { installHttpAuth } from './navigation/http-auth'
import { applyUserAgent } from './navigation/user-agent'
import { installSecurityHardening } from './security/hardening'
import { enforceSandbox } from './security/sandbox-guard'
import { configureSpellcheck } from './security/spellcheck'
import { installWebPermissions } from './permissions/permission-handlers'
import { denyAllPermissions } from './security/permissions'
import { createBrowsingDataCleaner } from './services/browsing-data'
import { createSessionService } from './services/session'
import { createWallpaperStore } from './services/wallpaper'
import { DatabaseTooNewError } from './storage/migrate'
import { openProfileStorage, type ProfileStorage } from './storage/profile'
import { createSuggestionProvider } from './suggestions/suggestion-provider'
import type { SuggestionSession } from './suggestions/suggestion-session'
import { createClosedTabStack } from './tabs/closed-tabs'
import { createFaviconLoader } from './tabs/favicon-loader'
import { tabForContents, tabManagerForContents, type TabManager } from './tabs/tab-manager'
import { chooseDirectory, chooseImageFile, chooseSavePath } from './windows/file-dialogs'
import { createMainWindow } from './windows/main-window'

const log = createLogger('app')

// Checked before anything else: a packaged build never runs with its sandbox off (D-036).
if (!enforceSandbox(log)) {
  // The user was told, and the app is exiting.
} else {
  // These must happen before the app is ready.
  registerInternalScheme()
  // Force the Chromium sandbox for every renderer, including ones created by future code paths.
  app.enableSandbox()
  // Development runs never share a profile with an installed build (D-034).
  separateDevelopmentProfile()
  // Windows ties notifications and taskbar grouping to the id the installer registers.
  if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId(APP_ID)

  if (!app.requestSingleInstanceLock()) {
    app.quit()
  } else {
    start()
  }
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
  // HTTP and proxy sign-in prompts: tabs only, by the auth policy (D-046).
  onShutdown(
    'http-auth',
    installHttpAuth(app, { tabOf: tabForContents, log: createLogger('http-auth') }),
  )
  // Every session, the default one (browser UI) included, as Electron creates it (D-038).
  const onSessionCreated = (created: Electron.Session) => {
    configureSpellcheck(created, process.platform)
  }
  app.on('session-created', onSessionCreated)
  onShutdown('spellcheck', () => {
    app.off('session-created', onSessionCreated)
  })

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
      denyAllPermissions(session.defaultSession, securityLog)
      // Site permissions are asked in the tab and remembered per origin (D-032).
      onShutdown(
        'permissions',
        installWebPermissions(browsingSession(), {
          decisions: storage.sitePermissions,
          tabOf: tabForContents,
          log: createLogger('permissions'),
        }),
      )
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
      /** Each window's tab strip menu, by browser UI webContents id. */
      const tabMenus = new Map<number, (tabId: number) => void>()
      /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
      const windowUiOf = (contentsId: number) => {
        const manager = tabManagerForContents(contentsId)
        return [...tabManagers].find(([, candidate]) => candidate === manager)?.[0]
      }
      const searchEngine = () => resolveSearchEngine(storage.settings.get('search.engine'))
      registerTabHandlers(
        router,
        (id) => tabManagers.get(id),
        searchEngine,
        (uiId, tabId) => {
          tabMenus.get(uiId)?.(tabId)
        },
      )
      registerFindHandlers(router, (id) => tabManagers.get(id))
      registerAuthHandlers(router, (id) => tabManagers.get(id))

      // Session restore and reopen closed tab (docs/architecture.md, "Session restore").
      const closedTabs = createClosedTabStack()
      const sessions = createSessionService({
        repository: storage.session,
        settings: storage.settings,
        collect: () =>
          [...tabManagers.values()].flatMap((manager) => manager.sessionWindow() ?? []),
        log: createLogger('session'),
      })
      // Saved before windows start closing; quitting then tears them down without saving.
      const saveBeforeQuit = () => {
        void sessions.freeze()
      }
      app.on('before-quit', saveBeforeQuit)
      onShutdown('session', () => {
        app.off('before-quit', saveBeforeQuit)
        sessions.dispose()
      })
      // Pages deleted from history leave back/forward lists and closed tabs too, and the saved
      // session is rewritten at once so they do not stay on disk (D-029).
      const history = storage.history
      const stopForgettingTabs = history.onRemoved((removed) => {
        closedTabs.forget(removed)
        for (const manager of tabManagers.values()) manager.forgetHistory(removed)
        void sessions.flush()
      })
      onShutdown('session:history', stopForgettingTabs)

      registerHistoryHandlers(router, history)
      // Address-bar suggestions (D2): local sources only, one session per window.
      const suggestionSessions = new Map<number, SuggestionSession>()
      const suggestionProvider = createSuggestionProvider({
        history,
        bookmarks: storage.bookmarks,
        engine: searchEngine,
      })
      registerSuggestionHandlers(router, {
        byBrowserUi: (id) => suggestionSessions.get(id),
        byOverlay: (id) =>
          [...suggestionSessions.values()].find((session) => session.overlayContentsId === id),
      })
      registerBookmarkHandlers(router, storage.bookmarks, (uiId, tabId) =>
        tabManagers.get(uiId)?.pageOf(tabId),
      )
      registerPageHandlers(
        router,
        (contentsId, url, disposition) =>
          tabManagerForContents(contentsId)?.openFromTab(contentsId, url, disposition) ?? false,
      )
      registerShortcutHandlers(router, storage.shortcuts)
      registerPermissionHandlers(router, {
        sitePermissions: storage.sitePermissions,
        managerOf: (uiId) => tabManagers.get(uiId),
      })
      registerSidebarHandlers(router, storage.settings)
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
          history,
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
      // Downloads (docs/architecture.md, "Downloads"). Files waiting for "ask where to save"
      // live in the profile; any left by a crash are deleted.
      const pendingDownloads = join(app.getPath('userData'), 'profile', 'downloads-pending')
      await rm(pendingDownloads, { recursive: true, force: true })
      await mkdir(pendingDownloads, { recursive: true })
      const downloadsLog = createLogger('downloads')
      // Downloads cut off by a crash left partial files next to their final names.
      await discardInterruptedDownloads(storage.interruptedDownloads, downloadsLog)
      const downloads = createDownloadManager({
        repository: storage.downloads,
        directory: () => storage.settings.get('downloads.directory') ?? app.getPath('downloads'),
        askWhereToSave: () => storage.settings.get('downloads.askWhereToSave'),
        pendingDirectory: pendingDownloads,
        chooseSavePath: async (contentsId, defaultPath) => {
          const uiId = contentsId === undefined ? undefined : windowUiOf(contentsId)
          return uiId === undefined ? undefined : chooseSavePath(uiId, defaultPath)
        },
        windowOf: (contentsId) => (contentsId === undefined ? undefined : windowUiOf(contentsId)),
        // Only tabs download, within their budget (D-028).
        allowDownload: (contentsId, url) =>
          contentsId !== undefined &&
          (tabForContents(contentsId)?.downloadBudget.take(url) ?? false),
        markDownloaded: createDownloadMarker({ platform: process.platform, agent: app.getName() }),
        showItemInFolder: (path) => {
          shell.showItemInFolder(path)
        },
        log: downloadsLog,
      })
      const onWillDownload = (
        event: ElectronEvent,
        item: DownloadItem,
        contents: WebContents | undefined,
      ) => {
        // Refused downloads are cancelled before Chromium writes anything.
        if (!downloads.handle(item, contents?.id)) event.preventDefault()
      }
      browsingSession().on('will-download', onWillDownload)
      onShutdown('downloads', () => {
        browsingSession().off('will-download', onWillDownload)
        return downloads.dispose()
      })
      registerDownloadHandlers(router, {
        downloads,
        showPage: (uiId) => {
          const manager = tabManagers.get(uiId)
          if (manager === undefined || manager.activateInternalPage('downloads')) return
          manager.create({ url: internalUrl('downloads') })
        },
      })
      onShutdown(
        'download-events',
        installDownloadEvents({
          downloads,
          router,
          allContents: () => webContents.getAllWebContents(),
          resolveSurface,
          log: createLogger('downloads'),
        }),
      )

      // Browser commands: the menu and every webContents' keyboard dispatcher (D-030).
      const commandsLog = createLogger('commands')
      const commands = createCommandRegistry({
        platform: parsePlatform(process.platform),
        log: commandsLog,
        handlers: createBrowserCommands({
          router,
          tabManagers,
          log: commandsLog,
          closedTabs,
          openWindow: (content) => {
            openWindow(content)
          },
          toggleAiSidebar: () => {
            const open = !storage.settings.get('aiSidebar.open')
            storage.settings.set('aiSidebar.open', open).catch((error: unknown) => {
              commandsLog.error('could not toggle the AI sidebar', { open, error })
            })
          },
        }),
      })
      installApplicationMenu(commands)
      const favicons = createFaviconLoader({
        log: createLogger('favicons'),
        store: storage.favicons,
      })
      onShutdown('ipc', () => {
        router.dispose()
      })

      const openWindow = (content?: WindowContent) => {
        sessions.resume()
        return createMainWindow({
          registry,
          router,
          log: createLogger('window'),
          devServerOrigin: devOrigin,
          favicons,
          searchEngine,
          tabManagers,
          commands,
          history: storage.history,
          bookmarks: storage.bookmarks,
          askWhereToSave: () => storage.settings.get('downloads.askWhereToSave'),
          tabMenus,
          canReopenClosedTab: () => closedTabs.size > 0,
          suggestionProvider,
          deleteHistoryUrl: (url) => history.deleteUrl(url),
          suggestionSessions,
          ...(content !== undefined && { content }),
          onTabsChanged: () => {
            sessions.schedule()
          },
          onClosing: (isLast) => {
            // The last window's tabs are the session to restore (quitting on Windows and
            // Linux, or before Cmd+Q on macOS); its teardown must not save over them.
            if (isLast) void sessions.freeze()
          },
          onTabClosed: (closed) => {
            closedTabs.push(closed)
          },
        })
      }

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

      const restored = await sessions.restorable()
      if (restored.length === 0) openWindow()
      for (const saved of restored) openWindow({ session: saved })
      if (restored.length > 0) log.info('restored the session', { windows: restored.length })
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
