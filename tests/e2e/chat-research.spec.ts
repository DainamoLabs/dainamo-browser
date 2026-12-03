import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import type { InternalBridge } from '../../src/shared/bridge/internal-bridge'
import { FixtureServer, type FixtureReply, type RecordedRequest } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { tabPage } from './support/pages'
import { tabsState } from './support/tabs'
import { visitIn } from './support/windows'

/**
 * Research across pages (P3-3): numbered citations bound to the tabs that were read, the
 * sources list, unknown numbers as text, quote checks, one request per page when the pages
 * do not fit (forced by DAINAMO_E2E_RESEARCH_BUDGET), cancel, the one remote confirmation,
 * and citations kept after a relaunch. Fixture pages and fixture model servers scripted per
 * request (by its body); assertions are on the bodies they received. No internet.
 */

const KEY = `sk-e2e-${randomBytes(12).toString('hex')}WXYZ`
const MARK = { alpha: 'ALPHA-MARKER-5521', beta: 'BETA-MARKER-7310', gamma: 'GAMMA-MARKER-1846' }
const MARKS = [MARK.alpha, MARK.beta, MARK.gamma]

const page = (name: string, marker: string) =>
  `<!doctype html><title>${name} Page</title><main><h1>${name}</h1><p>${marker} The ${name} page talks about wind turbines and how their blades turn.</p></main>`

const PAGES: Record<string, FixtureReply> = {
  '/alpha': page('Alpha', MARK.alpha),
  '/beta': page('Beta', MARK.beta),
  '/gamma': page('Gamma', MARK.gamma),
  '/moved': page('Moved', 'MOVED-MARKER'),
}

/** Fits all three pages (about 95 characters each) in no request: one per page. */
const PER_PAGE_BUDGET = '200'

const json = (value: unknown): FixtureReply => ({
  body: JSON.stringify(value),
  type: 'application/json',
})

