import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import {
  browserUi,
  createProfileDir,
  launchApp,
  readMainLog,
  type LaunchedApp,
} from './support/launch'
import { FixtureServer } from './support/fixture-server'
import { HUB_SECRETS, hubConfig, LlmHubFixture } from './support/llm-hub-fixture'
import { tabPage } from './support/pages'
import { visitIn } from './support/windows'

/**
 * LLM Hub (P2-5, D-130 to D-133) against a fixture hub on 127.0.0.1 (no real hub, llama-server
 * or model): its configs appear as models with their states, a start asks first and is
 * waited for, chat goes through the hub's per-config proxy, a stop asks while an answer
 * streams, and nothing is contacted before the hub is added or after the status UI closes.
 */

const QWEN = 'c0ffee00-0000-4000-8000-000000000001'
const READY = 'c0ffee00-0000-4000-8000-000000000002'
const BROKEN = 'c0ffee00-0000-4000-8000-000000000003'
const LOADING = 'c0ffee00-0000-4000-8000-000000000004'
const HOSTILE = 'c0ffee00-0000-4000-8000-000000000005'
const REFUSED = 'c0ffee00-0000-4000-8000-000000000006'
const NAS = 'c0ffee00-0000-4000-8000-000000000007'

let profile: string
let hub: LlmHubFixture
let launched: LaunchedApp | undefined

test.beforeEach(async () => {
  profile = await createProfileDir()
  hub = await LlmHubFixture.start([
    hubConfig(QWEN, 'Qwen 7B', 'stopped'),
    hubConfig(READY, 'Llama Ready', 'healthy'),
    hubConfig(BROKEN, 'Broken', 'failed'),
    hubConfig(LOADING, 'Still Loading', 'loading'),
    hubConfig(HOSTILE, `\u202eevil\u200b ${'n'.repeat(400)}`, 'stopped'),
    hubConfig(REFUSED, 'Refuses', 'stopped', {
      refuseStart: 'Model file does not exist: /Users/fixture/models/missing.gguf',
    }),
    // The hub's proxy forwards this one's chats to another machine.
    hubConfig(NAS, 'On the NAS', 'healthy', { host: '192.168.1.40' }),
  ])
})

test.afterEach(async () => {
  await launched?.close().catch(() => undefined)
  launched = undefined
  await hub.stop()
  await rm(profile, { recursive: true, force: true })
})

const row = (settings: Page, id: string) =>
  settings.locator(`[data-testid="ai-hub-config"][data-config-id="${id}"]`)

const answers = (ui: Page) => ui.locator('[data-testid="chat-message"][data-role="assistant"]')

const listReads = () => hub.count('GET', '/api/configs')

/** Opens Settings → AI in a new tab and adds the fixture hub (its card opens). */
async function addHub(app: ElectronApplication, ui: Page): Promise<Page> {
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/ai' }))
  const settings = await tabPage(app, 'dainamo://settings/ai')
  await expect(settings.getByTestId('settings-section-ai')).toBeVisible()
  // Settings alone contacts nothing.
  await settings.waitForTimeout(500)
  expect(hub.requests).toHaveLength(0)
  await settings.getByTestId('ai-add-provider').click()
  await settings.getByTestId('ai-kind-llmhub').click()
  await expect(settings.getByTestId('ai-add-url')).toHaveValue('http://127.0.0.1:8005')
  await settings.getByTestId('ai-add-url').fill(hub.origin)
  await settings.getByTestId('ai-add-submit').click()
  await expect(settings.locator('[data-testid="ai-provider"][data-kind="llmhub"]')).toHaveCount(1)
  return settings
}

async function launch(): Promise<{ app: ElectronApplication; ui: Page }> {
  launched = await launchApp({ userDataDir: profile })
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  return { app: launched.app, ui }
}

