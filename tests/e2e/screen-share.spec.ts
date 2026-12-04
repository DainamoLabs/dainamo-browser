import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { FixtureServer, type FixtureRoute } from './support/fixture-server'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'
import { clickMenuItem, tabPage } from './support/pages'
import { runInTabWithUrl, tabsState } from './support/tabs'
import { newBrowserUi, readProfile, runInWindow, visitIn, windowIdOf } from './support/windows'

/**
 * Screen sharing (D18, D-155 to D-159). The OS's screens and windows are replaced by fake
 * ones (DAINAMO_E2E_SCREEN_SOURCES, unpackaged builds only, D-159): a runner may have no
 * display to capture, and macOS would ask for Screen Recording. Sharing a *tab* is real on
 * every OS (no OS permission), so the tests that need a live video track share one.
 */

/** A page that asks to share when told to, and reports what it got. */
const SHARE_PAGE: FixtureRoute = {
  body: `<!doctype html><title>Meeting</title><p>Meeting</p><button id="act">act</button>
<script>
  window.result = null
  window.stream = null
  window.share = (audio) => {
    window.result = 'pending'
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: audio === true }).then(
      (stream) => {
        window.stream = stream
        window.result = 'ok ' + stream.getTracks().map((track) => track.kind).sort().join(',')
      },
      (error) => { window.result = 'err ' + error.name },
    )
  }
  window.legacy = () => {
    window.result = 'pending'
    navigator.mediaDevices
      .getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop' } } })
      .then(() => { window.result = 'ok legacy' }, (error) => { window.result = 'err ' + error.name })
  }
  window.live = () =>
    window.stream === null ? 0 : window.stream.getTracks().filter((t) => t.readyState === 'live').length
  window.stopTracks = () => { window.stream?.getTracks().forEach((track) => track.stop()) }
  window.guard = () => {
    window.addEventListener('beforeunload', (event) => { event.preventDefault(); event.returnValue = '' })
  }
</script>`,
  type: 'text/html; charset=utf-8',
}

let launched: LaunchedApp
let app: ElectronApplication
let ui: Page
let fixtures: FixtureServer
/** The browser UIs of the windows open so far. */
let uis: Page[]

const launch = async (sources: 'fake' | 'needed' = 'fake') => {
  launched = await launchApp({ env: { DAINAMO_E2E_SCREEN_SOURCES: sources } })
  app = launched.app
  ui = await browserUi(app)
  uis = [ui]
  await expect.poll(async () => (await tabsState(ui)).tabs.length).toBe(1)
  await setWindowsFocused(true)
}

test.beforeEach(async () => {
  fixtures = await FixtureServer.start({
    '/meet': SHARE_PAGE,
    '/slides': '<!doctype html><title>Slides</title><p>Slides</p>',
    // The meeting page in a sandboxed frame: a same-origin URL, an opaque origin.
    '/embedder':
      '<!doctype html><title>Embedder</title><iframe sandbox="allow-scripts" allow="display-capture" src="/meet"></iframe>',
  })
})

test.afterEach(async () => {
  await launched.close()
  await fixtures.stop()
})

/**
 * Sharing asks only from a focused window (D-156). In e2e the windows may not have the OS
 * focus, so tests set what main sees, as tab-organize.spec.ts does.
 */
const setWindowsFocused = (focused: boolean) =>
  app.evaluate(({ BrowserWindow }, value) => {
    for (const win of BrowserWindow.getAllWindows()) win.isFocused = () => value
  }, focused)

const picker = () => ui.getByTestId('screen-share-picker')
const bar = () => ui.getByTestId('screen-share-bar')
/** Runs a script in the meeting page of the first window, as if from a click. */
const inMeeting = <T>(script: string) => runInTabWithUrl<T>(app, fixtures.url('/meet'), script)
/**
 * Runs a script in the meeting page without a user gesture. Reading results this way never
 * gives the page the transient activation main checks before showing the picker.
 */
