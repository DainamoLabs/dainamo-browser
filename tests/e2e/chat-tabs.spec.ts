import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply, type RecordedRequest } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { tabsState } from './support/tabs'
import { browserUis, newBrowserUi, readProfile, visitIn } from './support/windows'

/**
 * Several tabs and the tab list as chat context (P3-2): "Add tabs", "My open tabs", per-tab
 * chips and staleness, the remote confirmation (D-122, D-143), unloaded tabs and saved
 * conversations. Fixture pages and fixture model servers only (a local OpenAI-compatible one
 * on loopback, and OpenAI redirected by D-114's DAINAMO_E2E_AI_ENDPOINTS, which counts as
 * remote). Assertions are on the bodies the model servers received. No internet.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`
const MARK = { alpha: 'ALPHA-MARKER-4417', beta: 'BETA-MARKER-9023', gamma: 'GAMMA-MARKER-3381' }
/** In the gamma tab's address only: never in a tab list. */
const QUERY_SECRET = 'TABLIST-QUERY-SECRET-61'

const page = (name: string, marker: string) =>
  `<!doctype html><title>${name} Page</title><main><h1>${name}</h1><p>${marker} The ${name} page talks about wind turbines and how their blades turn.</p></main>`

const PAGES: Record<string, FixtureReply> = {
  '/alpha': page('Alpha', MARK.alpha),
  '/beta': page('Beta', MARK.beta),
  '/gamma': page('Gamma', MARK.gamma),
  '/moved': page('Moved', 'MOVED-MARKER'),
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

const modelRoutes = {
  '/v1/models': json({ object: 'list', data: [{ id: 'model-e2e' }] }),
  '/v1/chat/completions': completion(['Both ', 'pages.']),
}

let profile: string
let pages: FixtureServer
let local: FixtureServer
let remote: FixtureServer
let launched: LaunchedApp | undefined
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  profile = await createProfileDir()
  pages = await FixtureServer.start(PAGES)
  local = await FixtureServer.start(modelRoutes)
  remote = await FixtureServer.start(modelRoutes)
})

test.afterEach(async () => {
  await launched?.close().catch(() => undefined)
  launched = undefined
  await Promise.all([pages.stop(), local.stop(), remote.stop()])
  await rm(profile, { recursive: true, force: true })
})

