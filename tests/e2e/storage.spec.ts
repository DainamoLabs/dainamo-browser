import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from '@playwright/test'
import { FixtureServer } from './support/fixture-server'
import {
  browserUi,
  createProfileDir,
  launchApp,
  projectRoot,
  type LaunchedApp,
} from './support/launch'
import { runInActiveTab, runInTabWithUrl, tabsState } from './support/tabs'

/** In Node, the electron package exports the path of its binary. */
const electronBinary = createRequire(import.meta.url)('electron') as string

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let profile: string
const running: LaunchedApp[] = []

test.beforeEach(async () => {
  profile = await createProfileDir()
})

test.afterEach(async () => {
  for (const launched of running.splice(0)) await launched.close().catch(() => undefined)
  await rm(profile, { recursive: true, force: true })
})

const databasePath = () => join(profile, 'profile', 'dainamo.db')

/** Opens the profile database from the test (the app must not be running). */
const withDatabase = <T>(run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(databasePath())
  try {
    return run(db)
  } finally {
    db.close()
  }
}

const launch = async (): Promise<{ launched: LaunchedApp; ui: Page }> => {
  const launched = await launchApp({ userDataDir: profile })
  running.push(launched)
  const ui = await browserUi(launched.app)
  await expect(ui.getByTestId('tab')).toHaveCount(1)
  return { launched, ui }
}

const quit = async (launched: LaunchedApp) => {
  running.splice(running.indexOf(launched), 1)
  await launched.close()
}

const logText = () => readFile(join(profile, 'logs', 'main.log'), 'utf8').catch(() => '')

const hintFor = async (ui: Page, text: string) => {
  await ui.getByTestId('address-bar').click()
  await ui.getByTestId('address-bar').fill(text)
  return ui.getByTestId('address-hint')
}

test('creates a migrated profile database', async () => {
  const { launched } = await launch()
  await quit(launched)
  withDatabase((db) => {
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 16 })
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => (row as { name: string }).name)
    expect(tables).toEqual([
      'adblock_exceptions',
      'ai_conversations',
      'ai_messages',
      'ai_page_consents',
      'ai_provider_keys',
      'ai_providers',
      'ai_tab_list_consents',
      'bookmarks',
      'downloads',
      'favicon_images',
      'favicon_pages',
      'history_urls',
      'history_visits',
      'logins',
      'logins_never_saved',
      'muted_sites',
      'session_tab_groups',
      'session_tabs',
      'session_windows',
      'settings',
      'shortcuts',
      'site_permissions',
      'sqlite_sequence',
    ])
  })
})

test('settings persist across restarts, and invalid values fall back to defaults', async () => {
  const first = await launch()
  await quit(first.launched)
  withDatabase((db) => {
    db.prepare('INSERT INTO settings VALUES (?, ?, 1)').run(
      'search.engine',
      JSON.stringify({ kind: 'preset', id: 'google' }),
    )
  })

  const second = await launch()
  await expect(await hintFor(second.ui, 'hello world')).toHaveText('Search Google')
  await quit(second.launched)

  withDatabase((db) => {
    db.prepare("UPDATE settings SET value = ? WHERE key = 'search.engine'").run(
      JSON.stringify({ kind: 'preset', id: 'altavista' }),
    )
  })
  const third = await launch()
  await expect(await hintFor(third.ui, 'hello world')).toHaveText('Search DuckDuckGo')
  await quit(third.launched)
  const log = await logText()
  expect(log).toContain('invalid stored setting')
  expect(log).toContain('search.engine')
  expect(log).not.toContain('altavista')
})

test('an unreadable profile database is moved aside and the browser still starts', async () => {
  await mkdir(join(profile, 'profile'), { recursive: true })
  const garbage = 'definitely not sqlite '.repeat(200)
  await writeFile(databasePath(), garbage)

  const { launched } = await launch()
  await quit(launched)
  const files = await readdir(join(profile, 'profile'))
  const aside = files.find((file) => /^dainamo\.db\.corrupt-\d+$/.test(file))
  expect(aside).toBeDefined()
  expect(await readFile(join(profile, 'profile', aside ?? ''), 'utf8')).toBe(garbage)
  withDatabase((db) => {
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 16 })
  })
})

test('a profile from a newer version is left untouched', async () => {
  await mkdir(join(profile, 'profile'), { recursive: true })
  withDatabase((db) => {
    db.exec('CREATE TABLE from_the_future (x); PRAGMA user_version = 99')
  })

  // Launched without Playwright: the app shows a blocking error dialog before it is ready to
  // be driven, so it is observed through its log and then killed.
  const child = spawn(electronBinary, [projectRoot, `--user-data-dir=${profile}`], {
    cwd: projectRoot,
    stdio: 'ignore',
  })
  try {
    await expect.poll(logText, { timeout: 15_000 }).toContain('newer version')
    const log = await logText()
    expect(log).not.toContain('applied migration')
    expect(log).not.toContain('moving it aside')
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve))
    child.kill('SIGKILL')
    await exited
  }

  withDatabase((db) => {
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 })
    expect(db.prepare('SELECT name FROM sqlite_master').all()).toEqual([
      { name: 'from_the_future' },
    ])
  })
})