const withoutGesture = <T>(script: string) =>
  app.evaluate(
    async ({ webContents }, { prefix, code }) => {
      const meeting = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
      return (await meeting?.executeJavaScript(code, false)) as T
    },
    { prefix: fixtures.url('/meet'), code: script },
  )
const result = () => withoutGesture<string | null>('window.result')
/** Calls getDisplayMedia() as if from a click (a user gesture). */
const share = (audio = false) => inMeeting(`window.share(${String(audio)})`)

/** Opens a window (regular or private) and returns its browser UI. */
const openWindow = async (command: 'new-window' | 'new-private-window') => {
  await clickMenuItem(app, command)
  const opened = await newBrowserUi(app, uis)
  uis.push(opened)
  await expect(opened.getByTestId('tab')).toHaveCount(1)
  // Its own isFocused() must answer as the others do.
  await setWindowsFocused(true)
  return opened
}

/**
 * Opens the meeting in the window of `target` and the slides in a new window of the same
 * kind, where they are shown: Windows and Linux capture only a tab its window shows (D-157).
 */
const openMeetingAndSlides = async (
  target: Page = ui,
  command: 'new-window' | 'new-private-window' = 'new-window',
  slides = fixtures.url('/slides'),
) => {
  await visitIn(target, fixtures.url('/meet'))
  const slidesUi = await openWindow(command)
  await visitIn(slidesUi, slides)
  return slidesUi
}

const rows = (target: Page = ui) =>
  target.getByTestId('screen-share-source').evaluateAll((elements) =>
    elements.map((element) => ({
      kind: element.getAttribute('data-kind'),
      name: element.querySelector('[data-testid="screen-share-source-name"]')?.textContent,
    })),
  )

/**
 * Answers "Leave site?" (D-081) with Stay, as a user who wanted to stay would, and counts how
 * often it was asked (the dialog is shown by main).
 */
const stubLeaveDialogAsStay = async () => {
  await app.evaluate(({ dialog }) => {
    const holder = globalThis as { __leaveDialogCount?: number }
    holder.__leaveDialogCount = 0
    dialog.showMessageBox = () => {
      holder.__leaveDialogCount = (holder.__leaveDialogCount ?? 0) + 1
      return Promise.resolve({ response: 1, checkboxChecked: false })
    }
  })
  return () =>
    app.evaluate(() => (globalThis as { __leaveDialogCount?: number }).__leaveDialogCount ?? 0)
}

const pressShare = async () => {
  await expect(ui.getByTestId('screen-share-share')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('screen-share-share').click()
}

test('a page asks, the picker names its origin, and Cancel refuses it', async () => {
  await launch()
  await openMeetingAndSlides()

  await share()
  await expect(picker()).toBeVisible()
  await expect(ui.getByTestId('screen-share-origin')).toHaveText(fixtures.origin)
  await expect(picker()).toContainText('wants to share your screen')
  // Cancel has the focus: a stray Enter never shares.
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.getAttribute('data-testid')))
    .toBe('screen-share-cancel')
  // The fake screen and window, both regular windows, and the slides (never the page itself).
  await expect.poll(() => rows()).toContainEqual({ kind: 'screen', name: 'Entire Screen' })
  const listed = await rows()
  // A window title is untrusted text: its bidi override is gone.
  expect(listed).toContainEqual({ kind: 'window', name: 'Notes txt.exe' })
  expect(listed.filter((row) => row.kind === 'window')).toHaveLength(3)
  expect(listed.filter((row) => row.kind === 'tab')).toEqual([{ kind: 'tab', name: 'Slides' }])
  // Nothing is chosen yet: Share does nothing.
  await expect(ui.getByTestId('screen-share-share')).toBeDisabled()

  await ui.getByTestId('screen-share-cancel').click()
  await expect(picker()).toHaveCount(0)
  await expect.poll(result).toBe('err NotAllowedError')
  // Nothing is remembered (no "always allow", D-157).
  expect(
    readProfile(launched.userDataDir, (db) =>
      db.prepare('SELECT COUNT(*) AS n FROM site_permissions').get(),
    ),
  ).toEqual({ n: 0 })

  // Right after a cancel the same page cannot ask again at once (D-157).
  await share()
  await expect.poll(result).toBe('err NotAllowedError')
  await expect(picker()).toHaveCount(0)

  // Esc cancels too; each call asks again.
  await new Promise((resolve) => setTimeout(resolve, 3_100))
  await share()
  await expect(picker()).toBeVisible()
  await picker().press('Escape')
  await expect(picker()).toHaveCount(0)
  await expect.poll(result).toBe('err NotAllowedError')
})