async function start(): Promise<void> {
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

/** Launches with one provider set up (through Settings' bridge) as the default model. */
async function launch(where: 'local' | 'remote'): Promise<void> {
  await start()
  await visitIn(ui, 'dainamo://settings/ai')
  const settings = await tabPage(app, 'dainamo://settings/ai')
  const added = await settings.evaluate(
    async ({ where, key, baseUrl }) => {
      const { ai } = (window as unknown as { dainamo: InternalBridge }).dainamo
      const result =
        where === 'local'
          ? await ai.addProvider({
              kind: 'openai-compatible',
              name: 'Desk Model',
              baseUrl,
              allowPrivateHttp: false,
            })
          : await ai.addProvider({ kind: 'openai', name: 'Cloud AI', allowPrivateHttp: false })
      if (result.outcome !== 'added') return result.outcome
      if (where === 'remote') await ai.setKey(result.provider.id, key)
      await ai.setDefaultModel({ providerId: result.provider.id, modelId: 'model-e2e' })
      return result.provider.location
    },
    { where, key: KEY, baseUrl: `${local.origin}/v1` },
  )
  expect(added).toBe(where)
}

/** Quits the app (as the user does): what windows show is written on the way out. */
async function quit(): Promise<void> {
  const running = launched
  launched = undefined
  await running?.close()
}

/**
 * Opens alpha (in the first tab), beta and gamma (with a query string), gamma active, and
 * waits for them to load.
 */
async function openTabs(target: Page = ui): Promise<void> {
  await visitIn(target, pages.url('/alpha'))
  for (const url of [pages.url('/beta'), `${pages.url('/gamma')}?token=${QUERY_SECRET}#frag`]) {
    await target.evaluate(
      (address) => window.dainamo.tabs.create({ url: address, active: true }),
      url,
    )
  }
  await expect
    .poll(async () => {
      const { tabs } = await tabsState(target)
      return tabs.filter((tab) => !tab.isLoading && tab.title.endsWith(' Page')).length
    })
    .toBe(3)
}

const chatRequests = (server: FixtureServer) =>
  server.requests.filter((request) => request.path === '/v1/chat/completions')

interface SentMessage {
  readonly role: string
  readonly content: string
}

const messagesOf = (request: RecordedRequest | undefined): SentMessage[] => {
  if (request === undefined) throw new Error('no chat request')
  return (JSON.parse(request.body) as { messages: SentMessage[] }).messages
}

/** The framed blocks of a user message (one per page or tab list), and the text after them. */
const blocksOf = (content: string) => {
  const begin = /^<<<BEGIN UNTRUSTED DATA ([A-Za-z0-9]{16,64})>>>$/m.exec(content)
  if (begin === null) throw new Error('no untrusted block')
  const end = `<<<END UNTRUSTED DATA ${begin[1] ?? ''}>>>`
  const blocks = content
    .split(end)
    .slice(0, -1)
    .map((part) => part.slice(part.indexOf(begin[0])))
  return { blocks, after: content.slice(content.lastIndexOf(end) + end.length).trim() }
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

const waitForAnswer = async (target: Page, count: number) => {
  await expect(answers(target)).toHaveCount(count)
  await expect(answers(target).last()).toHaveAttribute('data-status', 'complete')
}

const send = async (text: string, target: Page = ui) => {
  await target.getByTestId('chat-input').fill(text)
  await target.getByTestId('chat-input').press('Enter')
}

const choice = (target: Page, title: string) =>
  target.getByTestId('chat-tab-choice').filter({ hasText: title })

/** Picks tabs by title in "Add tabs" and attaches them. */
const addTabs = async (titles: readonly string[], target: Page = ui) => {
  await target.getByTestId('chat-add-tabs').click()
  const picker = target.getByTestId('chat-tab-picker')
  await expect(picker.getByTestId('chat-tab-choices')).toBeVisible()
  for (const title of titles)
    await choice(target, title).getByTestId('chat-tab-choice-check').check()
  await picker.getByTestId('chat-tab-picker-attach').click()
  await expect(picker).toHaveCount(0)
}

const chips = (target: Page = ui) => target.getByTestId('chat-attachment')

test('two chosen tabs go framed, one block each; a third tab and a stale chip never go', async () => {
  await launch('local')
  await openTabs()
  await openSidebar()
  await ui.getByTestId('chat-add-tabs').click()
  const picker = ui.getByTestId('chat-tab-picker')
  // This window's tabs, and nothing read yet; Dainamo's own pages say why they cannot be used.
  await expect(ui.getByTestId('chat-tab-choice')).toHaveCount(3)
  await expect(choice(ui, 'Gamma Page')).toContainText('this tab')
  await expect(ui.getByTestId('chat-tab-picker-count')).toHaveText('0 of up to 8 tabs chosen')
  // Keyboard: the first checkbox has the focus; Space checks it.
  await expect(choice(ui, 'Alpha Page').getByTestId('chat-tab-choice-check')).toBeFocused()
  await ui.keyboard.press('Space')
  await choice(ui, 'Beta Page').getByTestId('chat-tab-choice-check').check()
  await expect(ui.getByTestId('chat-tab-picker-count')).toHaveText('2 of up to 8 tabs chosen')
  await picker.getByTestId('chat-tab-picker-attach').click()
  await expect(picker).toHaveCount(0)
  await expect(chips()).toHaveCount(2)
  await expect(chips().nth(0).getByTestId('chat-attachment-title')).toContainText('Alpha Page')
  await expect(chips().nth(1).getByTestId('chat-attachment-title')).toContainText('Beta Page')
  expect(chatRequests(local)).toHaveLength(0)

  await send('Compare these')
  await waitForAnswer(ui, 1)
  const [system, user] = messagesOf(chatRequests(local)[0])
  expect(system?.content).not.toContain(MARK.alpha)
  const { blocks, after } = blocksOf(user?.content ?? '')
  expect(blocks).toHaveLength(2)
  expect(blocks[0]).toContain(MARK.alpha)
  expect(blocks[0]).toContain(`Source: ${pages.url('/alpha')}`)
  expect(blocks[1]).toContain(MARK.beta)
  expect(after).toBe('Compare these')
  expect(user?.content).not.toContain(MARK.gamma)
  await expect(ui.getByTestId('chat-message-attachment')).toHaveCount(2)
  await expect(chips()).toHaveCount(0)

  // A chip goes stale when its tab moves on, even in the background: nothing is sent.
  await addTabs(['Alpha Page', 'Beta Page'])
  const beta = (await tabsState(ui)).tabs.find((tab) => tab.url === pages.url('/beta'))
  if (beta === undefined) throw new Error('no beta tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    beta.id,
    pages.url('/moved'),
  ] as const)
  await expect(chips().nth(1)).toHaveAttribute('data-stale', 'true')
  await expect(chips().nth(0)).toHaveAttribute('data-stale', 'false')
  await send('Again')
  await expect(ui.getByTestId('chat-notice')).toContainText('An attached page changed')
  expect(chatRequests(local)).toHaveLength(1)
  // Removed, the rest goes; the moved tab's new page never does.
  await chips().nth(1).getByTestId('chat-attachment-remove').click()
  await send('Again')
  await waitForAnswer(ui, 2)
  const second = messagesOf(chatRequests(local)[1]).at(-1)?.content ?? ''
  expect(blocksOf(second).blocks).toHaveLength(1)
  expect(second).toContain(MARK.alpha)
  expect(second).not.toContain('MOVED-MARKER')
  expect(second).not.toContain(MARK.beta)
})

test('"My open tabs" sends titles and stripped addresses only; the chat is kept after a relaunch', async () => {
  await launch('local')
  await openTabs()
  await openSidebar()
  await ui.getByTestId('chat-attach-tab-list').click()
  const list = ui.getByTestId('chat-tab-list')
  await expect(list.getByTestId('chat-tab-list-size')).toContainText('3 tabs')
  await list.getByTestId('chat-tab-list-toggle').click()
  const host = new URL(pages.origin).host
  await expect(list.getByTestId('chat-tab-list-address')).toHaveText([
    ` — ${host}/alpha`,
    ` — ${host}/beta`,
    ` — ${host}/gamma`,
  ])
  await expect(list).not.toContainText(QUERY_SECRET)
  await addTabs(['Alpha Page', 'Beta Page'])
  await send('Which tab is about turbines?')
  await waitForAnswer(ui, 1)
  const content = messagesOf(chatRequests(local)[0]).at(-1)?.content ?? ''
  const { blocks } = blocksOf(content)
  expect(blocks).toHaveLength(3)
  const tabList = blocks.find((block) =>
    block.includes('Titles and addresses of open browser tabs'),
  )
  expect(tabList).toContain(`Gamma Page — ${host}/gamma`)
  expect(tabList).not.toContain(MARK.gamma)
  expect(content).not.toContain(QUERY_SECRET)
  expect(content).not.toContain('frag')
  expect(content).not.toContain('token')

  // Saved with the question: reopened after a relaunch, it shows both pages and the list.
  await quit()
  await start()
  await openSidebar()
  await ui.getByTestId('chat-history-toggle').click()
  await ui.getByTestId('chat-history-item').first().getByTestId('chat-history-open').click()
  await expect(ui.getByTestId('chat-message-attachment')).toHaveCount(2)
  await expect(ui.getByTestId('chat-message-tab-list')).toHaveCount(1)
  await expect(ui.getByTestId('chat-message-tab-list')).toContainText('3 tabs')
  expect(
    readProfile(profile, (db) =>
      db
        .prepare("SELECT data FROM ai_messages WHERE role = 'user'")
        .all()
        .map((row) => String(row.data).includes(QUERY_SECRET)),
    ),
  ).toEqual([false])
})

test('an unloaded tab is not loaded until "Load and attach"', async () => {
  await launch('local')
  await openTabs()
  // Low memory and a while later: the least recently used tab (alpha) is discarded.
  await app.evaluate(() => {
    process.getSystemMemoryInfo = () => ({
      total: 16 * 1024 * 1024,
      free: 100 * 1024,
      available: 100 * 1024,
      fileBacked: 0,
      purgeable: 0,
      swapTotal: 0,
      swapFree: 0,
    })
  })
  const discarded = await app.evaluate(() => {
    const hook = (globalThis as { __dainamoTabDiscarder?: { check(at?: number): Promise<number> } })
      .__dainamoTabDiscarder
    if (hook === undefined) throw new Error('no discard hook')
    return hook.check(Date.now() + 11 * 60_000)
  })
  expect(discarded).toBe(1)
  const alphaUrl = pages.url('/alpha')
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((tab) => tab.url === alphaUrl)?.isDiscarded)
    .toBe(true)
  const loads = () => pages.requests.filter((request) => request.path === '/alpha').length
  const before = loads()
  const hasContents = () =>
    app.evaluate(
      ({ webContents }, url) => webContents.getAllWebContents().some((c) => c.getURL() === url),
      alphaUrl,
    )
  expect(await hasContents()).toBe(false)

  await openSidebar()
  await ui.getByTestId('chat-add-tabs').click()
  const alpha = choice(ui, 'Alpha Page')
  await expect(alpha).toHaveAttribute('data-unloaded', 'true')
  await expect(alpha.getByTestId('chat-tab-choice-check')).toBeDisabled()
  await expect(alpha.getByTestId('chat-tab-choice-why')).toContainText('loads only if you ask')
  // Listing and opening the picker loaded nothing.
  expect(loads()).toBe(before)
  expect(await hasContents()).toBe(false)

  await alpha.getByTestId('chat-tab-load').click()
  await expect(ui.getByTestId('chat-tab-picker')).toHaveCount(0)
  await expect(chips()).toHaveCount(1)
  await expect(chips().first().getByTestId('chat-attachment-title')).toContainText('Alpha Page')
  expect(await hasContents()).toBe(true)
  // Loaded in the background: the user's tab stays where it was.
  const state = await tabsState(ui)
  expect(state.tabs.find((tab) => tab.id === state.activeTabId)?.url).toContain('/gamma')
  await send('What is it?')
  await waitForAnswer(ui, 1)
  expect(messagesOf(chatRequests(local)[0]).at(-1)?.content).toContain(MARK.alpha)
})

