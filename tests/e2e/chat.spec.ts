import { rm } from 'node:fs/promises'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, createProfileDir, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem } from './support/pages'
import { tabsState } from './support/tabs'
import { browserUis, newBrowserUi, tabUrls } from './support/windows'

// P2-2: the AI sidebar's chat, against the fake providers an unpackaged build loads when
// DAINAMO_E2E_FAKE_MODELS is set (D-119). No real model and no internet are involved.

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

const launch = async (
  models: 'local' | 'remote' | 'none' | 'no-default',
): Promise<{ app: ElectronApplication; ui: Page }> => {
  launched = await launchApp({
    userDataDir: profile,
    env: { DAINAMO_E2E_FAKE_MODELS: models },
  })
  const ui = await browserUi(launched.app)
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  return { app: launched.app, ui }
}

/**
 * Opens the sidebar from the toolbar; the input takes the focus. The sidebar's open state is
 * app-wide, so in a later window it is open already: the shortcut from the page focuses it.
 */
const openChat = async (ui: Page) => {
  if (await ui.getByTestId('ai-sidebar').isVisible()) {
    await ui.getByTestId('chat-input').focus()
  } else {
    await ui.getByTestId('ai-sidebar-toggle').click()
  }
  await expect(ui.getByTestId('ai-sidebar')).toBeVisible()
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('chat-input')
}

const send = async (ui: Page, text: string) => {
  await ui.getByTestId('chat-input').fill(text)
  await ui.getByTestId('chat-input').press('Enter')
}

const answers = (ui: Page) => ui.locator('[data-testid="chat-message"][data-role="assistant"]')
const lastAnswer = (ui: Page) => answers(ui).last()

test('a message streams an answer; Shift+Enter, copy, regenerate and new chat work', async () => {
  const { ui } = await launch('local')
  await openChat(ui)
  await expect(ui.getByTestId('chat-memory-note')).toBeVisible()
  await expect(ui.getByTestId('chat-destination')).toHaveText('Local · Fake Local')
  await expect(ui.getByTestId('ai-sidebar-wip')).toHaveCount(0)

  // Shift+Enter adds a line; Enter sends.
  await ui.getByTestId('chat-input').fill('Hello')
  await ui.getByTestId('chat-input').press('Shift+Enter')
  await ui.getByTestId('chat-input').pressSequentially('there')
  await expect(ui.getByTestId('chat-input')).toHaveValue('Hello\nthere')
  await ui.getByTestId('chat-input').press('Enter')
  await expect(ui.getByTestId('chat-input')).toHaveValue('')
  await expect(ui.locator('[data-role="user"]')).toHaveText('Hello\nthere')
  await expect(lastAnswer(ui)).toContainText('fake-small heard: Hello')
  await expect(lastAnswer(ui)).toContainText('there')
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'complete')
  await expect(ui.getByTestId('chat-send')).toBeVisible()

  // Copy goes through main (the browser UI has no clipboard permission).
  await lastAnswer(ui).hover()
  await lastAnswer(ui).getByTestId('chat-copy').click()
  await expect
    .poll(() => launched?.app.evaluate(({ clipboard }) => clipboard.readText()))
    .toBe('fake-small heard: Hello\nthere')

  // A bigger answer arrives in coalesced deltas and ends up whole.
  await send(ui, '/burst 5000')
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'complete')
  expect(((await lastAnswer(ui).textContent()) ?? '').match(/x/g)?.length).toBe(5000)

  await lastAnswer(ui).getByTestId('chat-regenerate').click()
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'complete')
  await expect(ui.getByTestId('chat-message')).toHaveCount(4)

  await ui.getByTestId('chat-new').click()
  await expect(ui.getByTestId('chat-message')).toHaveCount(0)
  await expect(ui.getByTestId('chat-empty')).toBeVisible()
})