test('sharing a tab gives the page a live track, an indicator, and Stop ends it', async () => {
  await launch()
  await openMeetingAndSlides()

  await share(true)
  await expect(picker()).toBeVisible()
  const slides = picker().locator('[data-kind="tab"]', { hasText: 'Slides' })
  await slides.click()
  await expect(slides).toHaveAttribute('aria-checked', 'true')
  // The page asked for audio: a tab's sound can go with it.
  await expect(ui.getByTestId('screen-share-audio')).toBeChecked()
  await pressShare()
  await expect(picker()).toHaveCount(0)
  await expect.poll(result).toBe('ok audio,video')
  expect(await inMeeting('window.live()')).toBe(2)

  // The indicator: above the page, and on the sharing tab.
  await expect(bar()).toBeVisible()
  await expect(bar()).toContainText('Sharing a tab with')
  await expect(ui.getByTestId('screen-share-bar-origin')).toHaveText(fixtures.origin)
  await expect(ui.getByTestId('screen-share-bar-name')).toContainText('Slides')
  const meetingTab = ui.locator('[data-testid="tab"][data-active="true"]')
  await expect(meetingTab).toHaveAttribute('data-sharing', 'true')

  // The page stops its own tracks: Electron does not tell main, so the indicator stays until
  // the page leaves (D-158).
  await inMeeting('window.stopTracks()')
  expect(await inMeeting('window.live()')).toBe(0)
  await expect(bar()).toBeVisible()

  // Again, without audio (the earlier share is still counted); Stop sharing reloads the page,
  // which ends every capture it holds, even one whose beforeunload objects: Stop is the
  // user's Leave (D-158), and the bar always says Stop reloads the page.
  await inMeeting('window.guard()')
  // A click by the user: only a page the user acted on may ask "Leave site?" (D-081).
  await (await tabPage(app, fixtures.url('/meet'))).locator('#act').click()
  const leaveDialogs = await stubLeaveDialogAsStay()
  await share()
  await expect(picker()).toBeVisible()
  await expect(ui.getByTestId('screen-share-audio')).toHaveCount(0)
  await picker().locator('[data-kind="tab"]').first().click()
  await pressShare()
  await expect.poll(result).toBe('ok video')
  await expect(bar()).toBeVisible()
  await expect(bar()).toContainText('Stopping reloads the page')
  await ui.getByTestId('screen-share-stop').click()
  await expect(bar()).toHaveCount(0)
  await expect.poll(result).toBeNull()
  expect(await leaveDialogs()).toBe(0)
  await expect(meetingTab).toHaveAttribute('data-sharing', 'false')
})