test.describe('favicon store', () => {
  let fixtures: FixtureServer

  test.beforeEach(async () => {
    fixtures = await FixtureServer.start({
      '/iconpage': `<!doctype html><title>Icon page</title><link rel="icon" href="/icon.png">`,
      '/icon.png': { body: PNG, type: 'image/png' },
    })
  })

  test.afterEach(async () => {
    await fixtures.stop()
  })

  const iconRequests = () => fixtures.requests.filter((r) => r.path === '/icon.png').length

  /** Loads `<origin>/_favicon?url=<pageUrl>` as an image; resolves 'loaded' or 'error'. */
  const imageProbe = (pageUrl: string, origin: string) =>
    `new Promise((resolve) => {
      const image = new Image()
      image.onload = () => resolve('loaded')
      image.onerror = () => resolve('error')
      image.src = ${JSON.stringify(origin)} + '/_favicon?url=' + encodeURIComponent(${JSON.stringify(pageUrl)})
    })`

  const fetchFavicon = (pageUrl: string) =>
    `fetch('/_favicon?url=' + encodeURIComponent(${JSON.stringify(pageUrl)})).then(async (r) => [
      r.status, r.headers.get('content-type'), r.headers.get('content-security-policy'),
      [...new Uint8Array(await r.arrayBuffer())].length])`

  test('icons survive a restart and are served to internal pages only', async () => {
    const pageUrl = fixtures.url('/iconpage')
    const first = await launch()
    await first.ui.evaluate((url) => window.dainamo.tabs.create({ url }), pageUrl)
    await expect
      .poll(async () => (await tabsState(first.ui)).tabs.find((t) => t.url === pageUrl)?.favicon)
      .toMatch(/^data:image\/png;base64,/)
    expect(iconRequests()).toBe(1)

    // A web page cannot probe it: an <img> would reveal a visited page by load vs error.
    expect(await runInActiveTab(first.launched.app, imageProbe(pageUrl, 'dainamo://history'))).toBe(
      'error',
    )
    await quit(first.launched)

    // …the next launch shows the stored icon without fetching it again…
    const second = await launch()
    await second.ui.evaluate((url) => window.dainamo.tabs.create({ url }), pageUrl)
    await expect
      .poll(async () => (await tabsState(second.ui)).tabs.find((t) => t.url === pageUrl)?.favicon)
      .toMatch(/^data:image\/png;base64,/)
    expect(iconRequests()).toBe(1)

    // …and internal pages get it same-origin, locked down in case it is opened directly.
    await second.ui.evaluate(() => window.dainamo.tabs.create({ url: 'dainamo://history/' }))
    await expect
      .poll(() =>
        second.launched.app.evaluate(({ webContents }) =>
          webContents.getAllWebContents().some((wc) => wc.getURL() === 'dainamo://history/'),
        ),
      )
      .toBe(true)
    await expect
      .poll(() => runInTabWithUrl(second.launched.app, 'dainamo://history/', fetchFavicon(pageUrl)))
      .toEqual([
        200,
        'image/png',
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        PNG.length,
      ])
    // The same <img> probe loads from an internal page, so the web-page probe above is real.
    expect(
      await runInTabWithUrl(second.launched.app, 'dainamo://history/', imageProbe(pageUrl, '')),
    ).toBe('loaded')
    expect(
      await runInTabWithUrl(
        second.launched.app,
        'dainamo://history/',
        fetchFavicon('https://never-visited.example/'),
      ),
    ).toEqual([404, 'text/plain; charset=utf-8', null, expect.any(Number)])
  })
})

test('a page flooding favicon changes cannot fill the disk', async () => {
  const fixtures = await FixtureServer.start({
    // Sets a new ~60 KB inline icon as fast as it can.
    '/flood': `<!doctype html><title>Flood</title><link id="icon" rel="icon"><script>
      const filler = 'A'.repeat(80_000)
      let n = 0
      setInterval(() => {
        n += 1
        document.getElementById('icon').href =
          'data:image/png;base64,' + btoa(String(n).padStart(9, '0')) + filler
      }, 0)
    </script>`,
  })
  try {
    const { launched, ui } = await launch()
    const floodUrl = fixtures.url('/flood')
    await ui.evaluate((url) => window.dainamo.tabs.create({ url }), floodUrl)
    // The icon keeps changing in the UI the whole time…
    const seen = new Set<string>()
    const until = Date.now() + 3_000
    while (Date.now() < until) {
      const icon = (await tabsState(ui)).tabs.find((t) => t.url === floodUrl)?.favicon
      if (icon) seen.add(icon)
      await ui.waitForTimeout(100)
    }
    expect(seen.size).toBeGreaterThan(5)
    await quit(launched)
  } finally {
    await fixtures.stop()
  }
  // …but the store keeps only the latest icon, and the profile stays small.
  const icons = withDatabase(
    (db) => db.prepare('SELECT COUNT(*) AS n FROM favicon_images').get() as { n: number },
  )
  expect(icons.n).toBeLessThanOrEqual(1)
  let total = 0
  for (const file of await readdir(join(profile, 'profile'))) {
    total += (await stat(join(profile, 'profile', file))).size
  }
  expect(total).toBeLessThan(8 * 1024 * 1024)
})
