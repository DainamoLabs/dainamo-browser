import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { ChromeBridge } from '../../src/shared/bridge/chrome-bridge'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { readProfile } from './support/windows'

/**
 * Model connections (P2-1): Settings → AI against local fixture servers that speak each
 * provider's wire format (no real model, no internet). Cloud kinds are pointed at them with
 * the e2e-only DAINAMO_E2E_AI_ENDPOINTS (D-114); keys use the D-109 keychain substitute.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`
const ANTHROPIC_KEY = `sk-ant-e2e-${randomBytes(12).toString('hex')}`
const GEMINI_KEY = `AIza-e2e-${randomBytes(12).toString('hex')}`

const json = (value: unknown, status = 200): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
  status,
})

const refused = json(
  { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } },
  401,
)

let profile: string
let ollama: FixtureServer
let openai: FixtureServer
let anthropic: FixtureServer
let gemini: FixtureServer
let selfSigned: FixtureServer
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
  ollama = await FixtureServer.start({
    '/api/tags': json({
      models: [
        { name: 'llama3.2:3b', model: 'llama3.2:3b' },
        { name: 'qwen3:8b', model: 'qwen3:8b' },
      ],
    }),
  })
  openai = await FixtureServer.start({
    '/v1/models': (request: IncomingMessage) =>
      request.headers.authorization === `Bearer ${KEY}`
        ? json({ object: 'list', data: [{ id: 'gpt-e2e' }, { id: 'text-embedding-e2e' }] })
        : refused,
  })
  anthropic = await FixtureServer.start({
    '/v1/models': (request: IncomingMessage) =>
      request.headers['x-api-key'] === ANTHROPIC_KEY &&
      request.headers['anthropic-version'] !== undefined
        ? json({ data: [{ id: 'claude-e2e', display_name: 'Claude E2E' }], has_more: false })
        : refused,
  })
  gemini = await FixtureServer.start({
    '/v1beta/models': (request: IncomingMessage) =>
      request.headers['x-goog-api-key'] === GEMINI_KEY
        ? json({
            models: [
              {
                name: 'models/gemini-e2e',
                displayName: 'Gemini E2E',
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          })
        : refused,
  })
  selfSigned = await FixtureServer.startHttps({ '/v1/models': json({ data: [{ id: 'x' }] }) })
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  for (const server of [ollama, openai, anthropic, gemini, selfSigned]) await server.stop()
})

interface Session {
  readonly launched: LaunchedApp
  readonly app: ElectronApplication
  readonly ui: Page
  readonly settings: Page
}

const launch = async (): Promise<Session> => {
  const launched = await launchApp({
    userDataDir: profile,
    env: {
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_AI_ENDPOINTS: [
        `openai=${openai.origin}/v1`,
        `anthropic=${anthropic.origin}/v1`,
        `gemini=${gemini.origin}/v1beta`,
      ].join(','),
    },
  })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill('dainamo://settings/ai')
  await ui.getByTestId('address-bar').press('Enter')
  await expect
    .poll(() => launched.app.windows().some((page) => page.url() === 'dainamo://settings/ai'))
    .toBe(true)
  const settings = launched.app.windows().find((page) => page.url() === 'dainamo://settings/ai')
  if (settings === undefined) throw new Error('no settings page')
  await expect(settings.getByTestId('settings-section-ai')).toBeVisible()
  return { launched, app: launched.app, ui, settings }
}

const quit = async ({ launched }: Session) => {
  running.splice(running.indexOf(launched), 1)
  await launched.close()
}

const provider = (settings: Page, kind: string) =>
  settings.locator(`[data-testid="ai-provider"][data-kind="${kind}"]`)

/** Adds a provider through the add form; returns its card (expanded). */
const addProvider = async (
  settings: Page,
  kind: string,
  options: { readonly url?: string; readonly key?: string } = {},
) => {
  await settings.getByTestId('ai-add-provider').click()
  await settings.getByTestId(`ai-kind-${kind}`).click()
  if (options.url !== undefined) await settings.getByTestId('ai-add-url').fill(options.url)
  if (options.key !== undefined) await settings.getByTestId('ai-add-key').fill(options.key)
  await settings.getByTestId('ai-add-submit').click()
  const card = provider(settings, kind)
  await expect(card).toHaveCount(1)
  await expect(card.getByTestId('ai-provider-expand')).toHaveAttribute('aria-expanded', 'true')
  return card
}

const expand = async (card: ReturnType<typeof provider>) => {
  const toggle = card.getByTestId('ai-provider-expand')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
}

/** Everything a renderer can see: every page's DOM, including form field values. */
const rendererText = async (app: ElectronApplication) => {
  const texts = await Promise.all(
    app
      .windows()
      .map((page) =>
        page.evaluate(() =>
          [
            document.documentElement.outerHTML,
            ...[...document.querySelectorAll('input, textarea')].map(
              (field) => (field as HTMLInputElement).value,
            ),
          ].join('\n'),
        ),
      ),
  )
  return texts.join('\n')
}