test('the hub in Settings: states, a confirmed start that is waited for, chat through the proxy, stop', async () => {
  const { app, ui } = await launch()
  // Nothing is contacted before the user adds the hub.
  await ui.waitForTimeout(500)
  expect(hub.requests).toHaveLength(0)
  const settings = await addHub(app, ui)

  // Each config is a model, with its state; hostile names are cleaned, paths never shown.
  await expect(settings.getByTestId('ai-hub-config')).toHaveCount(7)
  await expect(row(settings, QWEN)).toHaveAttribute('data-state', 'stopped')
  await expect(row(settings, READY)).toHaveAttribute('data-state', 'ready')
  await expect(row(settings, LOADING)).toHaveAttribute('data-state', 'loading')
  await expect(row(settings, BROKEN)).toHaveAttribute('data-state', 'failed')
  await expect(row(settings, BROKEN).getByTestId('ai-hub-reason')).toHaveText(
    'error: failed to open …',
  )
  const hostileName = await row(settings, HOSTILE).getByTestId('ai-hub-config-name').textContent()
  expect(hostileName).toMatch(/^evil n+$/)
  expect(hostileName?.length).toBeLessThanOrEqual(120)
  const shown = await settings.content()
  for (const secret of HUB_SECRETS) expect(shown).not.toContain(secret)
  // Every request carried a Host the hub accepts, and only GETs so far.
  for (const request of hub.requests) {
    expect(request.headers.host).toBe(new URL(hub.origin).host)
    expect(request.method).toBe('GET')
  }

  // Start asks first: nothing is sent until the user confirms.
  await row(settings, QWEN).getByTestId('ai-hub-start').click()
  const confirm = row(settings, QWEN).getByTestId('ai-hub-confirm')
  await expect(confirm).toContainText('Start Qwen 7B? This loads the model into memory or the GPU.')
  await settings.waitForTimeout(300)
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(0)
  await row(settings, QWEN).getByTestId('ai-hub-confirm-cancel').click()
  await expect(confirm).toHaveCount(0)
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(0)
  await row(settings, QWEN).getByTestId('ai-hub-start').click()
  await row(settings, QWEN).getByTestId('ai-hub-confirm-yes').click()
  // Loading, waited for (main reads the config every 2 s), then ready.
  await expect(row(settings, QWEN)).toHaveAttribute('data-state', 'loading')
  await expect(row(settings, QWEN)).toHaveAttribute('data-waiting', 'true')
  await expect(row(settings, QWEN)).toHaveAttribute('data-state', 'ready', { timeout: 15_000 })
  await expect(row(settings, QWEN)).toHaveAttribute('data-waiting', 'false')
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(1)
  expect(hub.count('GET', `/api/configs/${QWEN}`)).toBeGreaterThanOrEqual(1)

  // A refused start shows the hub's reason, without its path.
  await row(settings, REFUSED).getByTestId('ai-hub-start').click()
  await row(settings, REFUSED).getByTestId('ai-hub-confirm-yes').click()
  await expect(row(settings, REFUSED).getByTestId('ai-hub-problem')).toHaveText(
    'LLM Hub refused: Model file does not exist',
  )

  // Make it the default model; the sidebar chats through the hub's proxy.
  await row(settings, QWEN).getByTestId('ai-hub-choose').click()
  await expect(row(settings, QWEN).getByTestId('ai-hub-choose')).toBeChecked()
  await expect(settings.getByTestId('ai-default-model-text')).toContainText(QWEN)
  await ui.getByTestId('ai-sidebar-toggle').click()
  await expect(ui.getByTestId('chat-destination')).toHaveText('Local · LLM Hub')
  await ui.getByTestId('chat-input').fill('Say hello')
  await ui.getByTestId('chat-input').press('Enter')
  await expect(answers(ui).last()).toHaveAttribute('data-status', 'complete')
  await expect(answers(ui).last()).toContainText('Hello from Qwen 7B.')
  const chats = hub.requests.filter(
    (request) => request.path === `/api/configs/${QWEN}/v1/chat/completions`,
  )
  expect(chats).toHaveLength(1)
  const body = JSON.parse(chats[0]?.body ?? '{}') as Record<string, unknown>
  expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } })
  expect(body).not.toHaveProperty('model')
  expect(chats[0]?.headers.authorization).toBeUndefined()

  // Stop (no answer streaming: no question), then a chat says it is not running and starts
  // nothing.
  await row(settings, QWEN).getByTestId('ai-hub-stop').click()
  await expect(row(settings, QWEN)).toHaveAttribute('data-state', 'stopped')
  expect(hub.count('POST', `/api/configs/${QWEN}/stop`)).toBe(1)
  await ui.getByTestId('chat-input').fill('Still there?')
  await ui.getByTestId('chat-input').press('Enter')
  await expect(ui.getByTestId('chat-error').last()).toContainText(
    "Qwen 7B isn't running in LLM Hub",
  )
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(1)

  // Closing the card ends the status reads: no background polling.
  await settings
    .locator('[data-testid="ai-provider"][data-kind="llmhub"]')
    .getByTestId('ai-provider-expand')
    .click()
  await expect(settings.getByTestId('ai-hub')).toHaveCount(0)
  await settings.waitForTimeout(500)
  const reads = listReads()
  await settings.waitForTimeout(9000)
  expect(listReads()).toBe(reads)

  // Nothing the hub sent beyond names and states reached the log.
  const log = JSON.stringify(await readMainLog(profile))
  for (const secret of HUB_SECRETS) expect(log).not.toContain(secret)
})

