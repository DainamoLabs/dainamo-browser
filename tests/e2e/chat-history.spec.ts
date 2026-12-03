import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply, type RecordedRequest } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { browserUis, newBrowserUi, readProfile, visitIn } from './support/windows'

/**
 * Saved AI conversations (P3-1): kept across a relaunch of the same profile, listed, searched,
 * renamed, reopened, continued and deleted; never for a private window. Models are the fake
 * providers (D-119) or fixture servers on loopback (D-114). No internet.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}QRST`
const ARTICLE = 'ARTICLE-MARKER-6620'

const PAGES: Record<string, FixtureReply> = {
  '/article': `<!doctype html><html><head><title>Fixture Article</title></head><body>
    <main><h1>Turbines</h1><p>${ARTICLE} Wind turbines turn moving air into electricity.</p>
    </main></body></html>`,
}

const json = (value: unknown): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
})

const completion = (pieces: readonly string[]): FixtureReply => ({
  type: 'text/event-stream',
  body: [
    ...pieces.map((content) =>
      JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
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

let profile: string
let launched: LaunchedApp | undefined
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  profile = await createProfileDir()
})

test.afterEach(async () => {
  await launched?.close().catch(() => undefined)
  launched = undefined
  await rm(profile, { recursive: true, force: true })
})

/** Launches with the fake local provider (D-119), on the test's profile. */
async function launchFake(): Promise<void> {
  launched = await launchApp({ userDataDir: profile, env: { DAINAMO_E2E_FAKE_MODELS: 'local' } })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab').first()).toBeVisible()
}

/** Quits the app (as the user does): what windows show is written on the way out. */
async function quit(): Promise<void> {
  const running = launched
  launched = undefined
  await running?.close()
}

const openSidebar = async (target: Page = ui) => {
  if (!(await target.getByTestId('ai-sidebar').isVisible())) {
    await target.getByTestId('ai-sidebar-toggle').click()
  }
  await expect(target.getByTestId('ai-sidebar')).toBeVisible()
  await expect(target.getByTestId('chat-no-model')).toHaveCount(0)
}

const answers = (target: Page) =>
  target.locator('[data-testid="chat-message"][data-role="assistant"]')

const send = async (text: string, target: Page = ui) => {
  await target.getByTestId('chat-input').fill(text)
  await target.getByTestId('chat-input').press('Enter')
}

const waitForAnswer = async (count: number, target: Page = ui) => {
  await expect(answers(target)).toHaveCount(count)
  await expect(answers(target).last()).toHaveAttribute('data-status', 'complete')
}

const showHistory = async (target: Page = ui) => {
  await target.getByTestId('chat-history-toggle').click()
  await expect(target.getByTestId('chat-history')).toBeVisible()
}

const items = (target: Page = ui) => target.getByTestId('chat-history-item')
const titles = (target: Page = ui) => target.getByTestId('chat-history-title')

const stored = () =>
  readProfile(profile, (db) => ({
    conversations: db
      .prepare('SELECT title FROM ai_conversations ORDER BY updated_at')
      .all()
      .map((row) => row.title),
    messages: db.prepare('SELECT COUNT(*) AS n FROM ai_messages').get()?.n,
  }))