test('Stop and Esc cancel an answer mid-stream, and the chat recovers', async () => {
  const { ui } = await launch('local')
  await openChat(ui)
  await send(ui, '/slow')
  await expect(lastAnswer(ui)).toContainText('word3')
  await ui.getByTestId('chat-stop').click()
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'stopped')
  await expect(lastAnswer(ui).getByTestId('chat-stopped')).toBeVisible()
  const kept = (await lastAnswer(ui).textContent()) ?? ''
  // Nothing more arrives after the stop.
  await ui.waitForTimeout(300)
  expect((await lastAnswer(ui).textContent()) ?? '').toBe(kept)
  expect(kept).not.toContain('word1499')

  // Esc in the input stops too.
  await send(ui, '/slow')
  await expect(lastAnswer(ui)).toContainText('word2')
  await ui.getByTestId('chat-input').press('Escape')
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'stopped')

  // The next message goes through.
  await send(ui, '/echo recovered')
  await expect(lastAnswer(ui)).toHaveText(/recovered/)
  await expect(lastAnswer(ui)).toHaveAttribute('data-status', 'complete')
})

test('without a model, the chat says so and links to the AI settings', async () => {
  const { ui } = await launch('none')
  await openChat(ui)
  await expect(ui.getByTestId('chat-no-model')).toBeVisible()
  await expect(ui.getByTestId('chat-model-picker')).toHaveCount(0)
  await ui.getByTestId('chat-input').fill('anyone there?')
  await expect(ui.getByTestId('chat-send')).toBeDisabled()
  await ui.getByTestId('chat-input').press('Enter')
  await expect(ui.getByTestId('chat-message')).toHaveCount(0)
  await ui.getByTestId('chat-open-settings').click()
  await expect.poll(() => tabUrls(ui)).toContain('dainamo://settings/ai')
})

test('with providers but no default model, the chat offers the picker', async () => {
  const { ui } = await launch('no-default')
  await openChat(ui)
  await expect(ui.getByTestId('chat-choose-model')).toBeVisible()
  await expect(ui.getByTestId('chat-no-model')).toHaveCount(0)
  await expect(ui.getByTestId('ai-sidebar')).not.toContainText('Nothing is sent anywhere')
  await expect(ui.getByTestId('chat-destination')).toHaveCount(0)
  await ui.getByTestId('chat-input').fill('hello')
  await expect(ui.getByTestId('chat-send')).toBeDisabled()
  await ui.getByTestId('chat-model-picker').click()
  await ui.getByTestId('chat-model-option').filter({ hasText: 'Fake Small' }).click()
  await expect(ui.getByTestId('chat-destination')).toHaveText('Local · Fake Local')
  await ui.getByTestId('chat-input').press('Enter')
  await expect(lastAnswer(ui)).toContainText('fake-small heard: hello')
})

test('provider and network errors show friendly copy', async () => {
  const { ui } = await launch('remote')
  await openChat(ui)
  await expect(ui.getByTestId('chat-destination')).toHaveText('Sent to Fake Cloud')

  await send(ui, '/error unauthorized')
  const unauthorized = lastAnswer(ui).getByTestId('chat-error')
  await expect(unauthorized).toHaveAttribute('data-code', 'unauthorized')
  await expect(unauthorized).toContainText('Open AI settings')
  // What arrived before the error stays.
  await expect(lastAnswer(ui)).toContainText('Partial answer')

  await send(ui, '/network')
  await expect(lastAnswer(ui).getByTestId('chat-error')).toHaveAttribute('data-code', 'unavailable')

  await send(ui, '/error rate-limited')
  await expect(lastAnswer(ui).getByTestId('chat-error')).toHaveAttribute(
    'data-code',
    'rate-limited',
  )
  // A failed answer can be retried.
  await expect(lastAnswer(ui).getByTestId('chat-regenerate')).toBeVisible()
})

test('the model picker lists local and remote models and shows where messages go', async () => {
  const { ui } = await launch('local')
  await openChat(ui)
  await ui.getByTestId('chat-model-picker').click()
  const options = ui.getByTestId('chat-model-option')
  await expect(options).toHaveCount(2)
  await expect(options.filter({ hasText: 'Fake Small' })).toContainText('Local')
  await expect(options.filter({ hasText: 'Fake Large' })).toContainText('Remote')
  await options.filter({ hasText: 'Fake Large' }).click()
  await expect(ui.getByTestId('chat-model-list')).toHaveCount(0)
  await expect(ui.getByTestId('chat-destination')).toHaveText('Sent to Fake Cloud')
  await send(ui, 'which model?')
  await expect(lastAnswer(ui)).toContainText('fake-large heard: which model?')
})

