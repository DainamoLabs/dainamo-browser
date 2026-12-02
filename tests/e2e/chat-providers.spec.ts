import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { expect, test, type Page } from '@playwright/test'
import { FixtureServer, type FixtureReply } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'

/**
 * The whole path (P2-1 and P2-2 together): a provider added in Settings → AI, its model set as
 * the default, a message sent from the sidebar and the answer streamed back, against a local
 * fixture server speaking OpenAI's wire format (D-114's DAINAMO_E2E_AI_ENDPOINTS; the key uses
 * D-109's keychain substitute). No fake models (D-119), no internet.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`

const json = (value: unknown, status = 200): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
  status,
})

/** A Chat Completions stream: the answer in pieces, a finish reason, then `[DONE]`. */
const completion = (pieces: readonly string[]): FixtureReply => ({
  type: 'text/event-stream',
  body: [
    ...pieces.map((content, index) =>
      JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        choices: [
          {
            index: 0,
            delta: index === 0 ? { role: 'assistant', content } : { content },
            finish_reason: null,
          },
        ],
      }),
    ),
    JSON.stringify({
      id: 'chatcmpl-e2e',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }),
    '[DONE]',
  ]
    .map((data) => `data: ${data}\n\n`)
    .join(''),
})

const refused = json({ error: { message: 'Incorrect API key provided' } }, 401)
const withKey = (reply: FixtureReply) => (request: IncomingMessage) =>
  request.headers.authorization === `Bearer ${KEY}` ? reply : refused

let profile: string
let openai: FixtureServer
let launched: LaunchedApp | undefined

test.beforeEach(async () => {
  profile = await createProfileDir()
  openai = await FixtureServer.start({
    '/v1/models': withKey(json({ object: 'list', data: [{ id: 'gpt-e2e' }] })),
    '/v1/chat/completions': withKey(
      completion(['Hello ', 'from the ', '**fixture** ', 'provider.']),
    ),
  })
})

test.afterEach(async () => {
  await launched?.close().catch(() => undefined)
  launched = undefined
  await openai.stop()
  await rm(profile, { recursive: true, force: true })
})

const answers = (ui: Page) => ui.locator('[data-testid="chat-message"][data-role="assistant"]')

test('a provider set up in Settings → AI answers in the sidebar', async () => {
  launched = await launchApp({
    userDataDir: profile,
    env: {
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_AI_ENDPOINTS: `openai=${openai.origin}/v1`,
    },
  })
  const { app } = launched
  const ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)

  // Nothing is set up: the sidebar says so, and its link lands on Settings → AI.
  await ui.getByTestId('ai-sidebar-toggle').click()
  await expect(ui.getByTestId('chat-no-model')).toBeVisible()
  await ui.getByTestId('chat-open-settings').click()
  const settings = await tabPage(app, 'dainamo://settings/ai')
  await expect(settings.getByTestId('settings-section-ai')).toBeVisible()

  // Add OpenAI with a key, list its models, make one the default.
  await settings.getByTestId('ai-add-provider').click()
  await settings.getByTestId('ai-kind-openai').click()
  await settings.getByTestId('ai-add-key').fill(KEY)
  await settings.getByTestId('ai-add-submit').click()
  const card = settings.locator('[data-testid="ai-provider"][data-kind="openai"]')
  await expect(card).toHaveCount(1)
  await card.getByTestId('ai-provider-test').click()
  await expect(card.getByTestId('ai-provider-test-result')).toHaveText('Connected: 1 model')
  await card.locator('[data-testid="ai-model"][data-model-id="gpt-e2e"]').click()
  await expect(settings.getByTestId('ai-default-model-text')).toContainText('gpt-e2e')

  // The sidebar follows: the default model, and that messages leave this computer.
  await expect(ui.getByTestId('chat-no-model')).toHaveCount(0)
  await expect(ui.getByTestId('chat-destination')).toHaveText(/^Sent to /)
  await expect(ui.getByTestId('chat-model-picker')).toContainText('Remote')
  // The picker lists through P2-1's listing, which reuses Test connection's answer.
  const listed = openai.requests.filter((request) => request.path === '/v1/models').length
  await ui.getByTestId('chat-model-picker').click()
  await expect(ui.getByTestId('chat-model-option')).toHaveCount(1)
  expect(openai.requests.filter((request) => request.path === '/v1/models')).toHaveLength(listed)
  await ui.getByTestId('chat-model-option').click()

  await ui.getByTestId('chat-input').fill('Say hello')
  await ui.getByTestId('chat-input').press('Enter')
  const answer = answers(ui).last()
  await expect(answer).toHaveAttribute('data-status', 'complete')
  await expect(answer).toContainText('Hello from the fixture provider.')
  await expect(answer.locator('strong')).toHaveText('fixture')
  const chats = openai.requests.filter((request) => request.path === '/v1/chat/completions')
  expect(chats).toHaveLength(1)
  expect(chats[0]?.headers.authorization).toBe(`Bearer ${KEY}`)
  // The key never reaches the browser UI.
  expect(await ui.content()).not.toContain(KEY)
})