const completion = (pieces: readonly string[], delayMs = 0): FixtureReply => ({
  type: 'text/event-stream',
  delayMs,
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

interface SentMessage {
  readonly role: string
  readonly content: string
}

const messagesOf = (request: RecordedRequest | undefined): SentMessage[] => {
  if (request === undefined) throw new Error('no chat request')
  return (JSON.parse(request.body) as { messages: SentMessage[] }).messages
}

/** The answer with every kind of citation: valid, listed, unknown, a real and a made-up quote. */
const ANSWER =
  'Turbines: "talks about wind turbines" [1]. Beta and Gamma agree [2, 3]. ' +
  'A ninth source [9].\n\n"blades are purple" [2]'

/** How the fixture model servers answer: scripted per request, from its body. */
const script = { stepDelayMs: 0 }

function reply(body: string): FixtureReply {
  const messages = (JSON.parse(body) as { messages: SentMessage[] }).messages
  const system = messages[0]?.content ?? ''
  const user = messages.at(-1)?.content ?? ''
  const step = /Write your notes on source \[(\d)\]\./.exec(user)
  if (system.startsWith('You are taking notes') && step !== null) {
    return completion(
      [`Notes on source ${step[1] ?? '?'}: it talks about turbines.`],
      script.stepDelayMs,
    )
  }
  if (system.includes('Research mode')) {
    return user.includes('Notes an earlier request took')
      ? completion(['From the notes [1] [2] [3].'])
      : completion([ANSWER.slice(0, 40), ANSWER.slice(40)])
  }
  return completion(['Plain ', 'answer.'])
}

const modelRoutes = {
  '/v1/models': json({ object: 'list', data: [{ id: 'model-e2e' }] }),
  '/v1/chat/completions': { withBody: reply },
}

let profile: string
let pages: FixtureServer
let local: FixtureServer
let remote: FixtureServer
let launched: LaunchedApp | undefined
let app: ElectronApplication
let ui: Page

test.beforeEach(async () => {
  script.stepDelayMs = 0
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

async function start(env: Readonly<Record<string, string>> = {}): Promise<void> {
  launched = await launchApp({
    userDataDir: profile,
    env: {
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_AI_ENDPOINTS: `openai=${remote.origin}/v1`,
      ...env,
    },
  })
  app = launched.app
  ui = await browserUi(app)
  await expect(ui.getByTestId('tab').first()).toBeVisible()
}

/** Launches with one provider set up (through Settings' bridge) as the default model. */
async function launch(
  where: 'local' | 'remote',
  env: Readonly<Record<string, string>> = {},
): Promise<void> {
  await start(env)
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

/** Opens alpha (in the first tab), beta and gamma, gamma active, and waits for them. */
async function openTabs(): Promise<void> {
  await visitIn(ui, pages.url('/alpha'))
  for (const url of [pages.url('/beta'), pages.url('/gamma')]) {
    await ui.evaluate((address) => window.dainamo.tabs.create({ url: address, active: true }), url)
  }
  await expect
    .poll(async () => {
      const { tabs } = await tabsState(ui)
      return tabs.filter((tab) => !tab.isLoading && tab.title.endsWith(' Page')).length
    })
    .toBe(3)
}

const chatRequests = (server: FixtureServer) =>
  server.requests.filter((request) => request.path === '/v1/chat/completions')

const openSidebar = async () => {
  if (!(await ui.getByTestId('ai-sidebar').isVisible())) {
    await ui.getByTestId('ai-sidebar-toggle').click()
  }
  await expect(ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect(ui.getByTestId('chat-no-model')).toHaveCount(0)
}

const answers = () => ui.locator('[data-testid="chat-message"][data-role="assistant"]')

const waitForAnswer = async (count: number) => {
  await expect(answers()).toHaveCount(count)
  await expect(answers().last()).toHaveAttribute('data-status', 'complete')
}

/** Attaches the three pages through "Add tabs". */
const addAllTabs = async () => {
  await ui.getByTestId('chat-add-tabs').click()
  const picker = ui.getByTestId('chat-tab-picker')
  await expect(picker.getByTestId('chat-tab-choices')).toBeVisible()
  for (const title of ['Alpha Page', 'Beta Page', 'Gamma Page']) {
    await ui
      .getByTestId('chat-tab-choice')
      .filter({ hasText: title })
      .getByTestId('chat-tab-choice-check')
      .check()
  }
  await picker.getByTestId('chat-tab-picker-attach').click()
  await expect(picker).toHaveCount(0)
  await expect(ui.getByTestId('chat-attachment')).toHaveCount(3)
}

/** Turns research on with the keyboard, then asks. */
const research = async (question: string) => {
  const toggle = ui.getByTestId('chat-research-toggle')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.focus()
  await ui.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await ui.getByTestId('chat-input').fill(question)
  await ui.getByTestId('chat-input').press('Enter')
}

const activeUrl = async () => {
  const { tabs, activeTabId } = await tabsState(ui)
  return tabs.find((tab) => tab.id === activeTabId)?.url
}

test('research over three tabs: numbered citations, sources, quote checks, tabs; kept after a relaunch', async () => {
  await launch('local')
  await openTabs()
  await openSidebar()
  // Not offered with fewer than two pages.
  await expect(ui.getByTestId('chat-research-toggle')).toHaveCount(0)
  await addAllTabs()
  await research('How do turbines work?')
  await expect(ui.getByTestId('chat-research-plan')).toHaveCount(0)
  await waitForAnswer(1)

  // One request: the three pages numbered in chip order, then the question; nothing else.
  expect(chatRequests(local)).toHaveLength(1)
  const [system, user] = messagesOf(chatRequests(local)[0])
  expect(system?.content).toContain('Research mode')
  expect(system?.content).not.toContain(MARK.alpha)
  const content = user?.content ?? ''
  MARKS.forEach((marker, index) => {
    expect(content).toContain(`Source [${String(index + 1)}], a web page the user attached`)
    expect(content.indexOf(marker)).toBeGreaterThan(
      content.indexOf(`Source [${String(index + 1)}]`),
    )
  })
  expect(content.trim().endsWith('How do turbines work?')).toBe(true)

  const answer = answers().last()
  // Valid numbers are buttons; the unknown [9] stays the model's text; the made-up quote is marked.
  await expect(answer.getByTestId('chat-citation')).toHaveCount(4)
  await expect(answer.getByTestId('chat-citation-invalid')).toHaveText(['[9]'])
  await expect(answer.getByTestId('chat-quote-not-found')).toHaveCount(1)
  await expect(answer.getByTestId('chat-research-quotes-missing')).toBeVisible()
  await expect(answer.getByTestId('chat-research-invalid')).toBeVisible()
  const host = new URL(pages.origin).host
  await expect(answer.getByTestId('chat-research-source')).toHaveText([
    `[1]Alpha Page${host}`,
    `[2]Beta Page${host}`,
    `[3]Gamma Page${host}`,
  ])
  // The research mode ends with the run; the next message is a plain one again.
  await expect(ui.getByTestId('chat-research-toggle')).toHaveCount(0)

  // A citation leads to the tab that was read.
  expect(await activeUrl()).toBe(pages.url('/gamma'))
  await answer.locator('[data-testid="chat-citation"][data-source="1"]').click()
  await expect.poll(activeUrl).toBe(pages.url('/alpha'))
  await answer.getByTestId('chat-research-source-open').nth(2).click()
  await expect.poll(activeUrl).toBe(pages.url('/gamma'))
  // Its tab moved on: nothing switches; the attached address opens only on a click.
  const beta = (await tabsState(ui)).tabs.find((tab) => tab.url === pages.url('/beta'))
  if (beta === undefined) throw new Error('no beta tab')
  await ui.evaluate(([id, url]) => window.dainamo.tabs.navigate(id, url), [
    beta.id,
    pages.url('/moved'),
  ] as const)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.map((tab) => tab.url))
    .toContain(pages.url('/moved'))
  await answer.locator('[data-testid="chat-citation"][data-source="2"]').first().click()
  const moved = answer.getByTestId('chat-citation-moved')
  await expect(moved).toContainText('Beta Page')
  await expect(moved).toContainText(host)
  expect(await activeUrl()).toBe(pages.url('/gamma'))
  expect((await tabsState(ui)).tabs).toHaveLength(3)
  await moved.getByTestId('chat-citation-open-source').click()
  await expect.poll(activeUrl).toBe(pages.url('/beta'))
  expect((await tabsState(ui)).tabs).toHaveLength(4)

  // Saved: after a relaunch the answer keeps its citations, checks and sources.
  await launched?.close()
  launched = undefined
  await start()
  await openSidebar()
  await ui.getByTestId('chat-history-toggle').click()
  await ui.getByTestId('chat-history-item').first().getByTestId('chat-history-open').click()
  const reopened = answers().last()
  await expect(reopened.getByTestId('chat-citation')).toHaveCount(4)
  await expect(reopened.getByTestId('chat-citation-invalid')).toHaveText(['[9]'])
  await expect(reopened.getByTestId('chat-quote-not-found')).toHaveCount(1)
  await expect(reopened.getByTestId('chat-research-source')).toHaveCount(3)
  // The tabs it read are not known after a relaunch: a citation offers the address.
  await reopened.locator('[data-testid="chat-citation"][data-source="1"]').click()
  await expect(reopened.getByTestId('chat-citation-moved')).toContainText('Alpha Page')
})

test('one request per page with only its own text, then one to combine; progress; Stop ends it', async () => {
  await launch('local', { DAINAMO_E2E_RESEARCH_BUDGET: PER_PAGE_BUDGET })
  await openTabs()
  await openSidebar()
  await addAllTabs()
  script.stepDelayMs = 700
  const toggle = ui.getByTestId('chat-research-toggle')
  await toggle.click()
  // The plan, before anything goes: how many requests, to which model.
  await expect(ui.getByTestId('chat-research-plan')).toContainText('4 requests')
  await expect(ui.getByTestId('chat-research-plan')).toContainText('Desk Model')
  await ui.getByTestId('chat-input').fill('How do turbines work?')
  await ui.getByTestId('chat-input').press('Enter')
  await expect(ui.getByTestId('chat-research-progress')).toContainText(/Reading page \d of 3/)
  await waitForAnswer(1)
  const requests = chatRequests(local)
  expect(requests).toHaveLength(4)
  // Each page only in its own request.
  for (const [index, request] of requests.slice(0, 3).entries()) {
    const [system, user] = messagesOf(request)
    expect(system?.content).toContain('taking notes')
    const text = user?.content ?? ''
    MARKS.forEach((marker, other) => {
      if (other === index) expect(text).toContain(marker)
      else expect(text).not.toContain(marker)
    })
  }
  // The last one combines the notes, framed; no page's text.
  const final = messagesOf(requests[3]).at(-1)?.content ?? ''
  expect(final).toContain('Notes on source 1')
  expect(final).toContain('Notes on source 3')
  for (const marker of MARKS) expect(final).not.toContain(marker)
  const answer = answers().last()
  await expect(answer.getByTestId('chat-research-label')).toContainText('4 requests')
  await expect(answer.getByTestId('chat-citation')).toHaveCount(3)

  // Stop: the requests in flight are aborted and no more go.
  script.stepDelayMs = 60_000
  await ui.getByTestId('chat-add-tabs').waitFor()
  await addAllTabs()
  await research('And their blades?')
  await expect.poll(() => chatRequests(local).length).toBe(6)
  await ui.getByTestId('chat-stop').click()
  await expect(answers().last()).toHaveAttribute('data-status', 'stopped')
  await expect
    .poll(() =>
      chatRequests(local)
        .slice(4)
        .map((request) => request.closedEarly),
    )
    .toEqual([true, true])
  await ui.waitForTimeout(500)
  expect(chatRequests(local)).toHaveLength(6)
})

test('a remote model asks once for every request of the run', async () => {
  await launch('remote', { DAINAMO_E2E_RESEARCH_BUDGET: PER_PAGE_BUDGET })
  await openTabs()
  await openSidebar()
  await addAllTabs()
  await research('How do turbines work?')
  const card = ui.getByTestId('chat-confirmation')
  await expect(card.getByTestId('chat-confirmation-research')).toContainText('4 requests')
  await expect(card.getByTestId('chat-confirmation-page')).toHaveCount(3)
  expect(chatRequests(remote)).toHaveLength(0)
  await card.getByTestId('chat-confirmation-send').click()
  await waitForAnswer(1)
  // All four went after the one confirmation; it was not asked again.
  expect(chatRequests(remote)).toHaveLength(4)
  await expect(ui.getByTestId('chat-confirmation')).toHaveCount(0)
  expect(chatRequests(local)).toHaveLength(0)
  for (const request of chatRequests(remote)) {
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`)
  }
})