/** Every AI response a renderer can obtain: Settings' channels and the browser UI's. */
const ipcResponses = async ({ settings, ui }: Session) => {
  const fromSettings = await settings.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const state = await bridge.ai.getProviders()
    const lists = await Promise.all(state.providers.map((entry) => bridge.ai.listModels(entry.id)))
    return JSON.stringify([state, lists])
  })
  const fromUi = await ui.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: ChromeBridge }).dainamo
    return JSON.stringify(await bridge.ai.listAvailableModels())
  })
  return `${fromSettings}\n${fromUi}`
}

const mainLog = () => readFile(join(profile, 'logs', 'main.log'), 'utf8')

test('connects a local Ollama, tests it, lists its models and sets the default', async () => {
  const session = await launch()
  const { settings } = session
  await expect(settings.getByTestId('ai-providers-empty')).toBeVisible()
  await expect(settings.getByTestId('ai-default-model-none')).toBeVisible()

  const card = await addProvider(settings, 'ollama', { url: ollama.origin })
  await expect(card.getByTestId('ai-provider-network')).toHaveText('This device')
  await expect(card.getByTestId('ai-provider-key-status')).toHaveCount(0)
  // Nothing is contacted until the user asks.
  expect(ollama.requests).toHaveLength(0)

  await card.getByTestId('ai-provider-test').click()
  await expect(card.getByTestId('ai-provider-test-result')).toHaveText('Connected: 2 models')
  expect(ollama.requests.map((request) => request.path)).toEqual(['/api/tags'])
  // The app's own session: no cookies, no browser identity of a tab.
  expect(ollama.requests[0]?.headers.cookie).toBeUndefined()
  await expect(card.getByTestId('ai-model')).toHaveText(['llama3.2:3b', 'qwen3:8b'])

  await card.locator('[data-testid="ai-model"][data-model-id="qwen3:8b"]').click()
  await expect(settings.getByTestId('ai-default-model-text')).toHaveText('qwen3:8b · Ollama')
  // The browser UI's picker sees the models, the default and local/remote; no addresses.
  const available = await session.ui.evaluate(() =>
    (window as unknown as { dainamo: ChromeBridge }).dainamo.ai.listAvailableModels(),
  )
  expect(available.defaultModel?.modelId).toBe('qwen3:8b')
  expect(available.models.map((model) => [model.modelId, model.location])).toEqual([
    ['llama3.2:3b', 'local'],
    ['qwen3:8b', 'local'],
  ])
  expect(JSON.stringify(available)).not.toContain(ollama.origin)
  // The picker reused what Test connection listed a moment ago (M2): no second request.
  expect(ollama.requests).toHaveLength(1)

  // Disabled: gone from the picker, still testable in Settings.
  await card.getByTestId('ai-provider-enabled').click()
  await expect(card.getByTestId('ai-provider-enabled')).toHaveAttribute('aria-checked', 'false')
  await expect(settings.getByTestId('ai-default-model-none')).toBeVisible()
  const afterDisable = await session.ui.evaluate(() =>
    (window as unknown as { dainamo: ChromeBridge }).dainamo.ai.listAvailableModels(),
  )
  expect(afterDisable).toEqual({ defaultModel: null, models: [], unavailable: [] })
  await expect(settings.getByTestId('settings-section-ai').getByText('WIP')).toHaveCount(0)
})

