import { expect, test, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'

let launched: LaunchedApp
let ui: Page
let fixtures: FixtureServer

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/marked': '<!doctype html><title>Marked page</title><p>marked</p>',
    '/other': '<!doctype html><title>Other page</title><p>other</p>',
  })
  launched = await launchApp()
  ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

const activeTab = () => ui.locator('[data-testid="tab"][data-active="true"]')
const star = () => ui.getByTestId('bookmark-star')
const editor = () => ui.getByTestId('bookmark-editor')
const activeUrl = async () => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)?.url
}

const typeAddress = async (text: string) => {
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill(text)
  await ui.getByTestId('address-bar').press('Enter')
}

const visit = async (path: string, title: string) => {
  await typeAddress(fixtures.url(path))
  await expect(activeTab()).toContainText(title)
}

test('bookmark with the star, rename it, then edit and delete it on the bookmarks page', async () => {
  await typeAddress('dainamo://settings')
  await expect.poll(activeUrl).toBe('dainamo://settings/')
  // Internal pages cannot be bookmarked.
  await expect(star()).toHaveCount(0)

  await visit('/marked', 'Marked page')
  await expect(star()).toHaveAttribute('data-bookmarked', 'false')
  await star().click()
  await expect(editor()).toBeVisible()
  await expect(editor()).toContainText('Bookmark added')
  await expect(star()).toHaveAttribute('data-bookmarked', 'true')
  const name = editor().getByTestId('bookmark-name')
  await expect(name).toHaveValue('Marked page')
  await name.fill('My bookmark')
  await name.press('Enter')
  await expect(editor()).toBeHidden()

  // Clicking the filled star edits the existing bookmark instead of adding another.
  await star().click()
  await expect(editor()).toContainText('Edit bookmark')
  await expect(editor().getByTestId('bookmark-name')).toHaveValue('My bookmark')
  // Escape closes without saving the name; the bookmark stays.
  await editor().getByTestId('bookmark-name').fill('Discarded name')
  await editor().getByTestId('bookmark-name').press('Escape')
  await expect(editor()).toBeHidden()
  await expect(star()).toHaveAttribute('data-bookmarked', 'true')
  await star().click()
  await expect(editor().getByTestId('bookmark-name')).toHaveValue('My bookmark')
  await editor().getByTestId('bookmark-done').click()
  await expect(editor()).toBeHidden()

  // Main bookmarks only the page the UI says the tab shows.
  const mismatch = await ui.evaluate(async () => {
    const { activeTabId } = await window.dainamo.tabs.getState()
    const id = activeTabId ?? 0
    return window.dainamo.bookmarks.bookmarkTab(id, 'https://elsewhere.example/').then(
      () => 'allowed',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
  })
  expect(mismatch).toContain('[invalid-request]')

  await clickMenuItem(launched.app, 'show-bookmarks')
  const page = await tabPage(launched.app, 'dainamo://bookmarks/')
  const entry = page.getByTestId('bookmark-entry')
  await expect(entry).toHaveCount(1)
  await expect(entry.getByTestId('bookmark-entry-title')).toHaveText('My bookmark')
  await expect(entry.getByTestId('bookmark-entry-url')).toHaveText(fixtures.url('/marked'))

  // Edit: a non-web URL is refused; a web URL and a new name are saved.
  await entry.hover()
  await entry.getByTestId('bookmark-entry-edit').click()
  const form = page.getByTestId('bookmark-edit-form')
  await form.getByTestId('bookmark-edit-title').fill('Edited')
  await form.getByTestId('bookmark-edit-url').fill('javascript:alert(1)')
  await form.getByTestId('bookmark-edit-save').click()
  await expect(form.getByTestId('bookmark-edit-error')).toBeVisible()
  // The main process refuses it too, whatever the page sends.
  const direct = await page.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const [bookmark] = await bridge.bookmarks.list()
    if (bookmark === undefined) return 'no bookmark'
    return bridge.bookmarks.update(bookmark.id, { url: 'file:///etc/hosts' }).then(
      () => 'allowed',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    )
  })
  expect(direct).toContain('[invalid-request]')

  await form.getByTestId('bookmark-edit-url').fill(fixtures.url('/other'))
  await form.getByTestId('bookmark-edit-save').click()
  await expect(form).toBeHidden()
  await expect(entry.getByTestId('bookmark-entry-title')).toHaveText('Edited')
  await expect(entry.getByTestId('bookmark-entry-url')).toHaveText(fixtures.url('/other'))

  // The first tab's page is no longer bookmarked: its star follows.
  await ui.getByTestId('tab').first().click()
  await expect(star()).toHaveAttribute('data-bookmarked', 'false')

  // Opening from the bookmarks page: Cmd/Ctrl+click opens a background tab.
  await ui.getByTestId('tab').last().click()
  await expect.poll(activeUrl).toBe('dainamo://bookmarks/')
  const before = (await tabsState(ui)).tabs.length
  await entry
    .getByTestId('bookmark-entry-link')
    .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(before + 1)
  expect(await activeUrl()).toBe('dainamo://bookmarks/')

  await entry.hover()
  await entry.getByTestId('bookmark-entry-delete').click()
  await expect(page.getByTestId('bookmarks-empty')).toBeVisible()
  await page.reload()
  await expect(page.getByTestId('bookmarks-empty')).toBeVisible()
})

test('Cmd/Ctrl+D bookmarks the active tab, and the star follows tab switches', async () => {
  const item = await launched.app.evaluate(({ Menu }) => {
    const found = Menu.getApplicationMenu()?.getMenuItemById('bookmark-tab')
    return found === null || found === undefined
      ? null
      : { accelerator: found.accelerator, label: found.label }
  })
  expect(item).toEqual({ accelerator: 'CmdOrCtrl+D', label: 'Bookmark This Tab…' })

  await visit('/marked', 'Marked page')
  await ui.evaluate(() => window.dainamo.tabs.create())
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await visit('/other', 'Other page')

  // The accelerator's menu item (it works while the page has focus).
  await clickMenuItem(launched.app, 'bookmark-tab')
  await expect(editor()).toContainText('Bookmark added')
  await expect(star()).toHaveAttribute('data-bookmarked', 'true')
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
    .toBe('bookmark-name')

  // Switching tabs closes the editor, keeping the bookmark; each tab's star is its own.
  await ui.getByTestId('tab').first().click()
  await expect(editor()).toBeHidden()
  await expect(star()).toHaveAttribute('data-bookmarked', 'false')
  await ui.getByTestId('tab').last().click()
  await expect(star()).toHaveAttribute('data-bookmarked', 'true')

  // On a bookmarked page, Cmd/Ctrl+D edits the bookmark; Remove deletes it.
  await clickMenuItem(launched.app, 'bookmark-tab')
  await expect(editor()).toContainText('Edit bookmark')
  await editor().getByTestId('bookmark-remove').click()
  await expect(editor()).toBeHidden()
  await expect(star()).toHaveAttribute('data-bookmarked', 'false')

  // The other tab's page gets a bookmark of its own, named after its title.
  await ui.getByTestId('tab').first().click()
  await clickMenuItem(launched.app, 'bookmark-tab')
  await expect(editor()).toContainText('Bookmark added')
  await expect(editor().getByTestId('bookmark-name')).toHaveValue('Marked page')
})
