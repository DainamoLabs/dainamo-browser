import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  utilityProcess,
  webContents,
  type Event as ElectronEvent,
} from 'electron'
import { mkdir, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { internalUrl, opensInPrivateWindow, parseInternalUrl } from '@shared/internal-url'
import type { Surface } from '@shared/ipc/surface'
import { APP_ID } from '@shared/project'
import { resolveSearchEngine } from '@shared/settings/schema'
import { parsePlatform } from '@shared/platform'
import { endpointOriginOf } from '@shared/ai-providers'
import { originOf } from '@shared/url-origin'
import { createContentsRegistry } from './app/contents-registry'
import type { ChatService } from './ai/chat/chat-service'
import { setupChat } from './ai/chat/setup'
import { testResearchBudget } from './ai/test-overrides'
import { createPageConsentStore } from './ai/page/page-consent'
import { setupTabOrganizer } from './ai/tab-organizer/setup'
import { currentPageOf, nextLoadEnd, readableTab } from './ai/page/tab-page'
import { uiLanguageName } from './ai/page/ui-language'
import { testModelRegistry } from './ai/test-models'
import { createFakeModelListing } from './ai/testing/fake-registry'
import { FILTER_PARSER_PATH } from './adblock/parser-path'
import { AI_PROVIDERS_PARTITION, setupAi } from './ai/setup'
import { setupLlmHub } from './ai/llmhub/setup'
import { FILTER_LISTS_PARTITION, setupAdblock } from './adblock/setup'
import { testFilterListUrls, testFilterRules } from './adblock/test-overrides'
import { setupBookmarkFeatures } from './bookmarks/setup'
import { importCheckRequested } from './import/self-check'
import { setupBrowserImport } from './import/setup'
import {
  createBrowserCommands,
  type WindowContent,
  type WindowKind,
} from './commands/browser-commands'
import { createCommandRegistry } from './commands/command-registry'
import { installApplicationMenu } from './commands/menu'
import { installShutdownSequence, onShutdown } from './app/lifecycle'
import { installTheme } from './app/theme'
import { buildPaths, devServerOrigin, separateDevelopmentProfile } from './app/paths'
import { disableSystemWindowRestoration } from './app/window-restoration'
import { setupBrowsingSession } from './app/browsing-session-setup'
import { createDefaultBrowser, WINDOWS_DEFAULT_APPS_URL } from './app/default-browser'
import { createIncomingUrlQueue, urlsFromArgv } from './app/incoming-urls'
import { browsingSession } from './app/sessions'
import { registerAppHandlers } from './ipc/handlers/app'
import { registerAuthHandlers } from './ipc/handlers/auth'
import {
  createDownloadManager,
  discardInterruptedDownloads,
  type DownloadManager,
} from './downloads/download-manager'
import { createDownloadMarker } from './downloads/mark-downloaded'
import { installDownloadEvents } from './ipc/download-events'
import { registerDefaultBrowserHandlers } from './ipc/handlers/default-browser'
import { registerDownloadHandlers } from './ipc/handlers/downloads'
import { registerHistoryHandlers } from './ipc/handlers/history'
import { registerNewTabHandlers } from './ipc/handlers/new-tab'
import { registerPageHandlers } from './ipc/handlers/pages'
import { registerPermissionHandlers } from './ipc/handlers/permissions'
import { registerSettingsHandlers } from './ipc/handlers/settings'
import { registerShortcutHandlers } from './ipc/handlers/shortcuts'
import { registerSidebarHandlers } from './ipc/handlers/sidebar'
import { registerMutedSiteHandlers } from './ipc/handlers/muted-sites'
import { registerTabDragHandlers } from './ipc/handlers/tab-drag'
import { registerTabHandlers } from './ipc/handlers/tabs'
import { registerFindHandlers } from './ipc/handlers/find'
import { registerSuggestionHandlers } from './ipc/handlers/suggestions'
import { registerWindowHandlers } from './ipc/handlers/window'
import { createIpcRouter } from './ipc/router'
import { installSettingsEvents } from './ipc/settings-events'
import { createSurfaceResolver } from './ipc/surface-resolver'
import { createLogger, flushLogs, initFileLogging, privateLogger, type Logger } from './logging'
import { registerInternalScheme, serveInternalProtocol } from './protocols/internal-protocol'
import { BROWSER_UI_URL } from './protocols/internal-routes'
import { installHttpAuth } from './navigation/http-auth'
import { browserUserAgent } from './navigation/user-agent'
import { installSecurityHardening } from './security/hardening'
import { enforceSandbox } from './security/sandbox-guard'
import { configureSpellcheck } from './security/spellcheck'
import { denyAllPermissions } from './security/permissions'
import { createPrivateBrowsing } from './private/private-browsing'
import {
  addressSpaceWith,
  testPublicOrigins,
  testRebindingHosts,
} from './permissions/local-network-policy'
import { createBrowsingDataCleaner } from './services/browsing-data'
import { createSessionService } from './services/session'
import { createWallpaperStore } from './services/wallpaper'
import { concealedClipboardEntries } from './passwords/concealed-clipboard'
import { setupPasswords, type PasswordFeature } from './passwords/setup'
import { DatabaseTooNewError } from './storage/migrate'
import type { DownloadRepository } from './storage/download-repository'
import { createMemoryDownloadRepository } from './storage/memory-download-repository'
import { openProfileStorage, type ProfileStorage } from './storage/profile'
import { setupScreenSharing } from './screen-share/setup'
import { createSuggestionProvider } from './suggestions/suggestion-provider'
import type { SuggestionSession } from './suggestions/suggestion-session'
import { createClosedTabStack } from './tabs/closed-tabs'
import { createFaviconLoader } from './tabs/favicon-loader'
import { tabForContents, tabManagerForContents, type TabManager } from './tabs/tab-manager'
import {
  chooseDirectory,
  chooseImageFile,
  chooseLoginExportPath,
  chooseLoginImportFile,
  chooseSavePath,
} from './windows/file-dialogs'
import { createMainWindow, type MainWindowDeps } from './windows/main-window'
import type { AiMenuRequest } from './context-menu/context-menu-items'
import { createTabDragController, type DragWindow } from './windows/tab-drag'
import { createTabDiscarder } from './tabs/tab-discarder'
import { installLeaveOnQuit } from './windows/leave-on-quit'
import { createPrivateMutedSites, type MutedSites } from './services/muted-sites'
import { createWindowOrder } from './windows/window-order'
import {
  cascadeBounds,
  clampToDisplays,
  placementOf,
  type Rect,
  watchPlacement,
} from './windows/window-placement'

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
  // Only the session restores windows; macOS's own restoration is off, so a crash is never
  // followed by a prompt that blocks startup (D-068).
  disableSystemWindowRestoration(process.platform, systemPreferences)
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

  // Links from other apps (D-052). macOS sends `open-url`, also before `ready` when a link
  // launched the app; Windows and Linux put the link in the command line (here, or in a
  // second instance's). They wait in the queue until a window can show them.
  const incoming = createIncomingUrlQueue(createLogger('incoming-urls'))
  const onOpenUrl = (event: ElectronEvent, url: string) => {
    event.preventDefault()
    incoming.push([url])
  }
  app.on('open-url', onOpenUrl)
  // Dainamo is listed for HTML documents on macOS (so the system lists it as a browser), but
  // tabs never load file: URLs: opening a local file is refused (D-052).
  const onOpenFile = (event: ElectronEvent, path: string) => {
    event.preventDefault()
    log.info('refused to open a local file: local files cannot be opened in a tab', {
      extension: extname(path).toLowerCase().slice(0, 16),
    })
  }
  app.on('open-file', onOpenFile)
  // A link clicked in another app on Windows and Linux arrives in a second launch's command
  // line. Listened to from the start, so a link sent while this instance is still starting
  // waits in the queue like the others.
  let bringBrowserToFront: (() => void) | null = null
  const onSecondInstance = (_event: ElectronEvent, argv: string[]) => {
    if (incoming.push(urlsFromArgv(argv)) > 0) return
    // Before the first windows exist, startup is about to show one anyway.
    bringBrowserToFront?.()
  }
  app.on('second-instance', onSecondInstance)
  onShutdown('incoming-urls', () => {
    app.off('open-url', onOpenUrl)
    app.off('open-file', onOpenFile)
    app.off('second-instance', onSecondInstance)
  })
  incoming.push(urlsFromArgv(process.argv))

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
      const userAgent = browserUserAgent()
      app.userAgentFallback = userAgent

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

      const browserUiOrigin = devOrigin ?? originOf(BROWSER_UI_URL)
      if (browserUiOrigin === null) throw new Error('browser UI origin could not be determined')
      const resolveSurface = createSurfaceResolver({ roleOf: registry.roleOf, browserUiOrigin })
      const router = createIpcRouter({ ipcMain, resolveSurface, log: createLogger('ipc') })
      registerAppHandlers(router)
      const tabManagers = new Map<number, TabManager>()
      /** Whether `contentsId` is a private window's browser UI or one of its tabs (D-049). */
      const isPrivateContents = (contentsId: number) =>
        (tabManagers.get(contentsId) ?? tabManagerForContents(contentsId))?.isPrivate === true
      registerDefaultBrowserHandlers(
        router,
        createDefaultBrowser({
          app,
          platform: parsePlatform(process.platform),
          openSystemSettings: () => shell.openExternal(WINDOWS_DEFAULT_APPS_URL),
          log: createLogger('default-browser'),
        }),
      )
      /** Each window's tab strip menu, by browser UI webContents id. */
      const tabMenus = new Map<number, (tabId: number) => void>()
      /** Each window's group chip menu, by browser UI webContents id (D-064). */
      const groupMenus = new Map<number, (groupId: number) => void>()
      /** The browser UI webContents id of the window holding the tab `contentsId` (dialogs). */
      const windowUiOf = (contentsId: number) => {
        const manager = tabManagerForContents(contentsId)
        return [...tabManagers].find(([, candidate]) => candidate === manager)?.[0]
      }
      /** The browser window whose browser UI webContents is `uiId`. */
      const windowOfUi = (uiId: number) =>
        BrowserWindow.getAllWindows().find(
          (win) => !win.isDestroyed() && win.webContents.id === uiId,
        )
      registerWindowHandlers(router, {
        isPrivateWindow: (uiId) => tabManagers.get(uiId)?.isPrivate === true,
        // The menu bar is hidden by the title bar overlay on Windows and Linux (D-063).
        showAppMenu: (uiId, anchor) => {
          const window = windowOfUi(uiId)
          if (window === undefined) return
          Menu.getApplicationMenu()?.popup({ window, x: anchor.x, y: anchor.y })
        },
      })
      const searchEngine = () => resolveSearchEngine(storage.settings.get('search.engine'))
      registerTabHandlers(
        router,
        (id) => tabManagers.get(id),
        searchEngine,
        (uiId, tabId) => {
          tabMenus.get(uiId)?.(tabId)
        },
        (uiId, groupId) => {
          groupMenus.get(uiId)?.(groupId)
        },
      )
      // Per-site mute (D-067): regular windows follow the profile's list; private windows
      // their session's in-memory overlay (below).
      registerMutedSiteHandlers(router, storage.mutedSites)
      const applySiteMute = (isPrivate: boolean) => (origin: string, muted: boolean) => {
        for (const manager of tabManagers.values()) {
          if (manager.isPrivate === isPrivate) manager.applySiteMute(origin, muted)
        }
      }
      onShutdown('muted-sites', storage.mutedSites.onChange(applySiteMute(false)))
      /** Each private browsing session's muted sites, by its generation. */
      const privateMutedSites = new Map<number, MutedSites & { dispose(): void }>()
      const mutedSitesOfPrivate = (generation: number) => {
        let overlay = privateMutedSites.get(generation)
        if (overlay === undefined) {
          const created = createPrivateMutedSites(storage.mutedSites)
          created.onChange(applySiteMute(true))
          privateMutedSites.set(generation, created)
          overlay = created
        }
        return overlay
      }
      onShutdown('muted-sites:private', () => {
        for (const overlay of privateMutedSites.values()) overlay.dispose()
        privateMutedSites.clear()
      })
      registerFindHandlers(router, (id) => tabManagers.get(id))
      // Typed answers to sign-in prompts may be offered for saving (D17); set up below.
      const passwordsRef: { current?: PasswordFeature } = {}
      registerAuthHandlers(
        router,
        (id) => tabManagers.get(id),
        (contentsId, _tabId, request, credentials) => {
          passwordsRef.current?.authAnswered(contentsId, request, credentials)
        },
      )

      // Session restore and reopen closed tab (docs/architecture.md, "Session restore").
      const closedTabs = createClosedTabStack()
      const sessions = createSessionService({
        repository: storage.session,
        settings: storage.settings,
        // Private windows are never saved or restored (D-051). Each regular window keeps
        // its size, position and state (D-063).
        collect: () =>
          [...tabManagers].flatMap(([uiId, manager]) => {
            if (manager.isPrivate) return []
            const saved = manager.sessionWindow()
            if (saved === null) return []
            const win = windowOfUi(uiId)
            return [win === undefined ? saved : { ...saved, placement: placementOf(win) }]
          }),
        log: createLogger('session'),
      })
      // Pages the user acted on are asked before quitting (D-081); registered first, so a
      // quit it holds back saves nothing yet.
      const leaveOnQuit = installLeaveOnQuit({
        app,
        windows: () => tabManagers.values(),
        // A held quit may still end in SIGTERM or a logout: save, but keep saving.
        saveSession: () => {
          void sessions.flush()
        },
        log: createLogger('leave'),
      })
      // Linux and macOS: shutting down, restarting or logging out quits without asking.
      const onSystemShutdown = () => {
        leaveOnQuit.systemEnding()
      }
      powerMonitor.on('shutdown', onSystemShutdown)
      onShutdown('leave-on-quit', () => {
        powerMonitor.off('shutdown', onSystemShutdown)
        leaveOnQuit.dispose()
      })
      // Saved before windows start closing; quitting then tears them down without saving.
      const saveBeforeQuit = (event: ElectronEvent) => {
        if (event.defaultPrevented) return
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
      // Private windows suggest bookmarks and their own tabs, never history (D-051).
      const privateSuggestionProvider = createSuggestionProvider({
        history: { suggestionCandidates: () => Promise.resolve([]) },
        bookmarks: storage.bookmarks,
        engine: searchEngine,
      })
      registerSuggestionHandlers(router, {
        byBrowserUi: (id) => suggestionSessions.get(id),
        byOverlay: (id) =>
          [...suggestionSessions.values()].find((session) => session.overlayContentsId === id),
      })
      const favicons = createFaviconLoader({
        log: createLogger('favicons'),
        store: storage.favicons,
      })
      const bookmarkFeatures = setupBookmarkFeatures({
        router,
        bookmarks: storage.bookmarks,
        settings: storage.settings,
        tabManagers,
        windowUiOf,
        storedIcon: (pageUrl) => favicons.storedIcon(pageUrl),
        allContents: () => webContents.getAllWebContents(),
        resolveSurface,
        log: createLogger('bookmarks'),
      })
      onShutdown('bookmarks', bookmarkFeatures.dispose)
      // Settings → Import (D8): registered after storage, so it stops before storage closes.
      const browserImport = setupBrowserImport({
        router,
        bookmarks: storage.bookmarks,
        history,
        windowUiOf,
        contentsOf: (contentsId) => webContents.fromId(contentsId),
        registerContents: registry.register,
        sandboxPreload: buildPaths.preload.importSandbox,
        tempRoot: join(app.getPath('userData'), 'import'),
        selfCheck: importCheckRequested((name) => app.commandLine.hasSwitch(name), process.env),
        log: createLogger('import'),
      })
      onShutdown('import', browserImport.dispose)
      registerPageHandlers(
        router,
        (contentsId, url, disposition) =>
          tabManagerForContents(contentsId)?.openFromTab(contentsId, url, disposition) ?? false,
        (contentsId) => tabManagerForContents(contentsId)?.isPrivate === true,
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
      // The AI sidebar's chats, set up below with the models (saved conversations, P3-1).
      const chatHolder: { service?: ChatService } = {}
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
          // The chat is set up further down, before any window can ask for this.
          clearConversations: (since) => {
            const chatService = chatHolder.service
            if (chatService === undefined) {
              return Promise.reject(new Error('the chat is not set up yet'))
            }
            return chatService.remove({ since })
          },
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
      // The theme (D-059): Chromium's theme source and every window's native frame colors.
      onShutdown(
        'theme',
        installTheme({
          settings: storage.settings,
          nativeTheme,
          windows: () =>
            BrowserWindow.getAllWindows().map((window) => ({
              window,
              isPrivate:
                !window.isDestroyed() && tabManagers.get(window.webContents.id)?.isPrivate === true,
            })),
          platform: parsePlatform(process.platform),
          log: createLogger('theme'),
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
      const makeDownloadManager = (
        repository: DownloadRepository,
        log: Logger,
        kind: 'regular' | 'private' = 'regular',
      ) =>
        createDownloadManager({
          repository,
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
          markDownloaded: createDownloadMarker({
            platform: process.platform,
            agent: app.getName(),
            // A private download's mark never names the site it came from (D-051).
            recordSource: kind === 'regular',
          }),
          showItemInFolder: (path) => {
            shell.showItemInFolder(path)
          },
          log,
        })
      const downloads = makeDownloadManager(storage.downloads, downloadsLog)
      onShutdown('downloads', () => downloads.dispose())

      // Ad and tracker blocking (D15): one engine for every tabs' session; the profile's
      // exceptions, or the running private session's in memory (D-095 to D-099). e2e tests
      // may replace the lists and their download URLs (unpackaged builds only, D-099).
      const testRules = testFilterRules(process.env, app.isPackaged)
      const testListUrls = testFilterListUrls(process.env, app.isPackaged)
      const adblock = setupAdblock({
        router,
        settings: storage.settings,
        exceptions: storage.adblockExceptions,
        bundledEnginePath: buildPaths.adblockEngine,
        profileDir: join(app.getPath('userData'), 'adblock'),
        tabIn: (uiId, tabId) => {
          const manager = tabManagers.get(uiId)
          if (manager?.has(tabId) !== true) return undefined
          return {
            contentsId: manager.contentsIdOf(tabId),
            url: manager.pageOf(tabId)?.url ?? '',
            isPrivate: manager.isPrivate,
            reload: () => {
              manager.reload(tabId)
            },
          }
        },
        locate: (contentsId) => {
          const tab = tabForContents(contentsId)
          const uiId = windowUiOf(contentsId)
          return tab === undefined || uiId === undefined ? undefined : { tabId: tab.id, uiId }
        },
        isUserDownload: (contentsId, url) =>
          tabForContents(contentsId)?.downloadBudget.isUserRequested(url) ?? false,
        allTabs: () =>
          [...tabManagers].flatMap(([uiId, manager]) =>
            manager.tabIds.map((tabId) => ({ uiId, tabId })),
          ),
        emit: (uiId, state) => {
          const win = windowOfUi(uiId)
          if (win === undefined) return
          router.emit(win.webContents, { kind: 'chrome' }, 'adblock:tab-state-changed', state)
        },
        // List updates use their own in-memory session: no cookies or cache kept (D-096).
        updateFetch: () => {
          const target = session.fromPartition(FILTER_LISTS_PARTITION)
          return (url, init) => target.fetch(url, init)
        },
        forkParser: () =>
          utilityProcess.fork(FILTER_PARSER_PATH, [], {
            serviceName: 'Dainamo Filter Lists',
            stdio: 'ignore',
            // Nothing of main's environment: the parser needs none (D-096).
            env: {},
          }),
        ...(testRules !== undefined && { testRules }),
        ...(testListUrls !== undefined && { testListUrls }),
        log: createLogger('adblock'),
      })
      onShutdown('adblock', () => {
        adblock.dispose()
      })

      // The password manager (D17, D-104 to D-109): capture on regular windows' tabs, fill on
      // the user's action, dainamo://passwords. e2e tests replace the OS encryption and
      // re-authentication (unpackaged builds only, D-109).
      const passwordsLog = createLogger('passwords')
      const onContentsCreated = (listener: (contents: Electron.WebContents) => void) => {
        const handler = (_event: ElectronEvent, contents: Electron.WebContents) => {
          listener(contents)
        }
        app.on('web-contents-created', handler)
        return () => {
          app.off('web-contents-created', handler)
        }
      }
      const passwordFeature = await setupPasswords({
        router,
        repository: storage.logins,
        settings: storage.settings,
        locate: (contentsId) => {
          const tab = tabForContents(contentsId)
          const uiId = windowUiOf(contentsId)
          const manager = tabManagerForContents(contentsId)
          if (tab === undefined || uiId === undefined || manager === undefined) return undefined
          return { tabId: tab.id, uiId, isPrivate: manager.isPrivate }
        },
        tabIn: (uiId, tabId) => {
          const manager = tabManagers.get(uiId)
          if (manager?.has(tabId) !== true) return undefined
          return {
            contentsId: manager.contentsIdOf(tabId),
            isPrivate: manager.isPrivate,
            authRequest: () => manager.authRequestOf(tabId),
            resolveAuth: (requestId, credentials) => {
              manager.resolveAuthRequest(tabId, requestId, credentials)
            },
          }
        },
        emitTab: (uiId, state) => {
          const win = windowOfUi(uiId)
          if (win === undefined) return
          router.emit(win.webContents, { kind: 'chrome' }, 'passwords:tab-state-changed', state)
        },
        emitChanged: () => {
          for (const contents of webContents.getAllWebContents()) {
            if (contents.isDestroyed()) continue
            const frame = contents.mainFrame
            const surface = resolveSurface({
              sender: { id: contents.id, mainFrame: frame },
              senderFrame: frame,
            })
            if (surface?.kind !== 'internal' || surface.host !== 'passwords') continue
            try {
              router.emit(contents, surface, 'passwords:changed', {})
            } catch (error) {
              passwordsLog.warn('could not tell a passwords page of a change', { error })
            }
          }
        },
        allContents: () => webContents.getAllWebContents(),
        onContentsCreated,
        windowUiOf,
        chooseImportFile: chooseLoginImportFile,
        chooseExportPath: chooseLoginExportPath,
        downloadsDir: app.getPath('downloads'),
        clipboard: {
          writeText: (text) => clipboard.writeText(text),
          writeConcealed: (text) =>
            clipboard.write([new ClipboardItem(concealedClipboardEntries(text, process.platform))]),
          readText: () => clipboard.readText(),
          clear: () => {
            clipboard.clear()
          },
        },
        safeStorage,
        systemPreferences,
        env: process.env,
        isPackaged: app.isPackaged,
        platform: process.platform,
        hasSwitch: (name) => app.commandLine.hasSwitch(name),
        log: passwordsLog,
      })
      passwordsRef.current = passwordFeature
      onShutdown('passwords', () => passwordFeature.dispose())

      // Model connections (P2-1, D-110 to D-114): providers, encrypted keys (D17's rules; e2e
      // may use the D-109 substitute) and the ModelRegistry. Providers are contacted from
      // main through their own in-memory session, only on the user's action.
      const aiLog = createLogger('ai')
      const emitToSurface = (
        matches: (surface: Surface) => boolean,
        send: (contents: Electron.WebContents, surface: Surface) => void,
      ) => {
        for (const contents of webContents.getAllWebContents()) {
          if (contents.isDestroyed()) continue
          const frame = contents.mainFrame
          const surface = resolveSurface({
            sender: { id: contents.id, mainFrame: frame },
            senderFrame: frame,
          })
          if (surface === null || !matches(surface)) continue
          try {
            send(contents, surface)
          } catch (error) {
            aiLog.warn('could not tell a page of a model provider change', { error })
          }
        }
      }
      // "Don't ask again" for page text to remote providers (P2-3, D-122).
      const pageConsent = await createPageConsentStore({
        repository: storage.aiPageConsents,
        now: Date.now,
        log: aiLog,
      })
      // "Don't ask again" for tab titles and addresses (P3-4, D-152), apart from page text.
      const tabListConsent = await createPageConsentStore({
        repository: storage.aiTabListConsents,
        now: Date.now,
        log: aiLog,
        subject: 'tab lists',
      })
      const aiFeature = await setupAi({
        router,
        pageConsent,
        tabListConsent,
        repository: storage.aiProviders,
        session: () => {
          const target = session.fromPartition(AI_PROVIDERS_PARTITION)
          return {
            fetch: (url, init) => target.fetch(url, init),
            resolveHost: (host) => target.resolveHost(host),
          }
        },
        safeStorage,
        env: process.env,
        isPackaged: app.isPackaged,
        platform: process.platform,
        emitToSettings: (state) => {
          emitToSurface(
            (surface) => surface.kind === 'internal' && surface.host === 'settings',
            (contents, surface) => {
              router.emit(contents, surface, 'ai:providers-changed', state)
            },
          )
        },
        emitToBrowserUis: () => {
          emitToSurface(
            (surface) => surface.kind === 'chrome',
            (contents, surface) => {
              router.emit(contents, surface, 'ai:models-changed', {})
            },
          )
        },
        log: aiLog,
      })
      onShutdown('ai', () => {
        aiFeature.dispose()
      })
      // The AI sidebar's chat (P2-2): one conversation per window, in memory only, with the
      // models of Settings → AI (P2-1's registry and listing). e2e tests of unpackaged builds
      // may use fake models instead (D-119).
      const chatLog = createLogger('chat')
      const fakeModels = testModelRegistry(process.env, app.isPackaged)
      // The packaged smoke test reads this line: a packaged app never uses the fake models.
      // Research's budget override (D-149): the packaged smoke test checks it is ignored.
      const researchBudget = testResearchBudget(process.env, app.isPackaged)
      chatLog.info('chat ready', {
        fakeModels: fakeModels !== undefined,
        researchBudget: researchBudget !== undefined,
      })
      // A tab of window `uiId` by its webContents (only if that window owns it).
      const tabInWindow = (uiId: number, contentsId: number | undefined) => {
        if (contentsId === undefined) return undefined
        const manager = tabManagers.get(uiId)
        if (manager === undefined || tabManagerForContents(contentsId) !== manager) return undefined
        return tabForContents(contentsId)
      }
      const chat = setupChat({
        router,
        registry: fakeModels ?? aiFeature.registry,
        listing: fakeModels === undefined ? aiFeature.listing : createFakeModelListing(fakeModels),
        windows: tabManagers,
        uiContents: (uiId) => webContents.fromId(uiId),
        writeClipboard: (text) => clipboard.writeText(text),
        placeOfTab: (contentsId) => {
          const manager = tabManagerForContents(contentsId)
          const tab = tabForContents(contentsId)
          const uiId = windowUiOf(contentsId)
          if (manager === undefined || tab === undefined || uiId === undefined) return undefined
          return {
            uiId,
            active: manager.activeTabId === tab.id,
            windowFocused: windowOfUi(uiId)?.isFocused() === true,
            isNewTab: tab.internalHost === 'newtab',
          }
        },
        openSidebar: () => storage.settings.set('aiSidebar.open', true),
        focusUi: (uiId) => {
          const ui = webContents.fromId(uiId)
          if (ui !== undefined && !ui.isDestroyed()) ui.focus()
        },
        // Page awareness (P2-3, D-120 to D-123): main reads a tab's page only on the user's
        // action in the sidebar or the page context menu.
        page: {
          tab: (uiId, which) => {
            const manager = tabManagers.get(uiId)
            const activeId = manager?.activeTabId ?? null
            const contentsId =
              which === 'active'
                ? activeId === null
                  ? undefined
                  : manager?.contentsIdOf(activeId)
                : which.contentsId
            const tab = tabInWindow(uiId, contentsId)
            return tab === undefined ? undefined : readableTab(tab)
          },
          current: (uiId, tabId) => {
            const tab = tabInWindow(uiId, tabManagers.get(uiId)?.contentsIdOf(tabId))
            return tab?.id === tabId ? currentPageOf(tab) : undefined
          },
          // Several tabs (P3-2, D-140): only the asking window's own tabs, from main's state.
          windowTabs: (uiId) => {
            const manager = tabManagers.get(uiId)
            if (manager === undefined) return []
            const active = manager.activeTabId
            return manager.tabIds.flatMap((tabId) => {
              const state = manager.pageOf(tabId)
              if (state === undefined) return []
              return [
                {
                  tabId,
                  title: state.title,
                  url: state.url,
                  failed: state.failed,
                  unloaded: manager.contentsIdOf(tabId) === undefined,
                  active: tabId === active,
                },
              ]
            })
          },
          tabById: (uiId, tabId) => {
            const tab = tabInWindow(uiId, tabManagers.get(uiId)?.contentsIdOf(tabId))
            return tab?.id === tabId ? readableTab(tab) : undefined
          },
          loadTab: async (uiId, tabId) => {
            const tab = tabManagers.get(uiId)?.loadInBackground(tabId)
            if (tab === undefined) return false
            await nextLoadEnd(tab)
            return !tab.contents.isDestroyed()
          },
          consent: pageConsent,
          tabListConsent,
          providerOrigin: (providerId) => {
            const config = aiFeature.registry.configOf(providerId)
            return config === undefined ? null : endpointOriginOf(config.baseUrl)
          },
          language: () => uiLanguageName(app.getLocale()),
        },
        ...(fakeModels === undefined && {
          onModelPlacesChanged: (listener: () => void) => aiFeature.onModelPlacesChanged(listener),
        }),
        // Saved conversations (P3-1, D-135 to D-139): regular windows only, while the
        // setting is on.
        conversations: {
          repository: storage.aiConversations,
          saving: () => storage.settings.get('ai.saveConversations'),
          onSavingChanged: (listener) =>
            storage.settings.onChange((key) => {
              if (key === 'ai.saveConversations') listener()
            }),
        },
        ...(researchBudget !== undefined && { researchBudget }),
        log: chatLog,
      })
      chatHolder.service = chat.service
      // Registered after the model connections, so it is disposed before them.
      onShutdown('chat', () => {
        chat.dispose()
      })
      // AI tab organization (P3-4, D-150 to D-154): the default model suggests groups for a
      // window's ungrouped tabs, only from the tab strip menu's item; the user applies them.
      const tabOrganizer = setupTabOrganizer({
        router,
        registry: fakeModels ?? aiFeature.registry,
        windows: tabManagers,
        uiContents: (uiId) => webContents.fromId(uiId),
        isFocused: (uiId) => windowOfUi(uiId)?.isFocused() === true,
        focusUi: (uiId) => {
          const ui = webContents.fromId(uiId)
          if (ui !== undefined && !ui.isDestroyed()) ui.focus()
        },
        originOf: (providerId) => {
          const config = aiFeature.registry.configOf(providerId)
          return config === undefined ? null : endpointOriginOf(config.baseUrl)
        },
        consent: tabListConsent,
        log: createLogger('tab-organizer'),
      })
      onShutdown('tab-organizer', () => {
        tabOrganizer.dispose()
      })
      // LLM Hub's states and start/stop (P2-5): hubs are P2-1 providers; main contacts one
      // only on the user's action, and never starts a process itself (D-130 to D-133).
      const llmHub = setupLlmHub({
        router,
        registry: aiFeature.registry,
        isStreamingFrom: (selection) => chat.service.isStreamingFrom(selection),
        emit: (change) => {
          emitToSurface(
            (surface) =>
              surface.kind === 'chrome' ||
              (surface.kind === 'internal' && surface.host === 'settings'),
            (contents, surface) => {
              router.emit(contents, surface, 'ai:hub-changed', change)
            },
          )
        },
        log: aiLog,
      })
      onShutdown('llm-hub', () => {
        llmHub.dispose()
      })

      // Screen sharing (D18, D-155 to D-159): a page's getDisplayMedia() opens the window's
      // picker; nothing is remembered. e2e tests may replace the OS's screens and windows
      // (unpackaged builds only, D-159).
      const screenShare = setupScreenSharing({
        router,
        windows: tabManagers,
        windowUiOf,
        isFocused: (uiId) => windowOfUi(uiId)?.isFocused() === true,
        uiContents: (uiId) => webContents.fromId(uiId),
        env: process.env,
        isPackaged: app.isPackaged,
        log: createLogger('screen-share'),
      })
      onShutdown('screen-share', () => {
        screenShare.dispose()
      })

      // The tabs' sessions (docs/architecture.md, "Sessions and storage partitioning"): the
      // regular one and each private one get the same protections from one function (D-049).
      const permissionsLog = createLogger('permissions')
      const sessionSetup = {
        userAgent,
        platform: process.platform,
        protocol: protocolOptions,
        // e2e fixtures standing in for public sites (unpackaged builds only, D-060).
        addressSpaceOf: addressSpaceWith(testPublicOrigins(process.env, app.isPackaged)),
        rebindingHostsForTests: testRebindingHosts(process.env, app.isPackaged),
        // Proxy routes are dropped when the machine wakes (another network, D-078).
        onNetworkChange: (listener: () => void) => {
          powerMonitor.on('resume', listener)
          return () => {
            powerMonitor.off('resume', listener)
          }
        },
      }
      const browsingSessionLog = createLogger('browsing-session')
      // Site permissions are asked in the tab and remembered per origin (D-032).
      onShutdown(
        'browsing-session',
        setupBrowsingSession(browsingSession(), {
          ...sessionSetup,
          kind: 'regular',
          permissions: {
            decisions: storage.sitePermissions,
            tabOf: tabForContents,
            displayCapture: screenShare.sharing,
            log: permissionsLog,
          },
          downloads,
          adblock: adblock.sessionBlocker('regular'),
          log: securityLog,
          sessionLog: browsingSessionLog,
        }),
      )
      const privateBrowsing = createPrivateBrowsing({
        sessionOf: (partition) => session.fromPartition(partition),
        setup: (partition, parts) => {
          // Exceptions made in private windows stay in memory, for this session (D-097).
          const blocker = adblock.sessionBlocker('private')
          const removeSetup = setupBrowsingSession(session.fromPartition(partition), {
            ...sessionSetup,
            kind: 'private',
            permissions: {
              decisions: parts.permissions,
              tabOf: tabForContents,
              displayCapture: screenShare.sharing,
              log: privateLogger(permissionsLog),
            },
            downloads: parts.downloads,
            adblock: blocker,
            log: privateLogger(securityLog),
            sessionLog: privateLogger(browsingSessionLog),
          })
          return () => {
            removeSetup()
            blocker.dispose()
          }
        },
        // Icons of a private session are kept by its own loader, never the profile's store.
        createFavicons: () =>
          createFaviconLoader({ log: privateLogger(createLogger('favicons')), store: null }),
        createDownloads: (): DownloadManager => {
          const manager = makeDownloadManager(
            createMemoryDownloadRepository(),
            privateLogger(downloadsLog),
            'private',
          )
          const stopEvents = installDownloadEvents({
            downloads: manager,
            router,
            allContents: () => webContents.getAllWebContents(),
            resolveSurface,
            includes: isPrivateContents,
            log: downloadsLog,
          })
          return {
            ...manager,
            dispose: async () => {
              try {
                await manager.dispose()
              } finally {
                stopEvents()
              }
            },
          }
        },
        log: createLogger('private'),
      })
      onShutdown('private', () => privateBrowsing.dispose())

      registerDownloadHandlers(router, {
        downloadsFor: (senderId) => {
          if (!isPrivateContents(senderId)) return downloads
          const current = privateBrowsing.current
          if (current === null) throw new Error('no private browsing session')
          return current.downloads
        },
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
          includes: (contentsId) => !isPrivateContents(contentsId),
          log: createLogger('downloads'),
        }),
      )

      // Browser commands: the menu and every webContents' keyboard dispatcher (D-030).
      const commandsLog = createLogger('commands')
      const windowOrder = createWindowOrder()
      const commands = createCommandRegistry({
        platform: parsePlatform(process.platform),
        log: commandsLog,
        handlers: createBrowserCommands({
          router,
          tabManagers,
          log: commandsLog,
          closedTabs,
          privateClosedTabs: () => privateBrowsing.current?.closedTabs,
          windowOrder,
          openWindow: (content, kind) => {
            openWindow(content, kind)
          },
          toggleBookmarksBar: () => {
            bookmarkFeatures.bar.toggle().catch((error: unknown) => {
              commandsLog.error('could not toggle the bookmarks bar', { error })
            })
          },
          bookmarksBarFocusable: async () => {
            const bar = await bookmarkFeatures.bar.state()
            return bar.visible && bar.total > 0
          },
          aiSidebarOpen: () => storage.settings.get('aiSidebar.open'),
          setAiSidebarOpen: (open) => {
            storage.settings.set('aiSidebar.open', open).catch((error: unknown) => {
              commandsLog.error('could not toggle the AI sidebar', { open, error })
            })
          },
        }),
      })
      // The Window menu lists open windows on Windows and Linux too (macOS lists them itself).
      const applicationMenu = installApplicationMenu(commands, {
        list: () =>
          BrowserWindow.getAllWindows().flatMap((win) => {
            if (win.isDestroyed()) return []
            const manager = tabManagers.get(win.webContents.id)
            if (manager === undefined) return []
            return [
              {
                id: win.id,
                // A private window's page title never reaches the menu (D-063).
                title: manager.isPrivate ? '' : win.getTitle(),
                isPrivate: manager.isPrivate,
                isFocused: win.isFocused(),
              },
            ]
          }),
        focus: (windowId) => {
          const win = BrowserWindow.fromId(windowId)
          if (win === null || win.isDestroyed()) return
          if (win.isMinimized()) win.restore()
          win.focus()
        },
      })
      onShutdown('menu', () => {
        applicationMenu.dispose()
      })
      onShutdown('ipc', () => {
        router.dispose()
      })

      /** A regular window's browser UI manager, by BrowserWindow id. */
      const regularManagerOf = (windowId: number) => {
        const win = BrowserWindow.fromId(windowId)
        if (win === null || win.isDestroyed()) return undefined
        const manager = tabManagers.get(win.webContents.id)
        return manager?.isPrivate === false ? { win, manager } : undefined
      }
      /** The most recently focused regular window, if one is open. */
      const recentRegularWindow = () => {
        const id = windowOrder.mostRecent((candidate) => regularManagerOf(candidate) !== undefined)
        return id === undefined ? undefined : regularManagerOf(id)
      }
      const bringToFront = (win: Pick<BrowserWindow, 'isMinimized' | 'restore' | 'focus'>) => {
        if (win.isMinimized()) win.restore()
        win.focus()
      }
      /**
       * Opens `urls` as foreground tabs of the most recent regular window (never a private
       * one), opening a window if there is none, and brings it to the front.
       */
      /**
       * Settings (from a private window, D-050) switches to the regular window's settings tab
       * if it has one, as Show Settings does there.
       */
      const showsExisting = (manager: TabManager, url: string): boolean => {
        const host = parseInternalUrl(url)
        return (
          host === 'settings' && url === internalUrl(host) && manager.activateInternalPage(host)
        )
      }
      const openInRegularWindow = (urls: readonly string[]) => {
        let target = recentRegularWindow()
        for (const url of urls) {
          if (target === undefined) {
            const win = openWindow({ url })
            const manager = tabManagers.get(win.webContents.id)
            target = manager === undefined ? undefined : { win, manager }
          } else if (!showsExisting(target.manager, url)) {
            target.manager.create({ url })
          }
        }
        if (target !== undefined) bringToFront(target.win)
      }

      // Dragging tabs between windows (D-065): main follows the pointer once a tab leaves its
      // strip. `screen.getCursorScreenPoint` is looked up on each call (e2e tests stub it).
      const dragWindowOf = (windowId: number): DragWindow | undefined => {
        const win = BrowserWindow.fromId(windowId)
        if (win === null || win.isDestroyed()) return undefined
        const ui = win.webContents
        const manager = tabManagers.get(ui.id)
        if (manager === undefined) return undefined
        return {
          uiId: ui.id,
          kind: manager.isPrivate ? 'private' : 'regular',
          manager,
          contentBounds: () => win.getContentBounds(),
          bounds: () => win.getBounds(),
          showMarker: (x) => {
            if (!ui.isDestroyed()) router.emit(ui, { kind: 'chrome' }, 'tabs:drag-marker', { x })
          },
          showOverOwnWindow: (over) => {
            if (!ui.isDestroyed()) {
              router.emit(ui, { kind: 'chrome' }, 'tabs:drag-over-own-window-changed', { over })
            }
          },
          dragEnded: () => {
            if (!ui.isDestroyed()) router.emit(ui, { kind: 'chrome' }, 'tabs:drag-ended', {})
          },
          setPosition: (x, y) => {
            if (!win.isDestroyed()) win.setPosition(x, y)
          },
          focus: () => {
            if (!win.isDestroyed()) bringToFront(win)
          },
          isMinimized: () => win.isMinimized(),
        }
      }
      const tabDrags = createTabDragController({
        windows: () => windowOrder.list().flatMap((id) => dragWindowOf(id) ?? []),
        cursor: () => screen.getCursorScreenPoint(),
        openWindow: (moved, kind, bounds) => {
          openWindow({ moved }, kind, bounds)
        },
        log: createLogger('tab-drag'),
      })
      onShutdown('tab-drag', () => {
        tabDrags.dispose()
      })
      registerTabDragHandlers(router, tabDrags, (contentsId) => tabManagers.has(contentsId))

      // Tab discarding under memory pressure (D-066).
      const discarder = createTabDiscarder({
        targets: () => tabManagers.values(),
        memory: () => process.getSystemMemoryInfo(),
        enabled: () => storage.settings.get('performance.discardTabs'),
        log: createLogger('tab-discard'),
      })
      onShutdown('tab-discard', () => {
        discarder.dispose()
      })
      // For e2e tests of unpackaged builds only (reached through app.evaluate in main, never
      // IPC): runs a memory check now instead of waiting for the timer, optionally as if at
      // a later time (tabs must have been in the background for a while). It resolves once
      // the pages asked have answered (D-081, D-082).
      if (!app.isPackaged) {
        Object.defineProperty(globalThis, '__dainamoTabDiscarder', {
          value: Object.freeze({ check: (at?: number) => discarder.check(at) }),
          configurable: true,
        })
      }

      const windowsLog = createLogger('window')
      const openWindow = (
        content?: WindowContent,
        kind: WindowKind = 'regular',
        bounds?: Rect,
      ): BrowserWindow => {
        const common = {
          registry,
          router,
          devServerOrigin: devOrigin,
          searchEngine,
          tabManagers,
          commands,
          bookmarks: storage.bookmarks,
          askWhereToSave: () => storage.settings.get('downloads.askWhereToSave'),
          tabMenus,
          groupMenus,
          suggestionSessions,
          onActivity: () => {
            discarder.nudge()
          },
          ...(content !== undefined && { content }),
          // A window a drag opens goes at the pointer, kept on a display (D-063, D-065).
          ...(bounds === undefined
            ? placementFor(content, windowOrder.mostRecent())
            : { bounds: clampToDisplays(bounds, screen.getAllDisplays()) }),
          openWindowWith: (moved: WindowContent) => {
            openWindow(moved, kind)
          },
          onFocused: (windowId: number) => {
            windowOrder.touch(windowId)
            applicationMenu.refresh()
          },
          onUiGone: (uiId: number) => {
            tabDrags.windowClosed(uiId)
          },
          leaveOnQuit,
          pageAi: {
            language: () => uiLanguageName(app.getLocale()),
            run: (uiId: number, contentsId: number, request: AiMenuRequest) => {
              chat.pageActions.fromMenu(uiId, contentsId, request).catch((error: unknown) => {
                chatLog.error('a page action from the context menu failed', { error })
              })
            },
          },
          onTabsPublished: (uiId: number) => {
            chat.service.pagesChanged(uiId)
            // A picker's tab was switched away from, moved or navigated; a sharing tab closed.
            screenShare.sharing.tabsChanged()
          },
          organizeTabs: (uiId: number) => {
            tabOrganizer.organizer.organize(uiId)
          },
        } satisfies Partial<MainWindowDeps>
        if (kind === 'private') {
          const key = nextPrivateWindowKey++
          const privateSession = privateBrowsing.open(key)
          const generation = privateSession.generation
          // Nothing of a private window reaches the profile: no history recorder, a favicon
          // loader that stores nothing, no session saving, its own closed-tab stack (D-051).
          return createMainWindow({
            ...common,
            kind: 'private',
            partition: privateSession.partition,
            log: privateLogger(windowsLog),
            favicons: privateSession.favicons,
            suggestionProvider: privateSuggestionProvider,
            deleteHistoryUrl: () => Promise.resolve(false),
            mutedSites: mutedSitesOfPrivate(generation),
            canReopenClosedTab: () => privateSession.closedTabs.size > 0,
            onTabClosed: (closed) => {
              privateSession.closedTabs.push(closed)
            },
            // Settings, history and bookmarks open in a regular window (D-050).
            openElsewhere: (url) => {
              if (opensInPrivateWindow(url)) return false
              openInRegularWindow([url])
              return true
            },
            onTabsChanged: () => {
              applicationMenu.refresh()
            },
            onClosed: (windowId, uiId) => {
              windowOrder.remove(windowId)
              applicationMenu.refresh()
              tabDrags.windowClosed(uiId)
              chat.service.windowClosed(uiId)
              tabOrganizer.windowClosed(uiId)
              screenShare.sharing.windowClosed(uiId)
              void privateBrowsing.close(key).finally(() => {
                // The session ended with its last window: so do its muted sites.
                if (privateBrowsing.current?.generation === generation) return
                privateMutedSites.get(generation)?.dispose()
                privateMutedSites.delete(generation)
              })
            },
          })
        }
        sessions.resume()
        const win = createMainWindow({
          ...common,
          log: windowsLog,
          favicons,
          history: storage.history,
          suggestionProvider,
          deleteHistoryUrl: (url) => history.deleteUrl(url),
          mutedSites: storage.mutedSites,
          canReopenClosedTab: () => closedTabs.size > 0,
          onTabsChanged: () => {
            sessions.schedule()
            applicationMenu.refresh()
          },
          onClosing: (isLast) => {
            // The last regular window's tabs are the session to restore (quitting on Windows
            // and Linux, or before Cmd+Q on macOS); its teardown must not save over them.
            if (isLast) void sessions.freeze()
          },
          onTabClosed: (closed) => {
            closedTabs.push(closed)
          },
          onClosed: (windowId, uiId) => {
            windowOrder.remove(windowId)
            applicationMenu.refresh()
            stopWatchingPlacement()
            tabDrags.windowClosed(uiId)
            chat.service.windowClosed(uiId)
            tabOrganizer.windowClosed(uiId)
            screenShare.sharing.windowClosed(uiId)
          },
        })
        // Moving or resizing the window saves the session too (D-063).
        const stopWatchingPlacement = watchPlacement(win, () => {
          sessions.schedule()
        })
        return win
      }
      let nextPrivateWindowKey = 1

      // A second launch without a link brings the browser to the front.
      bringBrowserToFront = () => {
        const recent = windowOrder.mostRecent()
        const win = recent === undefined ? null : BrowserWindow.fromId(recent)
        if (win === null || win.isDestroyed()) {
          openWindow()
          return
        }
        bringToFront(win)
      }
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) openWindow()
      })

      const restored = await sessions.restorable()
      for (const saved of restored) openWindow({ session: saved })
      if (restored.length > 0) log.info('restored the session', { windows: restored.length })
      // Links that launched the app open now (in a window of their own if none was restored).
      incoming.start(openInRegularWindow)
      if (BrowserWindow.getAllWindows().length === 0) openWindow()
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

/**
 * Where a new window goes (D-063): a restored window at its saved bounds and state, fitted
 * to the displays connected now; any other window cascades from the most recent one (unless
 * that one is maximized or full screen: then the default size, centred).
 */
function placementFor(
  content: WindowContent | undefined,
  recentWindowId: number | undefined,
): Pick<MainWindowDeps, 'bounds' | 'state'> {
  const displays = screen.getAllDisplays()
  const saved =
    content !== undefined && 'session' in content ? content.session.placement : undefined
  if (saved !== undefined) {
    return { bounds: clampToDisplays(saved.bounds, displays), state: saved.state }
  }
  const from = recentWindowId === undefined ? null : BrowserWindow.fromId(recentWindowId)
  if (from === null || from.isDestroyed() || from.isMaximized() || from.isFullScreen()) return {}
  const bounds = cascadeBounds(from.getBounds(), displays)
  return bounds === undefined ? {} : { bounds }
}
