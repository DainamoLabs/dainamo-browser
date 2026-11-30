import { expect, test, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { attachedViews, runInActiveTab, tabsState } from './support/tabs'

let launched: LaunchedApp
let ui: Page
let fixtures: FixtureServer

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/a': `<!doctype html><title>Page A</title><a id="to-b" href="/b">to b</a>
      <a id="mail" href="mailto:someone@example.com">mail</a>`,
    '/b': '<!doctype html><title>Page B</title><p>b</p>',
    '/ua': '<!doctype html><title>UA</title>',
    '/slow': { body: '<!doctype html><title>Slow</title>', type: 'text/html', delayMs: 4_000 },
    '/truncated': {
      body: '<!doctype html><title>Truncated</title><p>partial content',
      type: 'text/html',
      truncate: true,
    },
    '/tel-popup': `<!doctype html><title>Tel popup</title>
      <button id="tel" onclick="window.open('tel:+15551234'); 0">call</button>
      <button id="blank" onclick="const w = window.open(); w.document.write('<h1>Totally a new tab</h1>')">blank</button>`,
    '/opener': `<!doctype html><title>Opener</title>
      <button id="open" onclick="window.popup = window.open('/b')">open</button>`,
  })
  launched = await launchApp()
  ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

const addressBar = () => ui.getByTestId('address-bar')
const activeTab = () => ui.locator('[data-testid="tab"][data-active="true"]')
const activeState = async () => {
  const { tabs, activeTabId } = await tabsState(ui)
  const tab = tabs.find((candidate) => candidate.id === activeTabId)
  if (tab === undefined) throw new Error('no active tab')
  return tab
}

/** The address bar has keyboard focus in the browser UI document (the window itself may
 * lack OS focus while tests run, so Playwright's toBeFocused reports "inactive"). */
const addressBarIsActive = () =>
  ui.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'address-bar')

const typeAddress = async (text: string) => {
  await addressBar().click()
  await addressBar().fill(text)
  await addressBar().press('Enter')
}

test('a new tab focuses the empty address bar', async () => {
  await expect.poll(addressBarIsActive).toBe(true)
  await expect(addressBar()).toHaveValue('')
  await typeAddress(fixtures.url('/a'))
  await expect(activeTab()).toContainText('Page A')
  await expect.poll(addressBarIsActive).toBe(false)
  await ui.getByTestId('new-tab-button').click()
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await expect.poll(addressBarIsActive).toBe(true)
})

test('typing an address navigates; back and forward work', async () => {
  await typeAddress(fixtures.url('/a'))
  await expect(activeTab()).toContainText('Page A')
  await expect(addressBar()).toHaveValue(fixtures.url('/a').replace('http://', ''))
  await expect(ui.getByTestId('security-indicator')).toHaveAttribute('data-security', 'insecure')

  await runInActiveTab(launched.app, `document.getElementById('to-b').click()`)
  await expect(activeTab()).toContainText('Page B')
  await expect(ui.getByTestId('back-button')).toBeEnabled()
  await expect(ui.getByTestId('forward-button')).toBeDisabled()

  await ui.getByTestId('back-button').click()
  await expect(activeTab()).toContainText('Page A')
  await expect(ui.getByTestId('forward-button')).toBeEnabled()
  await ui.getByTestId('forward-button').click()
  await expect(activeTab()).toContainText('Page B')
  expect((await activeState()).url).toBe(fixtures.url('/b'))
})

test('the address bar hints what Enter will do and Escape reverts', async () => {
  await typeAddress(fixtures.url('/a'))
  await expect(activeTab()).toContainText('Page A')

  await addressBar().click()
  await addressBar().fill('example.com')
  await expect(ui.getByTestId('address-hint')).toContainText('example.com')
  await addressBar().fill('what is 2+2')
  await expect(ui.getByTestId('address-hint')).toContainText('Search DuckDuckGo')

  await addressBar().press('Escape')
  await expect(addressBar()).toHaveValue(fixtures.url('/a').replace('http://', ''))
})

test('dangerous typed addresses are refused', async () => {
  await typeAddress(fixtures.url('/a'))
  await expect(activeTab()).toContainText('Page A')
  for (const input of ['file:///etc/passwd', 'javascript:alert(1)', 'dainamo://ui/']) {
    await typeAddress(input)
    await expect(ui.getByTestId('address-hint')).toBeVisible()
    expect((await activeState()).url).toBe(fixtures.url('/a'))
  }
})

test('internal pages can be opened from the address bar', async () => {
  await typeAddress('dainamo://settings')
  await expect.poll(async () => (await activeState()).url).toBe('dainamo://settings/')
  await expect(activeTab()).toContainText('Settings')
  await expect(ui.getByTestId('security-indicator')).toHaveAttribute('data-security', 'internal')
})

test('reload turns into stop while loading', async () => {
  await typeAddress(fixtures.url('/slow'))
  await expect(ui.getByTestId('reload-button')).toHaveAttribute('data-state', 'stop')
  await ui.getByTestId('reload-button').click()
  await expect(ui.getByTestId('reload-button')).toHaveAttribute('data-state', 'reload')
  expect((await activeState()).isLoading).toBe(false)
})

test('a failed load shows the error panel instead of the page, and retry works', async () => {
  // A port nothing listens on: the connection is refused.
  const closed = await FixtureServer.start({})
  const deadUrl = closed.url('/gone')
  await closed.stop()

  await typeAddress(deadUrl)
  await expect(ui.getByTestId('error-panel')).toBeVisible()
  await expect(ui.getByTestId('error-panel')).toHaveAttribute('data-error-kind', 'unreachable')
  await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(0)
  expect((await activeState()).error?.code).toBe(-102)

  // Navigating elsewhere clears the error and shows the page again.
  await typeAddress(fixtures.url('/a'))
  await expect(ui.getByTestId('error-panel')).toBeHidden()
  await expect.poll(async () => (await attachedViews(launched.app)).length).toBe(1)

  // Back to the failed entry fails again; "Try again" retries.
  await ui.getByTestId('back-button').click()
  await expect(ui.getByTestId('error-panel')).toBeVisible()
  await ui.getByTestId('error-retry').click()
  await expect(ui.getByTestId('error-panel')).toBeVisible()
})

test('certificate errors are never bypassed', async () => {
  const https = await FixtureServer.startHttps({ '/': '<!doctype html><title>Self-signed</title>' })
  try {
    await typeAddress(https.url('/'))
    await expect(ui.getByTestId('error-panel')).toHaveAttribute('data-error-kind', 'certificate')
    await expect(ui.getByTestId('error-title')).toContainText('isn’t private')
    expect(await attachedViews(launched.app)).toHaveLength(0)
    // No page content was ever served.
    expect(https.requests.filter((r) => r.path === '/')).toHaveLength(0)
    // Only "Try again" and "Go back": no way to proceed to the site.
    await expect(ui.getByTestId('error-panel').getByRole('button')).toHaveText([
      /Go back/,
      /Try again/,
    ])
  } finally {
    await https.stop()
  }
})

test('pages ask before opening external apps', async () => {
  await launched.app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __opened?: string[] }).__opened = opened
    shell.openExternal = (url: string) => {
      opened.push(url)
      return Promise.resolve()
    }
  })
  const opened = () =>
    launched.app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? [])

  await typeAddress(fixtures.url('/a'))
  await expect(activeTab()).toContainText('Page A')

  await runInActiveTab(launched.app, `document.getElementById('mail').click()`)
  const bar = ui.getByTestId('external-request-bar')
  await expect(bar).toBeVisible()
  await expect(bar).toContainText(fixtures.origin)
  await ui.getByTestId('external-deny').click()
  await expect(bar).toBeHidden()
  expect(await opened()).toEqual([])

  // Right after a refusal, further requests are ignored (no nagging).
  await runInActiveTab(launched.app, `document.getElementById('mail').click()`)
  await ui.waitForTimeout(300)
  await expect(bar).toBeHidden()

  await ui.waitForTimeout(3_000)
  await runInActiveTab(launched.app, `document.getElementById('mail').click()`)
  await expect(bar).toBeVisible()
  // A click right as the prompt appears is ignored (clickjacking protection)…
  // A raw mouse click (no actionability wait), like a user already clicking at that spot.
  const allow = ui.getByTestId('external-allow')
  await expect(allow).toHaveAttribute('data-armed', 'false')
  const box = await allow.boundingBox()
  if (box === null) throw new Error('Open button has no box')
  await ui.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await ui.waitForTimeout(100)
  await expect(bar).toBeVisible()
  expect(await opened()).toEqual([])
  // …and works once the button is armed.
  await expect(ui.getByTestId('external-allow')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('external-allow').click()
  await expect(bar).toBeHidden()
  await expect.poll(opened).toEqual(['mailto:someone@example.com'])
  // The page itself did not navigate.
  expect((await activeState()).url).toBe(fixtures.url('/a'))
})

test('sites see a Chrome user agent', async () => {
  await typeAddress(fixtures.url('/ua'))
  await expect(activeTab()).toContainText('UA')
  const userAgent = await runInActiveTab<string>(launched.app, 'navigator.userAgent')
  expect(userAgent).toMatch(/Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  expect(userAgent).not.toMatch(/Electron|Dainamo/i)
  const header = fixtures.requests.find((r) => r.path === '/ua')?.headers['user-agent']
  expect(header).toBe(userAgent)
})

test('a popup loses window.opener when its opener navigates to an internal page', async () => {
  await typeAddress(fixtures.url('/opener'))
  await expect(activeTab()).toContainText('Opener')
  await runInActiveTab(launched.app, `document.getElementById('open').click()`)
  await expect(activeTab()).toContainText('Page B')
  expect(await runInActiveTab(launched.app, 'window.opener !== null')).toBe(true)

  // The first tab became the opener; send it to an internal page.
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await ui.getByTestId('tab').nth(0).click()
  await typeAddress('dainamo://settings')
  await expect.poll(async () => (await activeState()).url).toBe('dainamo://settings/')

  await ui.getByTestId('tab').nth(1).click()
  await expect.poll(() => runInActiveTab(launched.app, 'window.opener === null')).toBe(true)
})

test('an error panel stays up when a navigation away from it never commits', async () => {
  const https = await FixtureServer.startHttps({ '/': '<!doctype html><title>Self-signed</title>' })
  try {
    await typeAddress(https.url('/'))
    await expect(ui.getByTestId('error-panel')).toHaveAttribute('data-error-kind', 'certificate')
    await typeAddress(fixtures.url('/slow'))
    await expect(ui.getByTestId('reload-button')).toHaveAttribute('data-state', 'stop')
    await ui.getByTestId('reload-button').click()
    await expect(ui.getByTestId('reload-button')).toHaveAttribute('data-state', 'reload')
    await expect(ui.getByTestId('error-panel')).toBeVisible()
    await expect(ui.getByTestId('security-indicator')).not.toHaveAttribute(
      'data-security',
      'secure',
    )
    expect(await attachedViews(launched.app)).toHaveLength(0)
  } finally {
    await https.stop()
  }
})

test('a page that fails after it started rendering stays visible', async () => {
  await typeAddress(fixtures.url('/truncated'))
  await expect(activeTab()).toContainText('Truncated')
  await expect.poll(async () => (await activeState()).isLoading).toBe(false)
  await expect(ui.getByTestId('error-panel')).toBeHidden()
  expect((await activeState()).error).toBeNull()
  expect(await attachedViews(launched.app)).toHaveLength(1)
})

test('window.open cannot launch external apps', async () => {
  await typeAddress(fixtures.url('/tel-popup'))
  await expect(activeTab()).toContainText('Tel popup')
  await runInActiveTab(launched.app, `document.getElementById('tel').click()`)
  await ui.waitForTimeout(500)
  await expect(ui.getByTestId('external-request-bar')).toBeHidden()
  await expect(ui.getByTestId('tab')).toHaveCount(1)
})

test('a popup written by its opener shows about:blank, not a new tab', async () => {
  await typeAddress(fixtures.url('/tel-popup'))
  await expect(activeTab()).toContainText('Tel popup')
  await runInActiveTab(launched.app, `document.getElementById('blank').click()`)
  await expect(ui.getByTestId('tab')).toHaveCount(2)
  await expect(activeTab()).toContainText('about:blank')
  await expect(addressBar()).toHaveValue('about:blank')
  await expect(ui.getByTestId('security-indicator')).not.toHaveAttribute('data-security', 'search')
})