test('chats are kept across a relaunch, listed, searched, renamed, reopened and deleted', async () => {
  await launchFake()
  await openSidebar()
  await expect(ui.getByTestId('chat-saved-note')).toBeVisible()
  await send('How do turbines work?')
  await waitForAnswer(1)
  await expect(ui.getByTestId('chat-title')).toHaveText('How do turbines work?')
  await ui.getByTestId('chat-new').click()
  await send('Second chat about tides')
  await waitForAnswer(1)
  await quit()
  expect(stored()).toEqual({
    conversations: ['How do turbines work?', 'Second chat about tides'],
    messages: 4,
  })

  await launchFake()
  await openSidebar()
  await showHistory()
  // Newest first.
  await expect(titles()).toHaveText(['Second chat about tides', 'How do turbines work?'])
  await expect(items().first()).toContainText('2 messages')

  // Search covers message text, not only titles.
  await ui.getByTestId('chat-history-search').fill('fake-small heard: How')
  await expect(titles()).toHaveText(['How do turbines work?'])
  await ui.getByTestId('chat-history-search').fill('nothing like this')
  await expect(ui.getByTestId('chat-history-empty')).toBeVisible()
  await ui.getByTestId('chat-history-search').fill('')
  await expect(items()).toHaveCount(2)

  // Rename (Enter saves): the list keeps its order.
  await items().last().hover()
  await items().last().getByTestId('chat-history-rename').click()
  await ui.getByTestId('chat-history-rename-input').fill('Wind power')
  await ui.getByTestId('chat-history-rename-input').press('Enter')
  await expect(titles()).toHaveText(['Second chat about tides', 'Wind power'])

  // Reopen and continue it.
  await items().last().getByTestId('chat-history-open').click()
  await expect(ui.getByTestId('chat-history')).toHaveCount(0)
  await expect(ui.getByTestId('chat-title')).toHaveText('Wind power')
  await expect(ui.locator('[data-role="user"]')).toHaveText(['How do turbines work?'])
  await send('And offshore?')
  await waitForAnswer(2)
  await expect(answers(ui).last()).toContainText('heard: And offshore?')

  // Its place: the most recently changed first.
  await showHistory()
  await expect(titles()).toHaveText(['Wind power', 'Second chat about tides'])
  await expect(items().first()).toHaveAttribute('data-current', 'true')

  // Delete asks first; Cancel keeps it.
  await items().last().hover()
  await items().last().getByTestId('chat-history-delete').click()
  await expect(ui.getByTestId('chat-history-delete-confirmation')).toBeVisible()
  await ui.getByTestId('chat-history-delete-confirmation').press('Escape')
  await expect(items()).toHaveCount(2)
  await items().last().hover()
  await items().last().getByTestId('chat-history-delete').click()
  await ui.getByTestId('chat-history-delete-confirm').click()
  await expect(titles()).toHaveText(['Wind power'])
  await quit()
  // Its messages went with it.
  expect(stored()).toEqual({ conversations: ['Wind power'], messages: 4 })
})

test('page text is kept with its question; after a relaunch a remote provider asks again', async () => {
  const pages = await FixtureServer.start(PAGES)
  const remote = await FixtureServer.start({
    '/v1/models': json({ object: 'list', data: [{ id: 'model-e2e' }] }),
    '/v1/chat/completions': completion(['A short ', 'summary.']),
  })
  try {
    const launchRemote = async () => {
      launched = await launchApp({
        userDataDir: profile,
        env: {
          DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
          DAINAMO_E2E_AI_ENDPOINTS: `openai=${remote.origin}/v1`,
        },
      })
      app = launched.app
      ui = await browserUi(app)
      await expect(ui.getByTestId('tab').first()).toBeVisible()
    }
    const chatRequests = () =>
      remote.requests.filter((request) => request.path === '/v1/chat/completions')
    const userTexts = (request: RecordedRequest | undefined) =>
      (
        JSON.parse(request?.body ?? '{}') as { messages: { role: string; content: string }[] }
      ).messages
        .filter((message) => message.role === 'user')
        .map((message) => message.content)

    await launchRemote()
    await visitIn(ui, 'dainamo://settings/ai')
    const settings = await tabPage(app, 'dainamo://settings/ai')
    const added = await settings.evaluate(async (key) => {
      const { ai } = (window as unknown as { dainamo: InternalBridge }).dainamo
      const result = await ai.addProvider({
        kind: 'openai',
        name: 'Cloud AI',
        allowPrivateHttp: false,
      })
      if (result.outcome !== 'added') return result.outcome
      await ai.setKey(result.provider.id, key)
      await ai.setDefaultModel({ providerId: result.provider.id, modelId: 'model-e2e' })
      return result.provider.location
    }, KEY)
    expect(added).toBe('remote')

    await visitIn(ui, pages.url('/article'))
    await openSidebar()
    await ui.getByTestId('chat-summarize-page').click()
    const card = () => ui.getByTestId('chat-confirmation')
    await card().getByTestId('chat-confirmation-send').click()
    await waitForAnswer(1)
    // Within the conversation, a follow-up does not ask again.
    await send('Who builds them?')
    await waitForAnswer(2)
    await expect(card()).toHaveCount(0)
    expect(chatRequests()).toHaveLength(2)
    await quit()
    // The page text is stored with the question that carried it, and nothing else is.
    expect(
      readProfile(profile, (db) =>
        db
          .prepare('SELECT role, data FROM ai_messages ORDER BY seq')
          .all()
          .map((row) => [row.role, String(row.data).includes(ARTICLE)]),
      ),
    ).toEqual([
      ['user', true],
      ['assistant', false],
      ['user', false],
      ['assistant', false],
    ])
    expect(
      readProfile(profile, (db) => db.prepare('SELECT COUNT(*) AS n FROM ai_page_consents').get()),
    ).toEqual({ n: 0 })

    await launchRemote()
    await openSidebar()
    await showHistory()
    await expect(items()).toHaveCount(1)
    await items().first().getByTestId('chat-history-open').click()
    await expect(ui.getByTestId('chat-message-attachment')).toContainText('Page: Fixture Article')
    await expect(answers(ui)).toHaveCount(2)
    // "Already sent to Cloud AI" was not saved: continuing asks again, and sends nothing yet.
    await send('Are they efficient?')
    await expect(card()).toBeVisible()
    expect(chatRequests()).toHaveLength(2)
    await card().getByTestId('chat-confirmation-send').click()
    await waitForAnswer(3)
    expect(chatRequests()).toHaveLength(3)
    const [first, second, third] = userTexts(chatRequests()[2])
    expect(first).toContain(ARTICLE)
    expect([second, third]).toEqual(['Who builds them?', 'Are they efficient?'])
  } finally {
    await Promise.all([pages.stop(), remote.stop()])
  }
})