test('the picker is keyboard accessible', async () => {
  await launch()
  await openMeetingAndSlides()
  await share()
  await expect(picker()).toBeVisible()
  // A screen, three windows (the fake one and both of Dainamo's) and the slides.
  await expect.poll(() => rows()).toHaveLength(5)
  // Tab from Cancel back into the rows, arrows choose, Enter on Share shares.
  await ui.getByTestId('screen-share-source').first().focus()
  await ui.keyboard.press('ArrowDown')
  await expect(ui.getByTestId('screen-share-source').nth(1)).toHaveAttribute('aria-checked', 'true')
  await ui.keyboard.press('ArrowUp')
  await ui.keyboard.press('ArrowUp')
  // Wrapped around to the last row: the tab.
  await expect(picker().locator('[data-kind="tab"]')).toHaveAttribute('aria-checked', 'true')
  await expect(ui.getByTestId('screen-share-share')).toHaveAttribute('data-armed', 'true')
  await ui.getByTestId('screen-share-share').focus()
  await ui.keyboard.press('Enter')
  await expect.poll(result).toBe('ok video')
})

test('refused without the picker: no gesture, a background tab, an unfocused window, an internal page', async () => {
  await launch()
  await openMeetingAndSlides()

  // No user gesture (the call does not come from a click), once the page holds no transient
  // activation from earlier steps.
  await expect
    .poll(() => withoutGesture<boolean>('navigator.userActivation.isActive'), { timeout: 10_000 })
    .toBe(false)
  await withoutGesture('window.share()')
  await expect.poll(result).toBe('err NotAllowedError')
  await expect(picker()).toHaveCount(0)

  // A background tab, even with a gesture.
  const background = `${fixtures.url('/slides')}?background`
  await ui.evaluate((url) => window.dainamo.tabs.create({ url, active: false }), background)
  await expect
    .poll(async () => (await tabsState(ui)).tabs.find((tab) => tab.url === background)?.isLoading)
    .toBe(false)
  await runInTabWithUrl(
    app,
    background,
    `
    navigator.mediaDevices.getDisplayMedia({ video: true }).then(
      () => { window.slidesResult = 'ok' },
      (error) => { window.slidesResult = 'err ' + error.name },
    )`,
  )
  await expect
    .poll(() => runInTabWithUrl(app, background, 'window.slidesResult'))
    .toBe('err NotAllowedError')
  await expect(picker()).toHaveCount(0)

  // A window the user is not in.
  await setWindowsFocused(false)
  await share()
  await expect.poll(result).toBe('err NotAllowedError')
  await expect(picker()).toHaveCount(0)
  await setWindowsFocused(true)

  // An internal page never gets capture.
  await visitIn(ui, 'dainamo://newtab/')
  const internal = await runInTabWithUrl<string>(
    app,
    'dainamo://newtab/',
    `navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'ok', (error) => 'err ' + error.name)`,
  )
  expect(internal).toBe('err NotAllowedError')
  await expect(picker()).toHaveCount(0)
})

test('navigating away cancels the picker, and closing the tab ends the share', async () => {
  await launch()
  await openMeetingAndSlides()
  await share()
  await expect(picker()).toBeVisible()
  await visitIn(ui, `${fixtures.url('/meet')}?again`)
  await expect(picker()).toHaveCount(0)

  await share()
  await expect(picker()).toBeVisible()
  await picker().locator('[data-kind="tab"]').click()
  await pressShare()
  await expect.poll(result).toBe('ok video')
  await expect(bar()).toBeVisible()
  // Switching tabs keeps the share: the badge stays on the meeting's tab.
  const meetingId = (await tabsState(ui)).activeTabId
  if (meetingId === null) throw new Error('no tab')
  await ui.evaluate(
    (url) => window.dainamo.tabs.create({ url, active: true }),
    `${fixtures.url('/slides')}?other`,
  )
  await expect(bar()).toHaveCount(0)
  await expect(
    ui.locator(`[data-testid="tab"][data-tab-id="${String(meetingId)}"]`),
  ).toHaveAttribute('data-sharing', 'true')
  await ui.evaluate((id) => window.dainamo.tabs.close(id), meetingId)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  await expect(ui.locator('[data-sharing="true"]')).toHaveCount(0)
})

