import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { activeTabContentsId, PRIMARY, pressKey } from './support/keyboard'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'
import { uiContentsIdOf } from './support/windows'
import { attachedViews, tabsState } from './support/tabs'

let profile: string
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await rm(profile, { recursive: true, force: true })
})

const launch = async (): Promise<{ app: ElectronApplication; ui: Page; launched: LaunchedApp }> => {
  const launched = await launchApp({ userDataDir: profile })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(1)
  return { app: launched.app, ui, launched }
}

/** The attached tab view's width and how much of the window's width it leaves on the right. */
const viewLayout = async (app: ElectronApplication) => {
  const [view] = await attachedViews(app)
  if (view === undefined) throw new Error('no attached view')
  const [contentWidth = 0] = view.contentSize
  return { width: view.bounds.width, right: contentWidth - view.bounds.x - view.bounds.width }
}

test('the AI sidebar toggles, resizes the content view and remembers its width', async () => {
  const { app, ui, launched } = await launch()
  const sidebar = ui.getByTestId('ai-sidebar')
  const toggle = ui.getByTestId('ai-sidebar-toggle')
  await expect(sidebar).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  expect((await viewLayout(app)).right).toBe(0)
  const fullWidth = (await viewLayout(app)).width

  // Open from the toolbar: the chat (P2-2), no longer a WIP placeholder. No model is set up
  // in this profile, so it says so and links to the settings.
  await toggle.click()
  await expect(sidebar).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(ui.getByTestId('ai-sidebar-wip')).toHaveCount(0)
  await expect(ui.getByTestId('chat-input')).toBeVisible()
  await expect(ui.getByTestId('chat-no-model')).toBeVisible()
  await expect.poll(async () => (await viewLayout(app)).right).toBe(360)
  expect((await viewLayout(app)).width).toBe(fullWidth - 360)

  // Drag the handle 80 px to the left: wider sidebar, narrower page.
  const handle = ui.getByTestId('ai-sidebar-resize')
  const box = await handle.boundingBox()
  if (box === null) throw new Error('no resize handle')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await ui.mouse.move(x, y)
  await ui.mouse.down()
  await ui.mouse.move(x - 40, y)
  await ui.mouse.move(x - 80, y)
  await ui.mouse.up()
  await expect(handle).toHaveAttribute('aria-valuenow', '440')
  await expect.poll(async () => (await viewLayout(app)).right).toBe(440)

  // The keyboard resizes too (the handle is a focusable separator).
  await handle.focus()
  await handle.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', '424')
  await expect.poll(async () => (await viewLayout(app)).right).toBe(424)
  // Never beyond the bounds: 560 px, or half the window in a narrower one (a CI display
  // can be 1024 px wide).
  const widest = Math.min(560, Math.floor((await ui.evaluate(() => window.innerWidth)) / 2))
  expect(widest).toBeGreaterThan(440)
  await expect(handle).toHaveAttribute('aria-valuemax', String(widest))
  for (let i = 0; i < 12; i += 1) await handle.press('ArrowLeft')
  await expect(handle).toHaveAttribute('aria-valuenow', String(widest))
  const kept = widest - 4 * 16
  for (let i = 0; i < 4; i += 1) await handle.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', String(kept))

  // Close from the sidebar, reopen with the shortcut from page content.
  await ui.getByTestId('ai-sidebar-close').click()
  await expect(sidebar).toHaveCount(0)
  await expect.poll(async () => (await viewLayout(app)).right).toBe(0)
  await pressKey(app, await activeTabContentsId(app), '.', [PRIMARY, 'shift'])
  await expect(sidebar).toBeVisible()
  await expect.poll(async () => (await viewLayout(app)).right).toBe(kept)

  // Open state and width survive a restart.
  running.splice(running.indexOf(launched), 1)
  await launched.close()
  const again = await launch()
  await expect(again.ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect(again.ui.getByTestId('ai-sidebar-resize')).toHaveAttribute(
    'aria-valuenow',
    String(kept),
  )
  await expect.poll(async () => (await viewLayout(again.app)).right).toBe(kept)
  // From a page, the shortcut goes to the open sidebar's input (D-118); from the browser UI
  // it closes the sidebar.
  await pressKey(again.app, await activeTabContentsId(again.app), '.', [PRIMARY, 'shift'])
  await expect(again.ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect
    .poll(() => again.ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('chat-input')
  await pressKey(again.app, await uiContentsIdOf(again.app, again.ui), '.', [PRIMARY, 'shift'])
  await expect(again.ui.getByTestId('ai-sidebar')).toHaveCount(0)
  await expect.poll(async () => (await viewLayout(again.app)).right).toBe(0)
})

test('only the new-tab page may ask AI, and only the browser UI may change the sidebar', async () => {
  const { app, ui } = await launch()
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/' }))
  const settings = await tabPage(app, 'dainamo://settings/')
  const refused = await settings.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    return bridge.newTab.askAi('from settings', null).then(
      () => 'asked',
      (error: unknown) => String(error),
    )
  })
  expect(refused).toContain('[forbidden]')
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  // Internal pages have no sidebar API at all.
  expect(
    await settings.evaluate(() => 'sidebar' in (window as unknown as { dainamo: object }).dainamo),
  ).toBe(false)
})