test('a remote provider’s key is stored, sent only to it, and never reaches a renderer or the log', async () => {
  let session = await launch()
  const ollamaCard = await addProvider(session.settings, 'ollama', { url: ollama.origin })
  await ollamaCard.getByTestId('ai-provider-test').click()
  await ollamaCard.locator('[data-testid="ai-model"][data-model-id="llama3.2:3b"]').click()
  await expect(session.settings.getByTestId('ai-default-model-text')).toHaveText(
    'llama3.2:3b · Ollama',
  )

  const card = await addProvider(session.settings, 'openai', { key: KEY })
  await expect(card.getByTestId('ai-provider-network')).toHaveText('Remote')
  await expect(card.getByTestId('ai-provider-destination')).toContainText('sent to OpenAI')
  await expect(card.getByTestId('ai-provider-key-status')).toHaveText(
    'API key saved (ends in WXYZ)',
  )
  await card.getByTestId('ai-provider-test').click()
  await expect(card.getByTestId('ai-provider-test-result')).toHaveText('Connected: 1 model')
  expect(openai.requests.at(-1)?.headers.authorization).toBe(`Bearer ${KEY}`)
  // Sent to that provider only.
  for (const request of [...ollama.requests, ...anthropic.requests, ...gemini.requests]) {
    expect(JSON.stringify(request.headers)).not.toContain(KEY)
  }

  // Anthropic and Gemini: their own headers, their own keys.
  const claude = await addProvider(session.settings, 'anthropic', { key: ANTHROPIC_KEY })
  await claude.getByTestId('ai-provider-test').click()
  await expect(claude.getByTestId('ai-model')).toContainText(['Claude E2E'])
  const google = await addProvider(session.settings, 'gemini', { key: GEMINI_KEY })
  await google.getByTestId('ai-provider-test').click()
  await expect(google.getByTestId('ai-model')).toContainText(['Gemini E2E'])

  for (const secret of [KEY, ANTHROPIC_KEY, GEMINI_KEY]) {
    expect(await rendererText(session.app)).not.toContain(secret)
    expect(await ipcResponses(session)).not.toContain(secret)
  }

  // A wrong key: a clear, user-safe error (the server's text is not shown).
  await expand(card)
  await card.getByTestId('ai-provider-key').fill('sk-wrong-key-000000000000')
  await card.getByTestId('ai-provider-key-save').click()
  await expect(card.getByTestId('ai-provider-key-status')).toHaveText(
    'API key saved (ends in 0000)',
  )
  await card.getByTestId('ai-provider-test').click()
  await expect(card.getByTestId('ai-provider-test-result')).toHaveText(/didn't accept the API key/)
  await expect(card.getByTestId('ai-provider-test-result')).not.toContainText('Incorrect')
  await card.getByTestId('ai-provider-key').fill(KEY)
  await card.getByTestId('ai-provider-key-save').click()
  await expect(card.getByTestId('ai-provider-key-status')).toHaveText(
    'API key saved (ends in WXYZ)',
  )
  await quit(session)

  // Restart: the configuration, the default and the keys persist.
  session = await launch()
  const again = provider(session.settings, 'openai')
  await expect(again).toHaveCount(1)
  await expect(session.settings.getByTestId('ai-default-model-text')).toHaveText(
    'llama3.2:3b · Ollama',
  )
  await expand(again)
  await expect(again.getByTestId('ai-provider-key-status')).toHaveText(
    'API key saved (ends in WXYZ)',
  )
  const before = openai.requests.length
  await again.getByTestId('ai-provider-test').click()
  await expect(again.getByTestId('ai-provider-test-result')).toHaveText('Connected: 1 model')
  expect(openai.requests.slice(before).map((request) => request.headers.authorization)).toEqual([
    `Bearer ${KEY}`,
  ])

  // Removal deletes the provider and its key.
  await again.getByTestId('ai-provider-remove').click()
  await again.getByTestId('ai-provider-remove-confirm').click()
  await expect(provider(session.settings, 'openai')).toHaveCount(0)
  for (const secret of [KEY, ANTHROPIC_KEY, GEMINI_KEY]) {
    expect(await rendererText(session.app)).not.toContain(secret)
    expect(await ipcResponses(session)).not.toContain(secret)
  }
  await quit(session)

  const stored = readProfile(profile, (db) => ({
    kinds: db.prepare('SELECT kind FROM ai_providers ORDER BY position, created_at').all(),
    keys: db.prepare('SELECT COUNT(*) AS n FROM ai_provider_keys').get(),
  }))
  expect(stored).toEqual({
    kinds: [{ kind: 'ollama' }, { kind: 'anthropic' }, { kind: 'gemini' }],
    keys: { n: 2 },
  })
  const log = await mainLog()
  expect(log).toContain('stored an API key')
  for (const secret of [KEY, ANTHROPIC_KEY, GEMINI_KEY]) expect(log).not.toContain(secret)
})

test('refuses insecure addresses, asks before plain http on the local network, and never trusts a bad certificate', async () => {
  const { settings } = await launch()
  await settings.getByTestId('ai-add-provider').click()
  await settings.getByTestId('ai-kind-openai-compatible').click()

  await settings.getByTestId('ai-add-url').fill('http://models.example.com/v1')
  // The field explains the problem as it is typed; main refuses it anyway.
  await expect(settings.getByText(/Remote providers need https/)).toBeVisible()
  await settings.getByTestId('ai-add-submit').click()
  await expect(settings.getByTestId('ai-add-error')).toContainText('need https')

  await settings.getByTestId('ai-add-url').fill('http://192.168.1.20:1234/v1')
  await expect(settings.getByTestId('ai-add-confirm-http')).toBeVisible()
  await expect(settings.getByTestId('ai-add-submit')).toBeDisabled()
  await settings.getByTestId('ai-add-cancel').click()

  // A self-signed https server: the connection is refused, with a clear message.
  const card = await addProvider(settings, 'openai-compatible', {
    url: `${selfSigned.origin}/v1`,
  })
  await card.getByTestId('ai-provider-test').click()
  await expect(card.getByTestId('ai-provider-test-result')).toHaveText(/certificate isn't trusted/)
  expect(selfSigned.requests).toHaveLength(0)
})
