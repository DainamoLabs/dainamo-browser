import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  ChromeBookmarksFormatError,
  chromeUserDataDir,
  isChromeProfileId,
  listChromeProfiles,
  parseChromeBookmarks,
  readBoundedFile,
} from './chrome-bookmarks'

const LIMITS = { maxItems: 50_000, maxDepth: 18 }

const folder = (name: string, children: unknown[]) => ({ type: 'folder', name, children })
const url = (name: string, href: string) => ({ type: 'url', name, url: href })

const chromeFile = (roots: Record<string, unknown>) => JSON.stringify({ version: 1, roots })

describe('parseChromeBookmarks', () => {
  it('reads the roots as folders and keeps only web bookmarks', () => {
    const result = parseChromeBookmarks(
      chromeFile({
        bookmark_bar: folder('Bookmarks bar', [
          url('Example', 'https://example.com/'),
          folder('Dev', [url('Docs', 'https://docs.example/'), url('JS', 'javascript:void(0)')]),
          url('Local', 'file:///Users/x/notes.html'),
        ]),
        other: folder('Other bookmarks', [url('O', 'http://o.example/')]),
        synced: folder('Mobile bookmarks', []),
      }),
      LIMITS,
    )
    expect(result.tree).toEqual([
      {
        kind: 'folder',
        title: 'Bookmarks bar',
        children: [
          { kind: 'url', title: 'Example', url: 'https://example.com/' },
          {
            kind: 'folder',
            title: 'Dev',
            children: [{ kind: 'url', title: 'Docs', url: 'https://docs.example/' }],
          },
        ],
      },
      {
        kind: 'folder',
        title: 'Other bookmarks',
        children: [{ kind: 'url', title: 'O', url: 'http://o.example/' }],
      },
    ])
    expect(result).toMatchObject({ bookmarks: 3, folders: 3, skipped: 2 })
  })

  it('ignores malformed nodes and refuses files that are not Chrome bookmarks', () => {
    const result = parseChromeBookmarks(
      chromeFile({
        bookmark_bar: {
          children: [null, 7, 'x', { type: 'url' }, { type: 'url', url: 42 }, { type: 'folder' }],
        },
      }),
      LIMITS,
    )
    expect(result.tree).toEqual([
      {
        kind: 'folder',
        title: 'Bookmarks bar',
        children: [{ kind: 'folder', title: '', children: [] }],
      },
    ])
    for (const text of ['not json', '[]', '{"roots": 5}', 'null']) {
      expect(() => parseChromeBookmarks(text, LIMITS)).toThrow(ChromeBookmarksFormatError)
    }
  })

  it('bounds depth and items', () => {
    let nested: unknown = url('deep', 'https://deep.example/')
    for (let level = 0; level < 40; level += 1) nested = folder(`L${level}`, [nested])
    const deep = parseChromeBookmarks(chromeFile({ bookmark_bar: folder('bar', [nested]) }), {
      maxItems: 100,
      maxDepth: 5,
    })
    expect(deep).toMatchObject({ bookmarks: 0, folders: 5, truncated: true })
    const many = parseChromeBookmarks(
      chromeFile({
        other: folder(
          'o',
          Array.from({ length: 50 }, (_, i) => url(String(i), `https://a.example/${i}`)),
        ),
      }),
      { maxItems: 10, maxDepth: 5 },
    )
    expect(many).toMatchObject({ bookmarks: 9, folders: 1, truncated: true })
  })
})

describe('Chrome profiles on disk', () => {
  let dir: string | undefined

  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
    dir = undefined
  })

  const makeChrome = async () => {
    dir = await mkdtemp(join(tmpdir(), 'dainamo-chrome-'))
    const bookmarks = chromeFile({ bookmark_bar: folder('b', [url('A', 'https://a.example/')]) })
    for (const profile of ['Default', 'Profile 2', 'Profile 10']) {
      await mkdir(join(dir, profile))
      await writeFile(join(dir, profile, 'Bookmarks'), bookmarks)
    }
    // History only; no files at all; folders that are not profiles.
    await mkdir(join(dir, 'Profile 4'))
    await writeFile(join(dir, 'Profile 4', 'History'), '')
    await mkdir(join(dir, 'Profile 3'))
    await mkdir(join(dir, 'Crashpad'))
    await writeFile(
      join(dir, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            Default: { name: 'Work' },
            'Profile 2': { name: 'Home' },
            '../x': { name: 'evil' },
          },
        },
      }),
    )
    return dir
  }

  it('lists profiles with a bookmarks or history file, named from Local State', async () => {
    const userData = await makeChrome()
    expect(await listChromeProfiles(userData, testLogger())).toEqual([
      { id: 'Default', name: 'Work', bookmarks: true, history: false },
      { id: 'Profile 2', name: 'Home', bookmarks: true, history: false },
      { id: 'Profile 4', name: 'Profile 4', bookmarks: false, history: true },
      { id: 'Profile 10', name: 'Profile 10', bookmarks: true, history: false },
    ])
    expect(await listChromeProfiles(join(userData, 'missing'), testLogger())).toEqual([])
  })

  it('lists profiles by folder name when Local State is unreadable', async () => {
    const userData = await makeChrome()
    await writeFile(join(userData, 'Local State'), '{ broken')
    const log = testLogger()
    expect((await listChromeProfiles(userData, log)).map((profile) => profile.name)).toEqual([
      'Default',
      'Profile 2',
      'Profile 4',
      'Profile 10',
    ])
    expect(log.warn).toHaveBeenCalled()
  })

  it('reads files within the size limit', async () => {
    const userData = await makeChrome()
    await writeFile(join(userData, 'big'), Buffer.alloc(2048))
    expect(await readBoundedFile(join(userData, 'big'), 1024)).toBeNull()
    expect(await readBoundedFile(join(userData, 'big'), 4096)).toHaveLength(2048)
    expect(await readBoundedFile(userData, 4096)).toBeNull()
    expect(await readBoundedFile(join(userData, 'missing'), 4096)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'refuses a FIFO instead of waiting for a writer',
    async () => {
      const userData = await makeChrome()
      const fifo = join(userData, 'Default', 'pipe')
      execFileSync('mkfifo', [fifo])
      expect(await readBoundedFile(fifo, 4096)).toBeNull()
    },
    2000,
  )

  it('accepts only Chrome profile folder names', () => {
    for (const id of ['Default', 'Profile 1', 'Profile 1234', 'Guest Profile']) {
      expect(isChromeProfileId(id)).toBe(true)
    }
    for (const id of [
      '',
      '..',
      '../Default',
      'Default/../x',
      'Profile',
      'Profile 12345',
      'System',
    ]) {
      expect(isChromeProfileId(id)).toBe(false)
    }
  })

  it('knows where Chrome keeps its profiles', () => {
    expect(chromeUserDataDir('darwin', '/Users/u', {})).toBe(
      '/Users/u/Library/Application Support/Google/Chrome',
    )
    expect(chromeUserDataDir('linux', '/home/u', {})).toBe('/home/u/.config/google-chrome')
    expect(chromeUserDataDir('linux', '/home/u', { XDG_CONFIG_HOME: '/cfg' })).toBe(
      '/cfg/google-chrome',
    )
    expect(chromeUserDataDir('win32', 'C:\\Users\\u', {})).toBeNull()
    expect(
      chromeUserDataDir('win32', 'C:\\Users\\u', { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }),
    ).toBe('C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data')
  })
})
