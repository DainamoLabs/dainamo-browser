import { app, BrowserWindow, ipcMain, session } from 'electron'
import { join } from 'node:path'
import { originOf } from '@shared/url-origin'
import { createContentsRegistry } from './app/contents-registry'
import { installApplicationMenu } from './app/menu'
import { installShutdownSequence, onShutdown } from './app/lifecycle'
import { buildPaths, devServerOrigin } from './app/paths'
import { browsingSession } from './app/sessions'
import { registerAppHandlers } from './ipc/handlers/app'
import { registerTabHandlers } from './ipc/handlers/tabs'
import { registerWindowHandlers } from './ipc/handlers/window'
import { createIpcRouter } from './ipc/router'
import { createSurfaceResolver } from './ipc/surface-resolver'
import { createLogger, initFileLogging } from './logging'
import { installInternalRequestGate } from './protocols/internal-request-gate'
import { registerInternalScheme, serveInternalProtocol } from './protocols/internal-protocol'
import { BROWSER_UI_URL } from './protocols/internal-routes'
import { applyUserAgent } from './navigation/user-agent'
import { installSecurityHardening } from './security/hardening'
import { applyPermissionPolicy } from './security/permissions'
import { createFaviconLoader } from './tabs/favicon-loader'
import { tabForContents, type TabManager } from './tabs/tab-manager'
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

      const securityLog = createLogger('security')
      applyPermissionPolicy(session.defaultSession, 'browser-ui', securityLog)
      applyPermissionPolicy(browsingSession(), 'web', securityLog)
      applyUserAgent(browsingSession())

      const protocolOptions = {
        rendererDir: buildPaths.rendererDir,
        devServerOrigin: devOrigin,
        log: createLogger('protocol'),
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
      installApplicationMenu()

      const browserUiOrigin = devOrigin ?? originOf(BROWSER_UI_URL)
      if (browserUiOrigin === null) throw new Error('browser UI origin could not be determined')
      const router = createIpcRouter({
        ipcMain,
        resolveSurface: createSurfaceResolver({ roleOf: registry.roleOf, browserUiOrigin }),
        log: createLogger('ipc'),
      })
      registerAppHandlers(router)
      registerWindowHandlers(router)
      const tabManagers = new Map<number, TabManager>()
      registerTabHandlers(router, (id) => tabManagers.get(id))
      const favicons = createFaviconLoader({ log: createLogger('favicons') })
      onShutdown('ipc', () => {
        router.dispose()
      })

      const openWindow = () =>
        createMainWindow({
          registry,
          router,
          log: createLogger('window'),
          devServerOrigin: devOrigin,
          favicons,
          tabManagers,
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
