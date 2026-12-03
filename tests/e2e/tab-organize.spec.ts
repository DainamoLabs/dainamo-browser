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
 * AI tab organization (P3-4, D-150 to D-154): "Organize Tabs with AI…" in the tab strip's
 * menu asks the default model for groups of the window's ungrouped tabs, the panel previews
 * them, and Apply makes them. Model servers are local fixtures: an OpenAI-compatible one on
 * loopback (local) and OpenAI redirected by D-114's DAINAMO_E2E_AI_ENDPOINTS (remote).
 * Assertions are on the bodies the model servers received. No internet.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`
const PAGE_TEXT = 'PAGE-TEXT-MARKER-6612'
const QUERY_SECRET = 'QUERY-SECRET-4410'
const FRAGMENT_SECRET = 'FRAGMENT-SECRET-9031'

const page = (title: string) =>
  `<!doctype html><title>${title}</title><p>${PAGE_TEXT} body of ${title}.</p>`

const PAGES: Record<string, FixtureReply> = {
  '/news': page('News Today'),
  '/shop': page('Shop Deals'),
  '/docs': page('Docs Guide'),
  '/mail': page('Mail Inbox'),
  // No <title>: Chromium shows the URL (query and fragment included) as the title.
  '/cb': '<!doctype html><p>Signed in.</p>',
}
const TITLES = ['News Today', 'Shop Deals', 'Docs Guide', 'Mail Inbox']
const PATHS = [
  `/news?session=${QUERY_SECRET}#${FRAGMENT_SECRET}`,
  '/shop',
  `/docs#${FRAGMENT_SECRET}`,
  `/mail?u=${QUERY_SECRET}`,
]

const json = (value: unknown): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
})

/** The model's answer as an OpenAI-style stream, in a few pieces. */
const completion = (content: string): FixtureReply => {
  const size = Math.max(1, Math.ceil(content.length / 3))
  const pieces: string[] = []
  for (let at = 0; at < content.length; at += size) pieces.push(content.slice(at, at + size))
  return {
    type: 'text/event-stream',
    body: [
      ...pieces.map((piece) =>
        JSON.stringify({
          id: 'chatcmpl-e2e',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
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
  }
}

const PROPOSAL = JSON.stringify({
  groups: [
    { name: 'Reading', color: 'blue', tabs: [1, 4] },
    // 99 was never offered: dropped.
    { name: 'Errands‮', color: 'green', tabs: [2, 3, 99] },
  ],
})

/** What the model servers answer next (changed per test). */
const answer = { value: PROPOSAL }

const modelRoutes = {
  '/v1/models': json({ object: 'list', data: [{ id: 'model-e2e' }] }),
  '/v1/chat/completions': () =>
    completion(`Here are the groups:\n\`\`\`json\n${answer.value}\n\`\`\``),
}

let profile: string
let pages: FixtureServer
let local: FixtureServer
let remote: FixtureServer
let launched: LaunchedApp | undefined
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  answer.value = PROPOSAL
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

/**
 * Start and apply need a focused window (D-129). In e2e the windows may not have the OS
 * focus, so tests set what main sees, as newtab-ai.spec.ts does.
 */
const setWindowsFocused = () =>
  app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => true
  })

/** Records native menus instead of showing them (Playwright cannot click them). */
const captureMenus = () =>
  app.evaluate(({ Menu }) => {
    const shown: Electron.Menu[] = []
    ;(globalThis as { __menus?: Electron.Menu[] }).__menus = shown
    Menu.prototype.popup = function popup(this: Electron.Menu) {
      shown.push(this)
    }
  })

const menuCount = () =>
  app.evaluate(() => (globalThis as { __menus?: Electron.Menu[] }).__menus?.length ?? 0)

/** Opens the tab strip's menu on the first tab; returns its items' ids and enabled states. */
const openTabMenu = async (target: Page) => {
  const before = await menuCount()
  await target.getByTestId('tab').first().click({ button: 'right' })
  await expect.poll(menuCount).toBe(before + 1)
  return app.evaluate(() => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    return (menu?.items ?? []).map((item) => [item.id, item.enabled, item.label] as const)
  })
}

/** Clicks "Organize Tabs with AI…" in the last menu shown, as the user would. */
const clickOrganize = () =>
  app.evaluate(() => {
    const menu = (globalThis as { __menus?: Electron.Menu[] }).__menus?.at(-1)
    const item = menu?.items.find((candidate) => candidate.id === 'organize-tabs')
    if (item === undefined) throw new Error('no Organize item')
    const click = item.click as () => void
    click()
  })

const organize = async (target: Page = ui) => {
  await openTabMenu(target)
  await clickOrganize()
  await expect(target.getByTestId('tab-organizer')).toBeVisible()
}

/** Launches with one provider set up (through Settings' bridge) as the default model. */
async function launch(where: 'local' | 'remote'): Promise<void> {
  launched = await launchApp({
    userDataDir: profile,
    env: {
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_AI_ENDPOINTS: `openai=${remote.origin}/v1`,
    },
  })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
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
  await setWindowsFocused()
  await captureMenus()
}

/** Shows the fixture pages in the window's tabs (the first in the active tab). */
async function openTabs(target: Page, paths: readonly string[] = PATHS): Promise<void> {
  const [first, ...rest] = paths
  if (first === undefined) return
  await visitIn(target, pages.url(first))
  for (const path of rest) {
    await target.evaluate(
      (url) => window.dainamo.tabs.create({ url, active: false }),
      pages.url(path),
    )
  }
  await expect
    .poll(async () => (await tabsState(target)).tabs.map((tab) => tab.title))
    .toEqual(TITLES.slice(0, paths.length))
}

const chatRequests = (server: FixtureServer) =>
  server.requests.filter((request) => request.path === '/v1/chat/completions')

const messagesOf = (request: RecordedRequest | undefined) => {
  if (request === undefined) throw new Error('no model request')
  return (JSON.parse(request.body) as { messages: { role: string; content: string }[] }).messages
}

/** Each group of the window: its name, colour and members' titles, in strip order. */
const groupsOf = async (target: Page = ui) => {
  const state = await tabsState(target)
  return state.groups.map((group) => ({
    name: group.name,
    color: group.color,
    titles: state.tabs.filter((tab) => tab.groupId === group.id).map((tab) => tab.title),
  }))
}

const activeTestId = (target: Page) =>
  target.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)

