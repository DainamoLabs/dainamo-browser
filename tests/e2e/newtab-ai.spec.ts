import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { browserUis, newBrowserUi, readProfile, visitIn } from './support/windows'

// P2-4: Ask AI on the new-tab page sends the question to the window's chat (D-125), with the
// fake models of D-119 or a fixture server speaking OpenAI's wire format (D-114). No real
// model and no internet are involved.

const NEW_TAB = 'dainamo://newtab/'

let profile: string
let launched: LaunchedApp | undefined

test.beforeEach(async () => {
  profile = await createProfileDir()
})

test.afterEach(async () => {
  await launched?.close().catch(() => undefined)
  launched = undefined
  await rm(profile, { recursive: true, force: true })
})

interface Session {
  readonly app: ElectronApplication
  readonly ui: Page
  /** The first tab, on the new-tab page. */
  readonly page: Page
}

/**
 * Main sends a question only from a focused window (D-129). In e2e the app's windows may not
 * have the OS focus, so `isFocused()` is not reliable there: tests set what main sees, as
 * http-auth.spec.ts does.
 */
const setWindowsFocused = (app: ElectronApplication, focused: boolean) =>
  app.evaluate(({ BrowserWindow }, value) => {
    for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => value
  }, focused)

const launch = async (env: Record<string, string>): Promise<Session> => {
  launched = await launchApp({ userDataDir: profile, env })
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  const page = await tabPage(launched.app, NEW_TAB)
  await expect(page.getByTestId('newtab')).toBeVisible()
  await setWindowsFocused(launched.app, true)
  return { app: launched.app, ui, page }
}

const chatLength = (ui: Page) =>
  ui.evaluate(async () => (await window.dainamo.chat.getState()).messages.length)

/** Submits the new-tab form without touching the input (no focus event, no status read). */
const submitForm = (page: Page) =>
  page.getByTestId('newtab-search').evaluate((form) => {
    ;(form as HTMLFormElement).requestSubmit()
  })

/**
 * Replaces main's handler for `newtab:get-ai-status` (`hang`: never answers; `fail`: answers
 * with an error), keeping the real one to put back with `restore`.
 */
const stubStatus = (app: ElectronApplication, mode: 'hang' | 'fail' | 'restore') =>
  app.evaluate(({ ipcMain }, how) => {
    const channel = 'newtab:get-ai-status'
    const store = globalThis as { __statusHandler?: unknown }
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, unknown> })
      ._invokeHandlers
    store.__statusHandler ??= handlers?.get(channel)
    ipcMain.removeHandler(channel)
    if (how === 'restore') {
      const original = store.__statusHandler
      if (typeof original !== 'function') throw new Error('the real handler was not kept')
      ipcMain.handle(channel, original as Parameters<typeof ipcMain.handle>[1])
    } else if (how === 'hang') {
      ipcMain.handle(channel, () => new Promise(() => undefined))
    } else {
      ipcMain.handle(channel, () => ({
        ok: false,
        error: { code: 'internal', message: 'stubbed failure' },
      }))
    }
  }, mode)

const messages = (ui: Page) => ui.getByTestId('chat-message')
const answers = (ui: Page) => ui.locator('[data-testid="chat-message"][data-role="assistant"]')
const focusedIn = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('data-testid'))

/** Types into the new-tab input key by key, as a user would. */
const typeQuestion = async (page: Page, text: string) => {
  await page.getByTestId('newtab-input').click()
  await page.getByTestId('newtab-input').pressSequentially(text)
}

