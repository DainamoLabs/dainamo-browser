import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SettingKey, Settings } from '@shared/settings/schema'
import { defaultSettings } from '@shared/settings/schema'
import { WallpaperRejectedError } from '../../services/wallpaper'
import { NavigationRefused } from '../../tabs/errors'
import { DialogAlreadyOpenError } from '../../windows/dialog-guard'
import { registerNewTabHandlers, type NewTabHandlerDeps } from './new-tab'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let ipc: TestRouter
let stored: Settings
let wallpaperVersion: string | null
/** When set, the next wallpaper.current() waits for it (a slow disk). */
let slowDisk: Promise<void> | null = null

const navigateFromTab = vi.fn<NewTabHandlerDeps['navigateFromTab']>((contentsId, input) => {
  if (input.startsWith('file:')) throw new NavigationRefused('refused')
  return contentsId === SENDERS.newtab
})
const pickImage = vi.fn<NewTabHandlerDeps['pickImage']>(() => Promise.resolve('/tmp/photo.png'))
const settings = {
  get: <K extends SettingKey>(key: K): Settings[K] => stored[key],
  set: vi.fn(<K extends SettingKey>(key: K, value: Settings[K]) => {
    stored = { ...stored, [key]: value }
    return Promise.resolve()
  }),
}
const wallpaper = {
  current: async () => {
    const version = wallpaperVersion
    // Only the next call is slow.
    const gate = slowDisk
    slowDisk = null
    if (gate !== null) await gate
    return version === null ? null : { version }
  },
  replace: vi.fn((path: string) => {
    if (path.endsWith('.txt')) return Promise.reject(new WallpaperRejectedError('unsupported'))
    if (path.endsWith('.huge')) return Promise.reject(new WallpaperRejectedError('too-large'))
    wallpaperVersion = 'abc'
    return Promise.resolve({ version: 'abc' })
  }),
  remove: vi.fn(() => {
    wallpaperVersion = null
    slowDisk = null
    return Promise.resolve()
  }),
}

beforeEach(() => {
  vi.clearAllMocks()
  stored = defaultSettings()
  wallpaperVersion = null
  ipc = createTestRouter()
  registerNewTabHandlers(ipc.router, { navigateFromTab, settings, wallpaper, pickImage })
})

const defaults = {
  showShortcuts: true,
  showAiElements: true,
  showWallpaper: false,
  wallpaper: null,
}