test('model Markdown fetches nothing and navigates nowhere; a link opens only on click', async () => {
  const fixtures = await FixtureServer.start({
    '/page': '<!doctype html><title>Linked page</title><p>Linked</p>',
  })
  try {
    const { ui } = await launch('local')
    await openChat(ui)
    const hostile = [
      '# Answer',
      `![tracking pixel](${fixtures.url('/pixel.png')})`,
      `<img src="${fixtures.url('/raw.png')}"> <iframe src="${fixtures.url('/frame')}"></iframe>`,
      '[run me](javascript:alert(1)) and <javascript:alert(2)>',
      `[a page](${fixtures.url('/page')})`,
    ].join('\n\n')
    await send(ui, `/echo ${hostile}`)
    const answer = lastAnswer(ui)
    await expect(answer).toHaveAttribute('data-status', 'complete')
    await expect(answer.locator('h1')).toHaveText('Answer')
    // The image is text with its address; the raw HTML is text too.
    await expect(answer.locator('[data-markdown-image]')).toHaveText(
      `[Image: tracking pixel (${fixtures.url('/pixel.png')})]`,
    )
    await expect(answer).toContainText('<iframe')
    // (The message's own buttons use SVG icons; the unit test covers SVG in the Markdown.)
    await expect(answer.locator('img, iframe, a, video, audio, object, embed')).toHaveCount(0)

    // The javascript: links are plain text; every link (the Markdown one, and bare addresses
    // in the text) is http(s) and opens only on a click.
    await expect(answer.getByRole('link', { name: 'run me' })).toHaveCount(0)
    const hrefs = await answer
      .getByRole('link')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-href') ?? ''))
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) expect(href.startsWith(`${fixtures.origin}/`)).toBe(true)
    const link = answer.getByRole('link', { name: 'a page' })
    await expect(link).toHaveAttribute('title', fixtures.url('/page'))
    await answer.getByText('run me').click()

    // Hovering shows the address and still fetches nothing.
    await link.hover()
    await expect(ui.getByTestId('chat-link-preview')).toHaveText(fixtures.url('/page'))
    await ui.waitForTimeout(300)
    expect(fixtures.requests.map((request) => request.path)).toEqual([])
    expect(ui.url()).toBe('dainamo://ui/')
    expect((await tabsState(ui)).tabs).toHaveLength(1)

    // A click opens it in a new foreground tab.
    await link.click()
    await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(2)
    await expect
      .poll(async () => {
        const state = await tabsState(ui)
        return state.tabs.find((tab) => tab.id === state.activeTabId)?.url
      })
      .toBe(fixtures.url('/page'))
    await expect.poll(() => fixtures.requests.map((request) => request.path)).toContain('/page')
    expect(fixtures.requests.map((request) => request.path)).not.toContain('/pixel.png')
    expect(fixtures.requests.map((request) => request.path)).not.toContain('/raw.png')
  } finally {
    await fixtures.stop()
  }
})

test('chat works in a private window, which says so, and windows chat independently', async () => {
  const { app, ui } = await launch('local')
  await openChat(ui)
  await send(ui, '/echo first window')
  await expect(lastAnswer(ui)).toHaveText(/first window/)
  await expect(ui.getByTestId('chat-private-note')).toHaveCount(0)

  // A second regular window has its own, empty chat.
  let known = browserUis(app)
  await clickMenuItem(app, 'new-window')
  const second = await newBrowserUi(app, known)
  await openChat(second)
  await expect(second.getByTestId('chat-message')).toHaveCount(0)
  await send(second, '/echo second window')
  await expect(lastAnswer(second)).toHaveText(/second window/)
  await expect(ui.getByTestId('chat-message')).toHaveCount(2)
  await expect(ui.getByTestId('chat-messages')).not.toContainText('second window')

  // A private window chats too, and says the chat is not kept.
  known = browserUis(app)
  await clickMenuItem(app, 'new-private-window')
  const privateUi = await newBrowserUi(app, known)
  await openChat(privateUi)
  await expect(privateUi.getByTestId('chat-private-note')).toBeVisible()
  await send(privateUi, '/echo private chat')
  await expect(lastAnswer(privateUi)).toHaveText(/private chat/)
  await expect(ui.getByTestId('chat-messages')).not.toContainText('private chat')
  await expect(second.getByTestId('chat-messages')).not.toContainText('private chat')
})