test('Ask AI sends the question on Enter only, opens the sidebar and streams the answer', async () => {
  const { ui, page } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })
  await page.getByTestId('newtab-mode-ai').click()
  // Before anything is sent, the page says which model answers and where it runs.
  await expect(page.getByTestId('newtab-hint-text')).toHaveText('Ask fake-small')
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText('Local · Fake Local')
  await expect(page.getByTestId('newtab-ai-destination')).toHaveAttribute('data-location', 'local')

  // Typing sends nothing: no sidebar, no message.
  await typeQuestion(page, 'What is a turbine?')
  await page.waitForTimeout(300)
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  expect(await chatLength(ui)).toBe(0)

  await page.getByTestId('newtab-input').press('Enter')
  await expect(ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect(ui.locator('[data-role="user"]')).toHaveText(['What is a turbine?'])
  await expect(answers(ui).last()).toHaveAttribute('data-status', 'complete')
  await expect(answers(ui).last()).toContainText('fake-small heard: What is a turbine?')
  // The usual destination label, and the chat input has the focus for a follow-up.
  await expect(ui.getByTestId('chat-destination')).toHaveText('Local · Fake Local')
  await expect.poll(() => focusedIn(ui)).toBe('chat-input')
  await expect(page.getByTestId('newtab-ai-note')).toHaveAttribute('data-outcome', 'sent')
  // The destination stays in view next to the note.
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText('Local · Fake Local')
  await expect(page.getByTestId('newtab-input')).toHaveValue('')
  // The tab stays on the new-tab page.
  expect(page.url()).toBe(NEW_TAB)

  // Enter on an empty input sends nothing.
  await page.getByTestId('newtab-input').press('Enter')
  await page.waitForTimeout(200)
  await expect(messages(ui)).toHaveCount(2)
})

test('the Ask AI card switches the input to Ask AI and focuses it', async () => {
  const { ui, page } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'remote' })
  await expect(page.getByTestId('newtab-search')).toHaveAttribute('data-mode', 'web')
  // A real button: reachable with the keyboard, activated with Enter.
  await page.getByTestId('feature-card-ask-ai').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('newtab-search')).toHaveAttribute('data-mode', 'ai')
  await expect.poll(() => focusedIn(page)).toBe('newtab-input')
  // A remote model: the page names where the question would be sent.
  await expect(page.getByTestId('newtab-ai-destination')).toHaveAttribute('data-location', 'remote')
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText(/^Sent to /)
  // The card only prepares the input; nothing is sent and the sidebar stays closed.
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
})

test('without a model the question waits in the sidebar input and nothing is sent', async () => {
  const { app, ui, page } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'none' })
  await page.getByTestId('newtab-mode-ai').click()
  await expect(page.getByTestId('newtab-ai-no-model')).toContainText('No model is set up yet.')
  await expect(page.getByTestId('newtab-ai-setup')).toHaveText('Connect a model in Settings → AI')

  await typeQuestion(page, 'Will this be lost?')
  await page.getByTestId('newtab-input').press('Enter')
  await expect(ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect(ui.getByTestId('chat-no-model')).toBeVisible()
  await expect(ui.getByTestId('chat-input')).toHaveValue('Will this be lost?')
  await expect.poll(() => focusedIn(ui)).toBe('chat-input')
  await expect(messages(ui)).toHaveCount(0)
  await expect(page.getByTestId('newtab-ai-note')).toHaveAttribute('data-outcome', 'no-model')
  await expect(page.getByTestId('newtab-ai-note')).toContainText('waiting in the AI sidebar')

  // A second question does not replace what the user typed in the sidebar meanwhile: it goes
  // on a new line after it.
  await ui.getByTestId('chat-input').fill('my own draft')
  await page.waitForTimeout(1100)
  await typeQuestion(page, 'second question')
  await page.getByTestId('newtab-input').press('Enter')
  await expect(page.getByTestId('newtab-input')).toHaveValue('')
  await expect(ui.getByTestId('chat-input')).toHaveValue('my own draft\nsecond question')
  await expect(messages(ui)).toHaveCount(0)

  // The page's link leads to Settings → AI.
  await page.getByTestId('newtab-ai-setup').click()
  const settings = await tabPage(app, 'dainamo://settings/ai')
  await expect(settings.getByTestId('settings-section-ai')).toBeVisible()
})

