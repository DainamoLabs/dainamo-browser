import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { ChromeBridge } from '../../src/shared/bridge/chrome-bridge'
import { launchApp, type LaunchedApp } from './support/launch'

let launched: LaunchedApp

test.beforeEach(async () => {
  launched = await launchApp()
})

test.afterEach(async () => {
  await launched.close()
})

test('opens the browser window with the UI served from dainamo://ui', async () => {
  const page = await launched.app.firstWindow()
  await expect(page).toHaveTitle('Dainamo Browser')
  expect(page.url()).toBe('dainamo://ui/')
  await expect(page.getByTestId('build-info')).toContainText('Electron')
  await expect(page.getByTestId('title-bar')).toBeVisible()
})

test('uses the isolated profile directory', async () => {
  const userData = await launched.app.evaluate(({ app }) => app.getPath('userData'))
  expect(userData).toBe(launched.userDataDir)
})

test('talks to the main process over typed IPC', async () => {
  const page = await launched.app.firstWindow()
  const { info, state } = await page.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: ChromeBridge }).dainamo
    return { info: await bridge.app.getInfo(), state: await bridge.window.getState() }
  })
  expect(info.name).toBe('Dainamo Browser')
  expect(info.platform).toBe(process.platform)
  expect(typeof state.isFocused).toBe('boolean')
  expect(state.isFullScreen).toBe(false)
})

test('writes a log file in the profile directory and flushes it during shutdown', async () => {
  await launched.app.firstWindow()
  await launched.app.close()
  const log = await readFile(join(launched.userDataDir, 'logs', 'main.log'), 'utf8')
  const entries = log
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { scope: string; message: string })
  expect(entries).toContainEqual(expect.objectContaining({ scope: 'app', message: 'starting' }))
  // Written during the quit sequence, so it proves shutdown ran and flushed the log.
  expect(entries).toContainEqual(
    expect.objectContaining({ scope: 'app', message: 'shutting down' }),
  )
})