test('a remote provider gets one card listing the pages and the tab list; choices are per kind', async () => {
  await launch('remote')
  await openTabs()

  // A private window first: its picker lists only its own tabs, and its card stores nothing.
  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  await visitIn(privateUi, pages.url('/moved'))
  await openSidebar(privateUi)
  await privateUi.getByTestId('chat-add-tabs').click()
  await expect(privateUi.getByTestId('chat-tab-choice')).toHaveCount(1)
  await expect(privateUi.getByTestId('chat-tab-choices')).toContainText('Moved Page')
  await expect(privateUi.getByTestId('chat-tab-choices')).not.toContainText('Alpha Page')
  await privateUi.getByTestId('chat-tab-choice-check').check()
  await privateUi.getByTestId('chat-tab-picker-attach').click()
  await privateUi.getByTestId('chat-attach-tab-list').click()
  await send('Private question', privateUi)
  const privateCard = privateUi.getByTestId('chat-confirmation')
  await expect(privateCard.getByTestId('chat-confirmation-question')).toHaveText(
    'Send these to Cloud AI?',
  )
  await expect(privateCard.getByTestId('chat-confirmation-remember')).toHaveCount(0)
  await expect(privateCard.getByTestId('chat-confirmation-private')).toBeVisible()
  await privateCard.getByTestId('chat-confirmation-send').click()
  await waitForAnswer(privateUi, 1)
  expect(chatRequests(remote)).toHaveLength(1)
  // Neither choice is stored from a private window.
  const consents = () =>
    readProfile(profile, (db) => ({
      page: db.prepare('SELECT COUNT(*) AS n FROM ai_page_consents').get()?.n,
      tabs: db
        .prepare('SELECT origin FROM ai_tab_list_consents')
        .all()
        .map((row) => row.origin),
    }))
  expect(consents()).toEqual({ page: 0, tabs: [] })

  // The regular window asks, for both kinds, naming the provider and everything going.
  await openSidebar()
  await addTabs(['Alpha Page', 'Beta Page'])
  await ui.getByTestId('chat-attach-tab-list').click()
  await send('Compare')
  const card = ui.getByTestId('chat-confirmation')
  await expect(card.getByTestId('chat-confirmation-question')).toHaveText('Send these to Cloud AI?')
  await expect(card.getByTestId('chat-confirmation-page')).toHaveCount(2)
  await expect(card.getByTestId('chat-confirmation-page').first()).toContainText('Alpha Page')
  await expect(card.getByTestId('chat-confirmation-tabs')).toContainText('3 tabs')
  await expect(card).toContainText('Don’t ask again for Cloud AI (page text and tab lists)')
  await expect(card.getByTestId('chat-confirmation-cancel')).toBeFocused()
  expect(chatRequests(remote)).toHaveLength(1)
  await card.getByTestId('chat-confirmation-remember').check()
  await card.getByTestId('chat-confirmation-send').click()
  await waitForAnswer(ui, 1)
  expect(chatRequests(remote)).toHaveLength(2)
  // Each kind is stored on its own; the tab-list choice is P3-4's (D-152), shared with it.
  expect(consents()).toEqual({ page: 1, tabs: [remote.origin] })

  // "Don't ask again" is honoured for both kinds, in a new chat too.
  await ui.getByTestId('chat-new').click()
  await addTabs(['Gamma Page'])
  await ui.getByTestId('chat-attach-tab-list').click()
  await send('And now?')
  await waitForAnswer(ui, 1)
  await expect(card).toHaveCount(0)
  expect(chatRequests(remote)).toHaveLength(3)

  // The private window still asks.
  await privateUi.getByTestId('chat-new').click()
  await privateUi.getByTestId('chat-attach-tab-list').click()
  await send('Private again', privateUi)
  await expect(privateCard).toBeVisible()
  await expect(privateCard.getByTestId('chat-confirmation-question')).toHaveText(
    'Send the titles and addresses of 1 tab to Cloud AI?',
  )
  expect(chatRequests(remote)).toHaveLength(3)
})