test('a private window keeps nothing and sees no saved chats', async () => {
  await launchFake()
  await openSidebar()
  await send('A regular question')
  await waitForAnswer(1)

  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  await openSidebar(privateUi)
  await expect(privateUi.getByTestId('chat-private-note')).toBeVisible()
  await expect(privateUi.getByTestId('chat-history-toggle')).toHaveCount(0)
  await send('PRIVATE-QUESTION-4410', privateUi)
  await waitForAnswer(1, privateUi)
  // The bridge is refused too, not only hidden.
  const refused = await privateUi.evaluate(() =>
    window.dainamo.chat.listConversations().then(
      () => 'allowed',
      (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
    ),
  )
  expect(refused).toContain('[forbidden]')
  await quit()
  const everything = readProfile(profile, (db) =>
    JSON.stringify([
      db.prepare('SELECT * FROM ai_conversations').all(),
      db.prepare('SELECT * FROM ai_messages').all(),
    ]),
  )
  expect(everything).toContain('A regular question')
  expect(everything).not.toContain('PRIVATE-QUESTION-4410')
  expect(stored().conversations).toEqual(['A regular question'])
})

test('the setting stops saving; Settings and Clear browsing data delete conversations', async () => {
  await launchFake()
  await openSidebar()
  await send('First kept chat')
  await waitForAnswer(1)
  await ui.getByTestId('chat-new').click()
  await send('Second kept chat')
  await waitForAnswer(1)
  await ui.getByTestId('chat-new').click()

  // Clear browsing data: AI conversations is its own choice, off by default.
  await visitIn(ui, 'dainamo://settings/privacy')
  const settings = await tabPage(app, 'dainamo://settings/')
  await settings.getByTestId('settings-nav-privacy').click()
  await settings.getByTestId('clear-data-open').click()
  await expect(settings.getByTestId('clear-data-aiConversations')).not.toBeChecked()
  for (const kind of ['history', 'siteData', 'cache']) {
    await settings.getByTestId(`clear-data-${kind}`).uncheck()
  }
  await expect(settings.getByTestId('clear-data-range')).toBeDisabled()
  await settings.getByTestId('clear-data-aiConversations').check()
  await expect(settings.getByTestId('clear-data-range')).toBeEnabled()
  await settings.getByTestId('clear-data-range').selectOption('last-hour')
  await settings.getByTestId('clear-data-confirm').click()
  await expect(settings.getByTestId('clear-data-done')).toBeVisible()
  expect(stored()).toEqual({ conversations: [], messages: 0 })

  // Saved again; Settings → AI counts them and deletes them all, after asking.
  await openSidebar()
  await send('Third chat')
  await waitForAnswer(1)
  await settings.getByTestId('settings-nav-ai').click()
  await expect(settings.getByTestId('ai-conversations-count')).toContainText('1')
  await settings.getByTestId('ai-conversations-delete-all').click()
  await expect(settings.getByTestId('ai-conversations-confirmation')).toBeVisible()
  await settings.getByTestId('ai-conversations-delete-confirm').click()
  await expect(settings.getByTestId('ai-conversations-status')).toBeVisible()
  expect(stored()).toEqual({ conversations: [], messages: 0 })
  // The window showing it starts a new chat.
  await expect(ui.getByTestId('chat-empty')).toBeVisible()

  // Turned off: nothing more is written, and the sidebar says so.
  await settings.getByTestId('ai-save-conversations').click()
  await expect(settings.getByTestId('ai-save-conversations')).not.toBeChecked()
  await openSidebar()
  await expect(ui.getByTestId('chat-memory-note')).toBeVisible()
  await send('NOT-KEPT-7781')
  await waitForAnswer(1)
  await expect(ui.getByTestId('chat-not-saved')).toBeVisible()
  await showHistory()
  await expect(ui.getByTestId('chat-history-off')).toBeVisible()
  await quit()
  expect(stored()).toEqual({ conversations: [], messages: 0 })
})
