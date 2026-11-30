import type { ElectronApplication, Page } from '@playwright/test'

/** The Playwright page of the tab whose URL starts with `urlPrefix` (tabs are pages too). */
export async function tabPage(
  app: ElectronApplication,
  urlPrefix: string,
  timeoutMs = 10_000,
): Promise<Page> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const page = app.windows().find((candidate) => candidate.url().startsWith(urlPrefix))
    if (page !== undefined) {
      await page.waitForLoadState('domcontentloaded')
      return page
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`no tab at ${urlPrefix}`)
}

/** Clicks an application menu item by id, as the user (or its accelerator) would. */
export function clickMenuItem(app: ElectronApplication, id: string): Promise<void> {
  return app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId)
    if (item === null || item === undefined) throw new Error(`no menu item ${itemId}`)
    // Typed as Function in Electron's typings; it takes optional (event, window, contents).
    const click = item.click as () => void
    click()
  }, id)
}