test('the card names a tab list sent earlier when one page follows to a remote provider', async () => {
  await launch('local')
  // A second provider, remote, not the default.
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
    return result.provider.location
  }, KEY)
  expect(added).toBe('remote')
  await openTabs()
  await openSidebar()
  // The tab list goes to the local model: no question.
  await ui.getByTestId('chat-attach-tab-list').click()
  await send('Which tab is about turbines?')
  await waitForAnswer(ui, 1)
  expect(chatRequests(local)).toHaveLength(1)

  // Switched to the remote model, one page: the card lists the page and the earlier tab list.
  await ui.getByTestId('chat-model-picker').click()
  await ui.getByTestId('chat-model-option').filter({ hasText: 'Cloud AI' }).click()
  await addTabs(['Alpha Page'])
  await send('And this one?')
  const card = ui.getByTestId('chat-confirmation')
  await expect(card.getByTestId('chat-confirmation-question')).toHaveText('Send these to Cloud AI?')
  await expect(card.getByTestId('chat-confirmation-page')).toHaveCount(1)
  await expect(card.getByTestId('chat-confirmation-earlier')).toHaveText(
    'Tab lists from earlier in this chat',
  )
  await expect(card).toContainText('Don’t ask again for Cloud AI (page text and tab lists)')
  expect(chatRequests(remote)).toHaveLength(0)
  await card.getByTestId('chat-confirmation-send').click()
  await waitForAnswer(ui, 2)
  const sent = messagesOf(chatRequests(remote)[0])
    .filter((message) => message.role === 'user')
    .map((message) => message.content)
    .join('\n')
  expect(sent).toContain(`Gamma Page — ${new URL(pages.origin).host}/gamma`)
  expect(sent).toContain(MARK.alpha)
})