const consentCount = (table: 'ai_tab_list_consents' | 'ai_page_consents') =>
  readProfile(profile, (db) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get())

test('a local model: menu → preview → apply makes the groups; only titles and stripped addresses are sent', async () => {
  await launch('local')
  await openTabs(ui)
  // Opening the menu sends nothing: only the click does.
  const items = await openTabMenu(ui)
  expect(items).toContainEqual(['organize-tabs', true, 'Organize Tabs with AI…'])
  await expect(ui.getByTestId('tab-organizer')).toHaveCount(0)
  expect(chatRequests(local)).toHaveLength(0)

  await clickOrganize()
  const panel = ui.getByTestId('tab-organizer')
  await expect(panel).toHaveAttribute('data-status', 'proposal')
  expect(chatRequests(local)).toHaveLength(1)
  await expect(panel.getByTestId('tab-organizer-destination')).toHaveText(
    'model-e2e · Local · Desk Model',
  )

  // What the model received: fixed instructions, and the tab list framed as untrusted data.
  const [system, user, ...more] = messagesOf(chatRequests(local)[0])
  expect(more).toEqual([])
  expect(system?.role).toBe('system')
  expect(system?.content).toContain("You sort a web browser's open tabs")
  expect(system?.content).not.toContain('News Today')
  expect(user?.role).toBe('user')
  const content = user?.content ?? ''
  const begin = /^<<<BEGIN UNTRUSTED DATA ([A-Za-z0-9]{16,64})>>>$/m.exec(content)
  expect(begin).not.toBeNull()
  const boundary = begin?.[1] ?? ''
  const inside = content.slice(
    content.indexOf(begin?.[0] ?? ''),
    content.indexOf(`<<<END UNTRUSTED DATA ${boundary}>>>`),
  )
  const host = new URL(pages.origin).host
  // Exactly the four numbered lines (short numbers, never tab ids), nothing else.
  expect(inside).toBe(
    [
      begin?.[0] ?? '',
      'Source: Titles and addresses of open browser tabs',
      `1. News Today — ${host}/news`,
      `2. Shop Deals — ${host}/shop`,
      `3. Docs Guide — ${host}/docs`,
      `4. Mail Inbox — ${host}/mail`,
      '',
    ].join('\n'),
  )
  const body = chatRequests(local)[0]?.body ?? ''
  for (const secret of [PAGE_TEXT, QUERY_SECRET, FRAGMENT_SECRET, 'http://']) {
    expect(body).not.toContain(secret)
  }

  // The preview: two groups (the unknown number dropped, the name cleaned).
  const groups = panel.getByTestId('tab-organizer-group')
  await expect(groups).toHaveCount(2)
  await expect(groups.nth(0).getByTestId('tab-organizer-tab-title')).toHaveText([
    'News Today',
    'Mail Inbox',
  ])
  await expect(groups.nth(1).getByTestId('tab-organizer-group-name')).toHaveValue('Errands')
  await expect(groups.nth(1).getByTestId('tab-organizer-tab-title')).toHaveText([
    'Shop Deals',
    'Docs Guide',
  ])
  // Nothing changed yet.
  expect(await groupsOf()).toEqual([])

  // Rename the first, leave a tab out of the second, then Apply.
  await groups.nth(0).getByTestId('tab-organizer-group-name').fill('Daily')
  await groups.nth(1).getByTestId('tab-organizer-tab-include').nth(1).uncheck()
  await expect(panel.getByTestId('tab-organizer-apply')).toHaveText('Apply 2 groups (3 tabs)')
  await panel.getByTestId('tab-organizer-apply').click()
  await expect(panel).toHaveCount(0)
  await expect.poll(groupsOf).toEqual([
    { name: 'Daily', color: 'blue', titles: ['News Today', 'Mail Inbox'] },
    { name: 'Errands', color: 'green', titles: ['Shop Deals'] },
  ])
  // The model was asked once.
  expect(chatRequests(local)).toHaveLength(1)
})