test('the picker shows states, offers to start a stopped model, and asks before stopping a streaming one', async () => {
  const { app, ui } = await launch()
  const settings = await addHub(app, ui)
  await row(settings, QWEN).getByTestId('ai-hub-choose').click()
  await expect(row(settings, QWEN).getByTestId('ai-hub-choose')).toBeChecked()
  await expect(settings.getByTestId('ai-default-model-text')).toContainText(QWEN)
  // Close Settings: from here on only the picker reads states.
  await settings.close()
  await expect(ui.getByTestId('tab')).toHaveCount(1)

  await ui.getByTestId('ai-sidebar-toggle').click()
  await ui.getByTestId('chat-model-picker').click()
  const option = (name: string) =>
    ui.getByTestId('chat-model-option').filter({ hasText: name }).first()
  await expect(option('Qwen 7B')).toHaveAttribute('data-hub-state', 'stopped')
  await expect(option('Llama Ready')).toHaveAttribute('data-hub-state', 'ready')
  await expect(option('Broken')).toContainText('Failed: error: failed to open …')

  // Choosing a stopped model offers to start it; nothing is sent until confirmed.
  await option('Qwen 7B').click()
  const confirm = ui.getByTestId('chat-hub-confirm')
  await expect(confirm).toContainText('Start Qwen 7B? This loads the model into memory or the GPU.')
  await ui.waitForTimeout(300)
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(0)
  await ui.getByTestId('chat-hub-confirm-yes').click()
  await expect(confirm).toHaveCount(0)
  expect(hub.count('POST', `/api/configs/${QWEN}/start`)).toBe(1)
  // The sidebar shows the wait, until the model is ready.
  await expect(ui.getByTestId('chat-hub-status')).toHaveAttribute('data-state', 'loading')
  await expect(ui.getByTestId('chat-hub-status')).toHaveCount(0, { timeout: 15_000 })

  // An answer streams (the proxy holds it): Stop asks first.
  hub.chatDelayMs = 4000
  await ui.getByTestId('chat-input').fill('Take your time')
  await ui.getByTestId('chat-input').press('Enter')
  await ui.getByTestId('chat-model-picker').click()
  await expect(ui.getByTestId('chat-hub-controls')).toHaveAttribute('data-state', 'ready')
  await ui.getByTestId('chat-hub-stop').click()
  await expect(ui.getByTestId('chat-hub-confirm')).toContainText(
    'An answer is streaming from Qwen 7B. Stop it anyway?',
  )
  expect(hub.count('POST', `/api/configs/${QWEN}/stop`)).toBe(0)
  await ui.getByTestId('chat-hub-confirm-yes').click()
  await expect.poll(() => hub.count('POST', `/api/configs/${QWEN}/stop`)).toBe(1)
  await expect(ui.getByTestId('chat-hub-status')).toHaveAttribute('data-state', 'stopped')
  await expect(ui.getByTestId('chat-hub-start')).toBeVisible()

  // With the picker closed, nothing reads the hub.
  if ((await ui.getByTestId('chat-model-list').count()) > 0) await ui.keyboard.press('Escape')
  await expect(ui.getByTestId('chat-model-list')).toHaveCount(0)
  await ui.waitForTimeout(500)
  const reads = listReads()
  await ui.waitForTimeout(9000)
  expect(listReads()).toBe(reads)
})