test('a legacy desktop capture request never gets the screen: its page is stopped', async () => {
  await launch()
  await openMeetingAndSlides()
  await inMeeting('window.legacy()')
  // Main cannot tell it from getDisplayMedia() before granting: the picker shows.
  await expect(picker()).toBeVisible()
  await picker().locator('[data-kind="screen"]').click()
  await pressShare()
  // Electron would capture what the page named; main stops the renderer instead (D-156).
  await expect
    .poll(async () => {
      const tabs = await tabsState(ui)
      return tabs.tabs.find((tab) => tab.id === tabs.activeTabId)?.isCrashed
    })
    .toBe(true)
  await expect(ui.getByTestId('crashed-panel')).toHaveAttribute('data-reason', 'screen-capture')
  await expect(ui.getByTestId('crashed-panel')).toContainText('This page was stopped')
  await expect(bar()).toHaveCount(0)
})

test('without the OS permission, the picker explains it and still offers tabs', async () => {
  await launch('needed')
  await openMeetingAndSlides()
  await share()
  await expect(picker()).toBeVisible()
  await expect(ui.getByTestId('screen-share-access')).toHaveAttribute('data-access', 'needed')
  await expect(ui.getByTestId('screen-share-access')).toContainText(
    'Privacy & Security → Screen & System Audio Recording',
  )
  expect(await rows()).toEqual([{ kind: 'tab', name: 'Slides' }])
  await ui.getByTestId('screen-share-open-settings').click()
  await expect(picker()).toBeVisible()
  await ui.getByTestId('screen-share-cancel').click()
  await expect.poll(result).toBe('err NotAllowedError')
})

test('a private window: same flow, its own tabs only, and never itself', async () => {
  await launch()
  await openMeetingAndSlides()
  const privateUi = await openWindow('new-private-window')
  await openMeetingAndSlides(privateUi, 'new-private-window', `${fixtures.url('/slides')}?private`)
  const windowId = await windowIdOf(app, privateUi)

  await runInWindow(app, windowId, 'window.share()')
  await expect(privateUi.getByTestId('screen-share-picker')).toBeVisible()
  await expect(ui.getByTestId('screen-share-picker')).toHaveCount(0)
  await expect.poll(() => rows(privateUi)).toContainEqual({ kind: 'screen', name: 'Entire Screen' })
  const listed = await rows(privateUi)
  // The private slides only (not the regular window's); the fake window and the two regular
  // windows, never a private window.
  expect(listed.filter((row) => row.kind === 'tab')).toEqual([{ kind: 'tab', name: 'Slides' }])
  expect(listed.filter((row) => row.kind === 'window')).toHaveLength(3)

  await privateUi.locator('[data-testid="screen-share-source"][data-kind="tab"]').click()
  await expect(privateUi.getByTestId('screen-share-share')).toHaveAttribute('data-armed', 'true')
  await privateUi.getByTestId('screen-share-share').click()
  await expect
    .poll(() => runInWindow<string | null>(app, windowId, 'window.result'))
    .toBe('ok video')
  await expect(privateUi.getByTestId('screen-share-bar')).toBeVisible()
  await expect(ui.getByTestId('screen-share-bar')).toHaveCount(0)
})

