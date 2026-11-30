import type { ElectronApplication, Page } from '@playwright/test'
import type { TabsSnapshot } from '../../../src/shared/ipc/contract'

/** Tab state as the browser UI sees it. */
export function tabsState(ui: Page): Promise<TabsSnapshot> {
  return ui.evaluate(() => window.dainamo.tabs.getState())
}

export interface AttachedView {
  readonly url: string
  readonly bounds: { x: number; y: number; width: number; height: number }
  readonly contentSize: readonly number[]
  readonly webContentsId: number
}

/** The tab views attached to the first window (only the active tab should be). */
export function attachedViews(app: ElectronApplication): Promise<AttachedView[]> {
  return app.evaluate(({ BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows()
    if (win === undefined) return []
    return win.contentView.children.flatMap((child) => {
      if (!('webContents' in child)) return []
      const contents = (child as Electron.WebContentsView).webContents
      return [
        {
          url: contents.getURL(),
          bounds: child.getBounds(),
          contentSize: win.getContentSize(),
          webContentsId: contents.id,
        },
      ]
    })
  })
}

/** Runs a script in the active tab's page, as if the user did it (user gesture). */
export function runInActiveTab<T>(app: ElectronApplication, script: string): Promise<T> {
  return app.evaluate(async ({ BrowserWindow }, code) => {
    const [win] = BrowserWindow.getAllWindows()
    const child = win?.contentView.children.find((view) => 'webContents' in view)
    if (child === undefined) throw new Error('no attached tab view')
    const contents = (child as Electron.WebContentsView).webContents
    return (await contents.executeJavaScript(code, true)) as T
  }, script)
}

/** Runs a script in the (possibly background) tab whose URL starts with `urlPrefix`. */
export function runInTabWithUrl<T>(
  app: ElectronApplication,
  urlPrefix: string,
  script: string,
): Promise<T> {
  return app.evaluate(
    async ({ webContents }, { prefix, code }) => {
      const contents = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      if (contents === undefined) throw new Error(`no tab at ${prefix}`)
      return (await contents.executeJavaScript(code, true)) as T
    },
    { prefix: urlPrefix, code: script },
  )
}
