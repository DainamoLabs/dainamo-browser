import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserLocations,
  detectBrowsers,
  parseProfilesIni,
  resolveProfile,
  type BrowserLocations,
} from './browser-sources'

let home: string
const log = { warn: vi.fn() }
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dainamo-home-'))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const touch = async (path: string, content = 'x') => {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

describe('browserLocations (D-072)', () => {
  it('knows where each platform keeps profiles', () => {
    expect(browserLocations('darwin', '/Users/u', {})).toEqual({
      chrome: '/Users/u/Library/Application Support/Google/Chrome',
      firefox: [{ dir: '/Users/u/Library/Application Support/Firefox', label: '' }],
      safari: '/Users/u/Library/Safari',
    })
    const linux = browserLocations('linux', '/home/u', { XDG_CONFIG_HOME: '/cfg' })
    expect(linux.safari).toBeNull()
    expect(linux.firefox.map(({ dir, label }) => `${label}:${dir}`)).toEqual([
      ':/home/u/.mozilla/firefox',
      ':/cfg/mozilla/firefox',
      'Snap:/home/u/snap/firefox/common/.mozilla/firefox',
      'Flatpak:/home/u/.var/app/org.mozilla.firefox/.mozilla/firefox',
    ])
    expect(browserLocations('win32', 'C:\\Users\\u', {}).firefox).toEqual([])
  })
})

describe('parseProfilesIni', () => {
  it('lists profiles with the installation default first', () => {
    const profiles = parseProfilesIni(
      [
        '[General]',
        'StartWithLastProfile=1',
        '',
        '[Profile0]',
        'Name=default',
        'IsRelative=1',
        'Path=Profiles/abc.default',
        '',
        '[Profile1]',
        'Name=work',
        'IsRelative=1',
        'Path=Profiles/def.default-release',
        '',
        '[Profile2]',
        'Name=elsewhere',
        'IsRelative=0',
        'Path=relative/but/says/absolute',
        '',
        '[Install4F96D1932A9F858E]',
        'Default=Profiles/def.default-release',
      ].join('\r\n'),
      '/ff',
    )
    expect(profiles).toEqual([
      {
        section: 'Profile1',
        name: 'work',
        path: join('/ff', 'Profiles', 'def.default-release'),
        isDefault: true,
      },
      {
        section: 'Profile0',
        name: 'default',
        path: join('/ff', 'Profiles', 'abc.default'),
        isDefault: false,
      },
    ])
  })
})

describe('detectBrowsers and resolveProfile', () => {
  const locations = (): BrowserLocations => ({
    chrome: join(home, 'chrome'),
    firefox: [{ dir: join(home, 'firefox'), label: '' }],
    safari: join(home, 'Safari'),
  })

  it('finds nothing in an empty home folder', async () => {
    await expect(detectBrowsers(locations(), log)).resolves.toEqual([])
  })

  it('lists browsers with data and resolves their files again from an id', async () => {
    await touch(join(home, 'chrome', 'Default', 'History'))
    await touch(
      join(home, 'firefox', 'profiles.ini'),
      '[Profile0]\nName=default\nPath=p/one\n[Profile1]\nName=gone\nPath=p/two\n',
    )
    await touch(join(home, 'firefox', 'p', 'one', 'places.sqlite'))
    await touch(join(home, 'Safari', 'Bookmarks.plist'))

    const browsers = await detectBrowsers(locations(), log)
    expect(browsers).toEqual([
      {
        browser: 'chrome',
        status: 'ready',
        profiles: [{ id: 'Default', name: 'Default', bookmarks: false, history: true }],
      },
      {
        browser: 'firefox',
        status: 'ready',
        profiles: [{ id: '0:Profile0', name: 'default', bookmarks: true, history: true }],
      },
      {
        browser: 'safari',
        status: 'ready',
        profiles: [{ id: 'default', name: 'Safari', bookmarks: true, history: false }],
      },
    ])

    await expect(resolveProfile(locations(), 'chrome', 'Default', log)).resolves.toEqual({
      bookmarks: null,
      history: {
        kind: 'history',
        format: 'chrome-history',
        path: join(home, 'chrome', 'Default', 'History'),
      },
    })
    await expect(resolveProfile(locations(), 'firefox', '0:Profile0', log)).resolves.toMatchObject({
      history: { path: join(home, 'firefox', 'p', 'one', 'places.sqlite') },
    })
  })

  it.each([
    ['chrome', '../Default'],
    ['chrome', 'Profile 9'],
    ['firefox', '0:Profile1'],
    ['firefox', '../../etc'],
    ['firefox', '9:Profile0'],
    ['safari', 'other'],
  ] as const)('resolves %s profile %j to nothing', async (browser, id) => {
    await touch(join(home, 'chrome', 'Default', 'Bookmarks'))
    await touch(join(home, 'firefox', 'profiles.ini'), '[Profile0]\nPath=p\n[Profile1]\nPath=q\n')
    await touch(join(home, 'firefox', 'p', 'places.sqlite'))
    await expect(
      resolveProfile({ ...locations(), safari: null }, browser, id, log),
    ).resolves.toBeNull()
  })
})