test('a background tab can be shared on macOS only, where it keeps rendering', async () => {
  await launch()
  // The slides were shown, then the meeting opened in front of them in the same window.
  await visitIn(ui, fixtures.url('/slides'))
  await ui.evaluate(
    (url) => window.dainamo.tabs.create({ url, active: true }),
    fixtures.url('/meet'),
  )
  await expect
    .poll(async () => {
      const state = await tabsState(ui)
      const active = state.tabs.find((tab) => tab.id === state.activeTabId)
      return active === undefined ? null : { url: active.url, loading: active.isLoading }
    })
    .toEqual({ url: fixtures.url('/meet'), loading: false })
  // A tab never shown is offered nowhere: Chromium cannot start capturing it.
  await ui.evaluate(
    (url) => window.dainamo.tabs.create({ url, active: false }),
    `${fixtures.url('/slides')}?never-shown`,
  )
  await share()
  await expect(picker()).toBeVisible()
  await expect.poll(() => rows()).toContainEqual({ kind: 'screen', name: 'Entire Screen' })
  const tabs = (await rows()).filter((row) => row.kind === 'tab')
  if (process.platform !== 'darwin') {
    // Windows and Linux stop rendering a hidden tab: none is offered (D-157).
    expect(tabs).toEqual([])
    return
  }
  expect(tabs).toEqual([{ kind: 'tab', name: 'Slides' }])
  await picker().locator('[data-kind="tab"]').click()
  await pressShare()
  await expect.poll(result).toBe('ok video')
  expect(await inMeeting('window.live()')).toBe(1)
})

test('the shared tab says who sees it, and leaving its site ends the share', async () => {
  await launch()
  const slidesUi = await openMeetingAndSlides()
  await share()
  await expect(picker()).toBeVisible()
  await picker().locator('[data-kind="tab"]').click()
  await pressShare()
  await expect.poll(result).toBe('ok video')

  // The shared tab, in its own window: a badge and a bar naming the origin that sees it.
  const slidesTab = slidesUi.locator('[data-testid="tab"][data-active="true"]')
  await expect(slidesTab).toHaveAttribute('data-captured', 'true')
  const capturedBar = slidesUi.getByTestId('screen-share-captured-bar')
  await expect(capturedBar).toBeVisible()
  await expect(slidesUi.getByTestId('screen-share-captured-origin')).toHaveText(fixtures.origin)

  // Within its site the share goes on (the next slide).
  await visitIn(slidesUi, `${fixtures.url('/slides')}?page=2`)
  await expect(capturedBar).toBeVisible()
  expect(await result()).toBe('ok video')

  // Elsewhere (the user's mail, a bank) it ends: the sharing page is reloaded (D-158).
  await visitIn(slidesUi, 'dainamo://newtab/')
  await expect.poll(result).toBeNull()
  await expect(bar()).toHaveCount(0)
  await expect(capturedBar).toHaveCount(0)
  await expect(slidesTab).toHaveAttribute('data-captured', 'false')
})

test('Stop on the shared tab stops the page that shares it', async () => {
  await launch()
  const slidesUi = await openMeetingAndSlides()
  await share()
  await picker().locator('[data-kind="tab"]').click()
  await pressShare()
  await expect.poll(result).toBe('ok video')
  await expect(slidesUi.getByTestId('screen-share-captured-bar')).toContainText(
    'Stopping reloads the sharing page',
  )
  await slidesUi.getByTestId('screen-share-stop').click()
  await expect.poll(result).toBeNull()
  await expect(slidesUi.getByTestId('screen-share-captured-bar')).toHaveCount(0)
})

test('a sandboxed frame at a same-origin URL is refused without the picker', async () => {
  await launch()
  await visitIn(ui, fixtures.url('/embedder'))
  const inFrame = (code: string, gesture: boolean) =>
    app.evaluate(
      async ({ webContents }, { prefix, script, userGesture }) => {
        const page = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith(prefix))
        const frame = page?.mainFrame.frames[0]
        if (frame === undefined) throw new Error('no frame')
        return await frame.executeJavaScript(script, userGesture)
      },
      { prefix: fixtures.url('/embedder'), script: code, userGesture: gesture },
    )
  await expect.poll(() => inFrame('typeof window.share', false)).toBe('function')
  await inFrame('window.share()', true)
  // Chromium (Electron 45) refuses an opaque-origin frame itself, before main sees it
  // (SecurityError); main's own origin checks are the second line (unit-tested, D-156).
  await expect
    .poll(() => inFrame('window.result', false))
    .toMatch(/^err (SecurityError|NotAllowedError)$/)
  await expect(picker()).toHaveCount(0)
})