test('a huge or hostile hub answer is bounded', async () => {
  await hub.stop()
  hub = await LlmHubFixture.start([hubConfig(QWEN, 'Qwen 7B', 'stopped')], {
    extra: Array.from({ length: 5000 }, (_, index) => ({
      config: {
        id: `bulk-${String(index)}`,
        name: `\u2066Bulk ${String(index)}\u2069 ${'x'.repeat(200)}`,
        model_path: '/Users/fixture/models/bulk.gguf',
      },
      running: false,
      health: 'stopped',
      command_text: 'llama-server -m /Users/fixture/models/bulk.gguf',
    })),
  })
  const { app, ui } = await launch()
  const settings = await addHub(app, ui)
  await expect(settings.getByTestId('ai-hub-config')).toHaveCount(200)
  const names = await settings.getByTestId('ai-hub-config-name').allTextContents()
  for (const name of names) {
    expect(name).not.toMatch(/[\u2066\u2069\u202e\u200b]/)
    expect(name.length).toBeLessThanOrEqual(120)
  }
  const shown = await settings.content()
  for (const secret of HUB_SECRETS) expect(shown).not.toContain(secret)
})

test('a config the hub forwards to another machine is remote: page text asks first (D-130)', async () => {
  const site = await FixtureServer.start({
    '/article':
      '<!doctype html><title>Turbines</title><main><p>Wind turbines turn moving air into electricity, and the nacelle turns to face the wind.</p></main>',
  })
  try {
    const { app, ui } = await launch()
    const settings = await addHub(app, ui)
    // The hub is on loopback, but this config's chats go to a LAN host.
    await expect(row(settings, NAS)).toHaveAttribute('data-location', 'remote')
    await expect(row(settings, NAS).getByTestId('ai-hub-remote')).toBeVisible()
    await expect(row(settings, READY)).toHaveAttribute('data-location', 'local')
    await expect(row(settings, READY).getByTestId('ai-hub-remote')).toHaveCount(0)
    await row(settings, NAS).getByTestId('ai-hub-choose').click()
    await expect(row(settings, NAS).getByTestId('ai-hub-choose')).toBeChecked()

    // The settings tab goes to the article (its card closes).
    await visitIn(ui, site.url('/article'))
    await ui.getByTestId('ai-sidebar-toggle').click()
    await expect(ui.getByTestId('chat-destination')).toHaveText(/^Sent to /)
    await ui.getByTestId('chat-model-picker').click()
    await expect(
      ui.getByTestId('chat-model-option').filter({ hasText: 'On the NAS' }),
    ).toContainText('Remote')
    await expect(
      ui.getByTestId('chat-model-option').filter({ hasText: 'Llama Ready' }),
    ).toContainText('Local')
    await ui.keyboard.press('Escape')

    const proxied = () =>
      hub.requests.filter((request) => request.path === `/api/configs/${NAS}/v1/chat/completions`)
        .length
    await ui.getByTestId('chat-summarize-page').click()
    await expect(ui.getByTestId('chat-confirmation')).toBeVisible()
    await expect(ui.getByTestId('chat-confirmation-question')).toContainText('LLM Hub')
    expect(proxied()).toBe(0)
    await ui.getByTestId('chat-confirmation-send').click()
    await expect(answers(ui).last()).toHaveAttribute('data-status', 'complete')
    await expect(answers(ui).last()).toContainText('Hello from On the NAS.')
    expect(proxied()).toBe(1)
  } finally {
    await site.stop()
  }
})