test('a private window asks its own chat, which says it is not saved', async () => {
  const { app, ui } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })
  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  let privatePage: Page | undefined
  await expect
    .poll(async () => {
      for (const candidate of app.windows()) {
        if (!candidate.url().startsWith(NEW_TAB)) continue
        if ((await candidate.getByTestId('private-newtab').count()) > 0) privatePage = candidate
      }
      return privatePage !== undefined
    })
    .toBe(true)
  if (privatePage === undefined) throw new Error('no private new-tab page')
  await setWindowsFocused(app, true)
  // Still no feature cards or customization there (D-050), but Ask AI (D-128).
  await expect(privatePage.getByTestId('feature-cards')).toHaveCount(0)
  await privatePage.getByTestId('newtab-mode-ai').click()
  await expect(privatePage.getByTestId('newtab-ai-destination')).toHaveText('Local · Fake Local')
  await typeQuestion(privatePage, 'private question')
  await privatePage.getByTestId('newtab-input').press('Enter')

  await expect(privateUi.getByTestId('ai-sidebar')).toBeVisible()
  await expect(answers(privateUi).last()).toContainText('fake-small heard: private question')
  await expect(privateUi.getByText('Private window: this chat is not saved.')).toBeVisible()
  // The regular window's chat is untouched, and the sidebar opened in the private window only:
  // the regular profile's setting is unchanged (D-128).
  expect(await chatLength(ui)).toBe(0)
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  expect(await ui.evaluate(async () => (await window.dainamo.sidebar.getState()).open)).toBe(false)
  // Closing it there closes it.
  await privateUi.getByTestId('ai-sidebar-close').click()
  await expect(privateUi.getByTestId('ai-sidebar')).toHaveCount(0)
  // P3-1: nothing of it reaches the profile's saved conversations.
  await launched?.close()
  launched = undefined
  expect(
    readProfile(profile, (db) => [
      db.prepare('SELECT COUNT(*) AS n FROM ai_conversations').get(),
      db.prepare('SELECT COUNT(*) AS n FROM ai_messages').get(),
    ]),
  ).toEqual([{ n: 0 }, { n: 0 }])
})

test('the page sends nothing until it shows where the question goes (D-129)', async () => {
  const { app, ui, page } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })

  // While main has not said which model answers, Enter sends nothing.
  await stubStatus(app, 'hang')
  await page.reload()
  await page.getByTestId('newtab-mode-ai').click()
  await expect(page.getByTestId('newtab-ai-checking')).toHaveText('Checking model…')
  await typeQuestion(page, 'too early')
  await page.getByTestId('newtab-input').press('Enter')
  await page.waitForTimeout(300)
  await expect(page.getByTestId('newtab-input')).toHaveValue('too early')
  await expect(page.getByTestId('newtab-ai-note')).toHaveCount(0)
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  expect(await chatLength(ui)).toBe(0)

  // If reading it fails, the page says so, sends nothing, and can try again.
  await stubStatus(app, 'fail')
  await page.reload()
  await page.getByTestId('newtab-mode-ai').click()
  await expect(page.getByTestId('newtab-ai-status-failed')).toBeVisible()
  await typeQuestion(page, 'still too early')
  await page.getByTestId('newtab-input').press('Enter')
  await page.waitForTimeout(300)
  await expect(page.getByTestId('newtab-input')).toHaveValue('still too early')
  expect(await chatLength(ui)).toBe(0)
  await stubStatus(app, 'restore')
  await page.getByTestId('newtab-ai-retry').click()
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText('Local · Fake Local')

  // The window's model changes after the page showed it: main sends nothing, and the page
  // shows the new destination and keeps the question.
  await ui.evaluate(async () => {
    const { conversationId } = await window.dainamo.chat.getState()
    await window.dainamo.chat.listModels()
    await window.dainamo.chat.selectModel(conversationId, 'fake-cloud', 'fake-large')
  })
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText('Local · Fake Local')
  await submitForm(page)
  await expect(page.getByTestId('newtab-ai-note')).toHaveAttribute('data-outcome', 'model-changed')
  await expect(page.getByTestId('newtab-ai-destination')).toHaveText('Sent to Fake Cloud')
  await expect(page.getByTestId('newtab-input')).toHaveValue('still too early')
  expect(await chatLength(ui)).toBe(0)
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)

  // Enter again sends it, to the model now shown.
  await page.getByTestId('newtab-input').press('Enter')
  await expect(answers(ui).last()).toContainText('fake-large heard: still too early')
})