test("a page without a title never sends its URL's query or fragment as the title (H1)", async () => {
  await launch('local')
  await visitIn(ui, pages.url('/news'))
  const callback = pages.url('/cb?code=secret#tok')
  await ui.evaluate((url) => window.dainamo.tabs.create({ url, active: false }), callback)
  await expect
    .poll(async () =>
      (await tabsState(ui)).tabs.map((tab) => ({ url: tab.url, loading: tab.isLoading })),
    )
    .toEqual([
      { url: pages.url('/news'), loading: false },
      { url: callback, loading: false },
    ])
  await organize()
  await expect(ui.getByTestId('tab-organizer')).toHaveAttribute('data-status', 'proposal')
  const body = chatRequests(local)[0]?.body ?? ''
  const host = new URL(pages.origin).host
  expect(messagesOf(chatRequests(local)[0])[1]?.content).toContain(
    `1. News Today — ${host}/news\n2. (no title) — ${host}/cb`,
  )
  expect(body).not.toContain('secret')
  expect(body).not.toContain('tok')
})

test('invalid model output applies nothing; a tab closed meanwhile is skipped', async () => {
  await launch('local')
  await openTabs(ui)
  answer.value = 'I would put the news and mail together. {"groups": "news"}'
  await organize()
  const panel = ui.getByTestId('tab-organizer')
  await expect(panel).toHaveAttribute('data-status', 'error')
  await expect(panel.getByTestId('tab-organizer-message')).toHaveText(
    'model-e2e did not answer with groups Dainamo could read.',
  )
  expect(await groupsOf()).toEqual([])
  await panel.getByTestId('tab-organizer-dismiss').click()
  await expect(panel).toHaveCount(0)

  // A good answer, then the first tab closes before Apply: the rest is grouped.
  answer.value = PROPOSAL
  await organize()
  await expect(panel).toHaveAttribute('data-status', 'proposal')
  const news = (await tabsState(ui)).tabs.find((tab) => tab.title === 'News Today')
  if (news === undefined) throw new Error('no news tab')
  await ui.evaluate((id) => window.dainamo.tabs.close(id), news.id)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(3)
  await panel.getByTestId('tab-organizer-apply').click()
  await expect(panel).toHaveAttribute('data-status', 'applied')
  await expect(panel.getByTestId('tab-organizer-message')).toHaveText('Made 2 groups with 3 tabs.')
  await expect.poll(groupsOf).toEqual([
    // In strip order: Mail Inbox is the last tab.
    { name: 'Errands', color: 'green', titles: ['Shop Deals', 'Docs Guide'] },
    { name: 'Reading', color: 'blue', titles: ['Mail Inbox'] },
  ])
  // Esc closes the panel.
  await panel.getByTestId('tab-organizer-dismiss').focus()
  await ui.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('a remote model asks first, naming the provider; "Don\'t ask again" is kept, never from a private window', async () => {
  await launch('remote')
  await openTabs(ui, PATHS.slice(0, 3))
  await organize()
  const panel = ui.getByTestId('tab-organizer')
  await expect(panel).toHaveAttribute('data-status', 'confirm')
  await expect(panel.getByTestId('tab-organizer-question')).toHaveText(
    'Send the titles and addresses of 3 tabs to Cloud AI?',
  )
  await expect(panel.getByTestId('tab-organizer-send')).toHaveText('Send to Cloud AI')
  // Cancel has the focus: an Enter meant for something else never sends.
  await expect.poll(() => activeTestId(ui)).toBe('tab-organizer-cancel')
  expect(chatRequests(remote)).toHaveLength(0)
  await ui.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  expect(chatRequests(remote)).toHaveLength(0)

  // Again; "Don't ask again", then Send.
  await organize()
  await panel.getByTestId('tab-organizer-remember').check()
  await panel.getByTestId('tab-organizer-send').click()
  await expect(panel).toHaveAttribute('data-status', 'proposal')
  expect(chatRequests(remote)).toHaveLength(1)
  expect(chatRequests(remote)[0]?.headers.authorization).toBe(`Bearer ${KEY}`)
  expect(
    readProfile(profile, (db) =>
      db
        .prepare('SELECT origin FROM ai_tab_list_consents')
        .all()
        .map((row) => row.origin),
    ),
  ).toEqual([remote.origin])
  // Page text keeps its own choice (D-122).
  expect(consentCount('ai_page_consents')).toEqual({ n: 0 })
  await panel.getByTestId('tab-organizer-cancel').click()
  await expect(panel).toHaveCount(0)

  // Honoured: the next one goes without asking.
  await organize()
  await expect(panel).toHaveAttribute('data-status', 'proposal')
  expect(chatRequests(remote)).toHaveLength(2)
  await panel.getByTestId('tab-organizer-cancel').click()

  // A private window always asks, offers no "Don't ask again" and stores nothing.
  const known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await expect(privateUi.getByTestId('tab')).toHaveCount(1)
  await setWindowsFocused()
  await openTabs(privateUi, PATHS.slice(0, 2))
  await organize(privateUi)
  const privatePanel = privateUi.getByTestId('tab-organizer')
  await expect(privatePanel).toHaveAttribute('data-status', 'confirm')
  await expect(privatePanel.getByTestId('tab-organizer-question')).toHaveText(
    'Send the titles and addresses of 2 tabs to Cloud AI?',
  )
  await expect(privatePanel.getByTestId('tab-organizer-remember')).toHaveCount(0)
  await expect(privatePanel.getByTestId('tab-organizer-private')).toBeVisible()
  // The regular window's panel is its own.
  await expect(panel).toHaveCount(0)
  expect(chatRequests(remote)).toHaveLength(2)
  await privatePanel.getByTestId('tab-organizer-send').click()
  await expect(privatePanel).toHaveAttribute('data-status', 'proposal')
  expect(chatRequests(remote)).toHaveLength(3)
  expect(consentCount('ai_tab_list_consents')).toEqual({ n: 1 })
  // Only the private window's tabs were sent.
  const privateList = messagesOf(chatRequests(remote)[2])[1]?.content ?? ''
  expect(privateList).toContain('2. Shop Deals')
  expect(privateList).not.toContain('Docs Guide')
  await privatePanel.getByTestId('tab-organizer-apply').click()
  await expect.poll(() => groupsOf(privateUi)).toHaveLength(2)
  expect(await groupsOf()).toEqual([])

  // Settings shows the choice; "Ask again" forgets it.
  await visitIn(ui, 'dainamo://settings/ai')
  const settings = await tabPage(app, 'dainamo://settings/ai')
  const provider = settings.locator('[data-testid="ai-provider"][data-kind="openai"]')
  const expand = provider.getByTestId('ai-provider-expand')
  if ((await expand.getAttribute('aria-expanded')) !== 'true') await expand.click()
  await expect(provider.getByTestId('ai-provider-tab-lists')).toBeVisible()
  await provider.getByTestId('ai-provider-tab-lists-reset').click()
  await expect(provider.getByTestId('ai-provider-tab-lists')).toHaveCount(0)
  expect(consentCount('ai_tab_list_consents')).toEqual({ n: 0 })
})

test('without a model the panel links to Settings → AI and nothing is sent', async () => {
  launched = await launchApp({ userDataDir: profile })
  app = launched.app
  ui = await browserUi(app)
  await setWindowsFocused()
  await captureMenus()
  await openTabs(ui, PATHS.slice(0, 2))
  await organize()
  const panel = ui.getByTestId('tab-organizer')
  await expect(panel).toHaveAttribute('data-status', 'no-model')
  await panel.getByTestId('tab-organizer-settings').click()
  await expect(panel).toHaveCount(0)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toContain('dainamo://settings/ai')
  expect(chatRequests(local)).toHaveLength(0)
  expect(chatRequests(remote)).toHaveLength(0)
})
