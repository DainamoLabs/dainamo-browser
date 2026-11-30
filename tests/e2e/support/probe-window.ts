import { join } from 'node:path'
import type { ElectronApplication } from '@playwright/test'
import { projectRoot } from './launch'

/**
 * A hidden window in the tabs' browsing session with the internal-page preload, but NOT
 * registered as a tab. Used to check what web content and unregistered contents can do.
 */
export class ProbeWindow {
  private constructor(
    private readonly app: ElectronApplication,
    readonly id: number,
  ) {}

  static async open(app: ElectronApplication): Promise<ProbeWindow> {
    const preload = join(projectRoot, 'out', 'preload', 'internal.cjs')
    const id = await app.evaluate(({ BrowserWindow }, preloadPath) => {
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          partition: 'persist:browsing',
          preload: preloadPath,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      })
      return win.id
    }, preload)
    return new ProbeWindow(app, id)
  }

  async load(url: string): Promise<void> {
    await this.app.evaluate(
      async ({ BrowserWindow }, { id, url }) => {
        const win = BrowserWindow.fromId(id)
        if (win === null) throw new Error(`probe window ${id} is gone`)
        await win.loadURL(url)
      },
      { id: this.id, url },
    )
  }

  async run<T>(script: string): Promise<T> {
    return this.app.evaluate(
      async ({ BrowserWindow }, { id, script }) => {
        const win = BrowserWindow.fromId(id)
        if (win === null) throw new Error(`probe window ${id} is gone`)
        return (await win.webContents.executeJavaScript(script)) as unknown
      },
      { id: this.id, script },
    ) as Promise<T>
  }

  async url(): Promise<string> {
    return this.app.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.webContents.getURL() ?? '',
      this.id,
    )
  }
}