test('a background new tab, or one in a window without the focus, cannot ask', async () => {
  const { app, ui, page } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://newtab/' }))
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  let front: Page | undefined
  await expect
    .poll(() => {
      front = app.windows().find((other) => other.url() === NEW_TAB && other !== page)
      return front !== undefined
    })
    .toBe(true)
  if (front === undefined) throw new Error('no second new-tab page')
  const askFrom = (from: Page) =>
    from.evaluate(async () => {
      const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
      const { model } = await bridge.newTab.getAiStatus()
      const expected =
        model === null ? null : { providerId: model.providerId, modelId: model.modelId }
      return bridge.newTab.askAi('sneaky', expected).then(
        ({ outcome }) => outcome,
        (error: unknown) => String(error),
      )
    })
  // The first new tab is in the background now.
  expect(await askFrom(page)).toContain('[forbidden]')
  // The active one, in a window main does not see focused.
  await setWindowsFocused(app, false)
  expect(await askFrom(front)).toContain('[forbidden]')
  expect(await chatLength(ui)).toBe(0)
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  // Focused again, it can.
  await setWindowsFocused(app, true)
  expect(await askFrom(front)).toBe('sent')
})

test('other internal pages cannot ask', async () => {
  const { app, ui } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })
  await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://history/' }))
  const history = await tabPage(app, 'dainamo://history/')
  const refused = await history.evaluate(async () => {
    const bridge = (window as unknown as { dainamo: InternalBridge }).dainamo
    const results = await Promise.allSettled([
      bridge.newTab.askAi('from history', null),
      bridge.newTab.getAiStatus(),
    ])
    return results.map((result) =>
      result.status === 'rejected' ? String(result.reason) : 'allowed',
    )
  })
  expect(refused).toEqual([
    expect.stringContaining('[forbidden]'),
    expect.stringContaining('[forbidden]'),
  ])
  await expect(ui.getByTestId('ai-sidebar')).toHaveCount(0)
  expect(await chatLength(ui)).toBe(0)
})

