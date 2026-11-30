import { app, BrowserWindow } from 'electron'
import { createMainWindow } from './windows/main-window'

// Force the Chromium sandbox for every renderer, including ones created by future code paths.
app.enableSandbox()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (win === undefined) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })

  app
    .whenReady()
    .then(() => {
      createMainWindow()
    })
    .catch((error: unknown) => {
      console.error('[app] startup failed', error)
      app.exit(1)
    })
}