describe('new-tab IPC handlers', () => {
  it("navigates the page's own tab to its input", async () => {
    await expect(
      ipc.call('newtab:navigate', SENDERS.newtab, { input: 'example.com' }),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(navigateFromTab).toHaveBeenCalledWith(SENDERS.newtab, 'example.com')
  })

  it('refuses input that must not load', async () => {
    await expect(
      ipc.call('newtab:navigate', SENDERS.newtab, { input: 'file:///etc/hosts' }),
    ).resolves.toMatchObject(invalid)
  })

  it('reads and toggles the three new-tab settings', async () => {
    await expect(ipc.call('newtab:get-preferences', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: defaults,
    })
    await expect(
      ipc.call('newtab:set-preference', SENDERS.newtab, {
        key: 'newTab.showShortcuts',
        value: false,
      }),
    ).resolves.toEqual({ ok: true, value: { ...defaults, showShortcuts: false } })
    expect(stored['newTab.showShortcuts']).toBe(false)
  })

  it('never answers a toggle with settings older than an earlier answer', async () => {
    let finishDisk: () => void = () => undefined
    slowDisk = new Promise((resolve) => {
      finishDisk = resolve
    })
    const first = ipc.call('newtab:set-preference', SENDERS.newtab, {
      key: 'newTab.showShortcuts',
      value: false,
    })
    // Let the first call reach the slow disk before the second one starts.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(
      ipc.call('newtab:set-preference', SENDERS.newtab, {
        key: 'newTab.showAiElements',
        value: false,
      }),
    ).resolves.toMatchObject({ value: { showShortcuts: false, showAiElements: false } })
    finishDisk()
    // The slow first answer arrives last, so it must include the second change.
    await expect(first).resolves.toMatchObject({
      value: { showShortcuts: false, showAiElements: false },
    })
  })

  it.each([
    { key: 'search.engine', value: false },
    { key: 'downloads.directory', value: true },
    { key: 'newTab.showWallpaper', value: 'yes' },
    { key: 'newTab.showWallpaper' },
    { key: '__proto__', value: true },
  ])('refuses to set %j', async (payload) => {
    await expect(ipc.call('newtab:set-preference', SENDERS.newtab, payload)).resolves.toMatchObject(
      invalid,
    )
    expect(settings.set).not.toHaveBeenCalled()
  })

  it('copies a chosen image and shows it; a cancelled dialog changes nothing', async () => {
    pickImage.mockResolvedValueOnce(null)
    await expect(ipc.call('newtab:choose-wallpaper', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: { outcome: 'cancelled', preferences: defaults },
    })
    expect(wallpaper.replace).not.toHaveBeenCalled()

    await expect(ipc.call('newtab:choose-wallpaper', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: {
        outcome: 'chosen',
        preferences: { ...defaults, showWallpaper: true, wallpaper: { version: 'abc' } },
      },
    })
    expect(pickImage).toHaveBeenLastCalledWith(SENDERS.newtab)
    expect(wallpaper.replace).toHaveBeenCalledWith('/tmp/photo.png')

    // Hiding keeps the image; removing deletes it.
    await ipc.call('newtab:set-preference', SENDERS.newtab, {
      key: 'newTab.showWallpaper',
      value: false,
    })
    expect(wallpaper.remove).not.toHaveBeenCalled()
    await expect(ipc.call('newtab:remove-wallpaper', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: defaults,
    })
    expect(wallpaper.remove).toHaveBeenCalledTimes(1)
  })

  it('reports rejected images without changing the settings', async () => {
    for (const [path, outcome] of [
      ['/tmp/notes.txt', 'unsupported'],
      ['/tmp/photo.huge', 'too-large'],
    ] as const) {
      pickImage.mockResolvedValueOnce(path)
      await expect(ipc.call('newtab:choose-wallpaper', SENDERS.newtab)).resolves.toEqual({
        ok: true,
        value: { outcome, preferences: defaults },
      })
    }
    expect(settings.set).not.toHaveBeenCalled()
  })

  it('refuses while the window already shows a file dialog (one per window)', async () => {
    pickImage.mockRejectedValueOnce(new DialogAlreadyOpenError())
    await expect(ipc.call('newtab:choose-wallpaper', SENDERS.newtab)).resolves.toMatchObject(
      invalid,
    )
    expect(wallpaper.replace).not.toHaveBeenCalled()
    expect(settings.set).not.toHaveBeenCalled()
  })

  it('rejects callers that are not tabs', async () => {
    pickImage.mockResolvedValueOnce(undefined)
    await expect(ipc.call('newtab:choose-wallpaper', SENDERS.newtab)).resolves.toMatchObject(
      forbidden,
    )
    navigateFromTab.mockReturnValueOnce(false)
    await expect(
      ipc.call('newtab:navigate', SENDERS.newtab, { input: 'example.com' }),
    ).resolves.toMatchObject(forbidden)
  })

  it.each([
    ['newtab:navigate', { input: '' }],
    ['newtab:navigate', { input: 'x'.repeat(8193) }],
    ['newtab:navigate', { input: 'a', tabId: 1 }],
    ['newtab:choose-wallpaper', { path: '/etc/passwd' }],
    ['newtab:remove-wallpaper', {}],
  ])('rejects malformed %s payload %j', async (channel, payload) => {
    await expect(ipc.call(channel, SENDERS.newtab, payload)).resolves.toMatchObject(invalid)
    expect(navigateFromTab).not.toHaveBeenCalled()
    expect(pickImage).not.toHaveBeenCalled()
    expect(wallpaper.remove).not.toHaveBeenCalled()
  })

  it('shares the customization, but not navigation, with the settings page', async () => {
    await expect(
      ipc.call('newtab:navigate', SENDERS.settings, { input: 'example.com' }),
    ).resolves.toMatchObject(forbidden)
    await expect(ipc.call('newtab:get-preferences', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: defaults,
    })
    await expect(
      ipc.call('newtab:set-preference', SENDERS.settings, {
        key: 'newTab.showAiElements',
        value: false,
      }),
    ).resolves.toEqual({ ok: true, value: { ...defaults, showAiElements: false } })
    await expect(ipc.call('newtab:choose-wallpaper', SENDERS.settings)).resolves.toMatchObject({
      ok: true,
      value: { outcome: 'chosen' },
    })
    expect(pickImage).toHaveBeenLastCalledWith(SENDERS.settings)
    await expect(ipc.call('newtab:remove-wallpaper', SENDERS.settings)).resolves.toMatchObject({
      ok: true,
    })
    expect(navigateFromTab).not.toHaveBeenCalled()
  })

  it('is not available to the browser UI or other internal pages', async () => {
    for (const sender of [
      SENDERS.chrome,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.downloads,
      SENDERS.unknown,
    ]) {
      await expect(
        ipc.call('newtab:navigate', sender, { input: 'example.com' }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('newtab:get-preferences', sender)).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('newtab:set-preference', sender, { key: 'newTab.showWallpaper', value: true }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('newtab:choose-wallpaper', sender)).resolves.toMatchObject(forbidden)
      await expect(ipc.call('newtab:remove-wallpaper', sender)).resolves.toMatchObject(forbidden)
    }
    expect(navigateFromTab).not.toHaveBeenCalled()
    expect(pickImage).not.toHaveBeenCalled()
    expect(settings.set).not.toHaveBeenCalled()
    expect(wallpaper.remove).not.toHaveBeenCalled()
  })
})