// The whole path with P2-1: an OpenAI-format fixture server set up in Settings → AI. The
// page names the remote destination before Enter; typing reaches no server; Enter sends one
// request with the question.

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`

const json = (value: unknown, status = 200): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
  status,
})

const completion = (text: string): FixtureReply => ({
  type: 'text/event-stream',
  body: [
    JSON.stringify({
      id: 'chatcmpl-e2e',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    }),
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

const withKey = (reply: FixtureReply) => (request: IncomingMessage) =>
  request.headers.authorization === `Bearer ${KEY}`
    ? reply
    : json({ error: { message: 'Incorrect API key provided' } }, 401)

test('with a remote provider, typing reaches no server and Enter sends one request', async () => {
  const openai = await FixtureServer.start({
    '/v1/models': withKey(json({ object: 'list', data: [{ id: 'gpt-e2e' }] })),
    '/v1/chat/completions': withKey(completion('Answer from the fixture.')),
  })
  try {
    const { app, ui, page } = await launch({
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_AI_ENDPOINTS: `openai=${openai.origin}/v1`,
    })
    await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://settings/ai' }))
    const settings = await tabPage(app, 'dainamo://settings/ai')
    await settings.getByTestId('ai-add-provider').click()
    await settings.getByTestId('ai-kind-openai').click()
    await settings.getByTestId('ai-add-key').fill(KEY)
    await settings.getByTestId('ai-add-submit').click()
    const card = settings.locator('[data-testid="ai-provider"][data-kind="openai"]')
    await card.getByTestId('ai-provider-test').click()
    await expect(card.getByTestId('ai-provider-test-result')).toHaveText('Connected: 1 model')
    await card.locator('[data-testid="ai-model"][data-model-id="gpt-e2e"]').click()
    await expect(settings.getByTestId('ai-default-model-text')).toContainText('gpt-e2e')

    // Back to the new-tab page (its status is read again when it becomes visible).
    await ui.getByTestId('tab').first().click()
    await page.getByTestId('newtab-mode-ai').click()
    await expect(page.getByTestId('newtab-ai-destination')).toHaveAttribute(
      'data-location',
      'remote',
    )
    await expect(page.getByTestId('newtab-ai-destination')).toHaveText(/^Sent to /)
    const before = openai.requests.length
    await typeQuestion(page, 'Where does this go?')
    await page.waitForTimeout(300)
    expect(openai.requests).toHaveLength(before)

    await page.getByTestId('newtab-input').press('Enter')
    await expect(answers(ui).last()).toContainText('Answer from the fixture.')
    const chats = openai.requests.filter((request) => request.path === '/v1/chat/completions')
    expect(chats).toHaveLength(1)
    await expect(ui.locator('[data-role="user"]')).toHaveText(['Where does this go?'])
    expect(openai.requests).toHaveLength(before + 1)
  } finally {
    await launched?.close().catch(() => undefined)
    launched = undefined
    await openai.stop()
  }
})

test("a question held by the sidebar's page text confirmation says to confirm there (D-134)", async () => {
  const site = await FixtureServer.start({
    '/article':
      '<!doctype html><title>Turbines</title><main><p>Wind turbines turn moving air into electricity, and the nacelle turns to face the wind.</p></main>',
  })
  try {
    const { app, ui } = await launch({ DAINAMO_E2E_FAKE_MODELS: 'local' })
    // Page text goes to the local model without asking.
    await visitIn(ui, site.url('/article'))
    await ui.getByTestId('ai-sidebar-toggle').click()
    await ui.getByTestId('chat-summarize-page').click()
    await expect(answers(ui)).toHaveCount(1)
    await expect(answers(ui).last()).toHaveAttribute('data-status', 'complete')
    // The window's chat moves to the remote model: the page text has not gone there yet.
    await ui.getByTestId('chat-model-picker').click()
    await ui.getByTestId('chat-model-option').filter({ hasText: 'Fake Large' }).click()
    await expect(ui.getByTestId('chat-destination')).toHaveText(/^Sent to /)

    await ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://newtab/' }))
    let front: Page | undefined
    await expect
      .poll(() => {
        front = app.windows().find((other) => other.url() === NEW_TAB)
        return front !== undefined
      })
      .toBe(true)
    if (front === undefined) throw new Error('no new-tab page')
    await expect(front.getByTestId('newtab')).toBeVisible()
    await front.getByTestId('newtab-mode-ai').click()
    await expect(front.getByTestId('newtab-ai-destination')).toContainText('Fake Cloud')
    await typeQuestion(front, 'And then?')
    await front.getByTestId('newtab-input').press('Enter')
    const note = front.getByTestId('newtab-ai-note')
    await expect(note).toHaveAttribute('data-outcome', 'needs-confirmation')
    await expect(note).toHaveText(/^Confirm in the AI sidebar/)
    await expect(front.getByTestId('newtab-input')).toHaveValue('')
    // The sidebar holds it in its card, not in the input; nothing went to the remote model.
    await expect(ui.getByTestId('chat-confirmation')).toBeVisible()
    await expect(ui.getByTestId('chat-input')).toHaveValue('')
    await expect(answers(ui)).toHaveCount(1)
  } finally {
    await site.stop()
  }
})
