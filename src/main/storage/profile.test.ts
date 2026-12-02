import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openProfileStorage, type ProfileStorage } from './profile'
import { testLogger } from './testing'

const png = { mimeType: 'image/png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }

let dir: string
let storage: ProfileStorage

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-profile-'))
  storage = await openProfileStorage(dir, testLogger())
})

afterEach(async () => {
  storage.close()
  await rm(dir, { recursive: true, force: true })
})

/** Visits `url` and links a favicon to it, as browsing does. */
const visitWithIcon = async (url: string) => {
  const icon = `${new URL(url).origin}/icon.png`
  await storage.history.recordVisit(url, '')
  await storage.favicons.saveIcon(icon, png)
  await storage.favicons.linkPage(url, icon)
}

const hasIcon = async (url: string) => (await storage.favicons.iconForPage(url)) !== null

describe('profile storage: favicon links after clearing history', () => {
  it('keeps them for bookmarks and user-chosen shortcuts, not for default shortcuts', async () => {
    const defaultShortcut = 'https://www.youtube.com/'
    const userShortcut = 'https://mine.example/'
    const repointedDefault = 'https://github.com/dainamo'
    const bookmarked = 'https://marked.example/'
    const plain = 'https://plain.example/'

    await storage.shortcuts.add({ url: userShortcut, title: 'Mine' })
    const github = (await storage.shortcuts.list()).find((s) => s.url === 'https://github.com/')
    if (github === undefined) throw new Error('missing default')
    await storage.shortcuts.update(github.id, { url: repointedDefault })
    await storage.bookmarks.bookmarkPage(bookmarked, 'Marked')
    for (const url of [defaultShortcut, userShortcut, repointedDefault, bookmarked, plain]) {
      await visitWithIcon(url)
      expect(await hasIcon(url), url).toBe(true)
    }

    await storage.history.clear('all')

    // A default tile must not reveal that its site was visited.
    expect(await hasIcon(defaultShortcut)).toBe(false)
    expect(await hasIcon(plain)).toBe(false)
    expect(await hasIcon(userShortcut)).toBe(true)
    expect(await hasIcon(repointedDefault)).toBe(true)
    expect(await hasIcon(bookmarked)).toBe(true)

    // Removing the user's shortcut (not in history any more) forgets its icon link too.
    const mine = (await storage.shortcuts.list()).find((s) => s.url === userShortcut)
    if (mine === undefined) throw new Error('missing shortcut')
    await storage.shortcuts.remove(mine.id)
    await expect.poll(() => hasIcon(userShortcut)).toBe(false)
  })
})

describe('profile storage: deleting a big bookmark folder', () => {
  it('forgets the icon links of thousands of released pages in one pass, quickly', async () => {
    const icon = 'https://icons.example/icon.png'
    await storage.favicons.saveIcon(icon, png)
    const tree = (prefix: string) =>
      Array.from({ length: 5000 }, (_, index) => ({
        kind: 'url' as const,
        title: `${prefix} ${String(index)}`,
        url: `https://${prefix}.example/${String(index)}`,
      }))
    const doomed = await storage.bookmarks.importTree('Doomed', tree('doomed'))
    await storage.bookmarks.importTree('Kept', tree('kept'))
    for (const item of [...tree('doomed'), ...tree('kept')]) {
      await storage.favicons.linkPage(item.url, icon)
    }

    const started = performance.now()
    await storage.bookmarks.remove(doomed.folder.id)
    await expect.poll(() => hasIcon('https://doomed.example/4999'), { timeout: 5000 }).toBe(false)
    // One release for the whole folder. Per-URL work rebuilt the saved set 5,000 times (~9 s).
    expect(performance.now() - started).toBeLessThan(1500)
    expect(await hasIcon('https://doomed.example/0')).toBe(false)
    expect(await hasIcon('https://kept.example/0')).toBe(true)
    expect(await hasIcon('https://kept.example/4999')).toBe(true)
    // The setup's 10,000 single-link commits alone took most of the default 5 s on a Windows
    // CI runner; the removal itself is held to the 1.5 s above.
  }, 30_000)
})
