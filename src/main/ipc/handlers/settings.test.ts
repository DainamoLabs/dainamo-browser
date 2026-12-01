import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSettingsService, type SettingsService } from '../../services/settings'
import { createSettingsRepository } from '../../storage/settings-repository'
import { openTestDatabase, testLogger } from '../../storage/testing'
import { DialogAlreadyOpenError } from '../../windows/dialog-guard'
import { registerSettingsHandlers, type SettingsHandlerDeps } from './settings'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let ipc: TestRouter
let settings: SettingsService
const chooseDirectory = vi.fn<SettingsHandlerDeps['chooseDirectory']>(() =>
  Promise.resolve('/Users/someone/Downloads/Dainamo'),
)
const clearBrowsingData = vi.fn<SettingsHandlerDeps['clearBrowsingData']>(() => Promise.resolve())

beforeEach(async () => {
  vi.clearAllMocks()
  const db = openTestDatabase()
  settings = await createSettingsService(createSettingsRepository(db, testLogger()), testLogger())
  ipc = createTestRouter()
  registerSettingsHandlers(ipc.router, { settings, chooseDirectory, clearBrowsingData })
})

const kagi = { kind: 'custom', name: 'Kagi', template: 'https://kagi.com/search?q=%s' } as const

describe('settings IPC handlers', () => {
  it('reads every setting', async () => {
    await expect(ipc.call('settings:get-all', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: settings.current(),
    })
  })

  it('stores valid values and answers with every setting', async () => {
    await expect(
      ipc.call('settings:set', SENDERS.settings, { key: 'search.engine', value: kagi }),
    ).resolves.toMatchObject({ ok: true, value: { 'search.engine': kagi } })
    await expect(
      ipc.call('settings:set', SENDERS.settings, { key: 'startup.behavior', value: 'restore' }),
    ).resolves.toMatchObject({
      ok: true,
      value: { 'search.engine': kagi, 'startup.behavior': 'restore' },
    })
    await ipc.call('settings:set', SENDERS.settings, {
      key: 'downloads.askWhereToSave',
      value: true,
    })
    expect(settings.get('search.engine')).toEqual(kagi)
    expect(settings.get('downloads.askWhereToSave')).toBe(true)
  })

  it('stores each theme (D-059)', async () => {
    for (const value of ['light', 'system', 'dark'] as const) {
      await expect(
        ipc.call('settings:set', SENDERS.settings, { key: 'appearance.theme', value }),
      ).resolves.toMatchObject({ ok: true, value: { 'appearance.theme': value } })
      expect(settings.get('appearance.theme')).toBe(value)
    }
  })

  it.each([
    { key: 'search.engine', value: { kind: 'preset', id: 'altavista' } },
    { key: 'search.engine', value: { ...kagi, template: 'javascript:alert(%s)' } },
    { key: 'search.engine', value: { ...kagi, template: 'file:///tmp/%s' } },
    { key: 'search.engine', value: { ...kagi, template: 'https://kagi.com/search' } },
    { key: 'search.engine', value: { ...kagi, name: '' } },
    { key: 'search.engine', value: { ...kagi, extra: true } },
    { key: 'startup.behavior', value: 'everything' },
    { key: 'downloads.askWhereToSave', value: 'yes' },
    { key: 'newTab.showShortcuts' },
    { key: 'appearance.theme', value: 'neon' },
    { key: 'appearance.theme', value: 'Light' },
  ])('refuses the invalid value %j and stores nothing', async (payload) => {
    const before = settings.current()
    await expect(ipc.call('settings:set', SENDERS.settings, payload)).resolves.toMatchObject(
      invalid,
    )
    expect(settings.current()).toBe(before)
  })

  it.each([
    // The downloads folder only ever comes from the native dialog, never from a page.
    { key: 'downloads.directory', value: '/etc' },
    { key: '__proto__', value: true },
    { key: 'toString', value: true },
    { key: 'search.engine', value: kagi, extra: 1 },
    'search.engine',
    undefined,
  ])('refuses the request %j', async (payload) => {
    const before = settings.current()
    await expect(ipc.call('settings:set', SENDERS.settings, payload)).resolves.toMatchObject(
      invalid,
    )
    expect(settings.current()).toBe(before)
  })

  it('resets a setting to its default', async () => {
    await settings.set('downloads.directory', '/tmp/somewhere')
    await expect(
      ipc.call('settings:reset', SENDERS.settings, { key: 'downloads.directory' }),
    ).resolves.toMatchObject({ ok: true, value: { 'downloads.directory': null } })
    await expect(
      ipc.call('settings:reset', SENDERS.settings, { key: '__proto__' }),
    ).resolves.toMatchObject(invalid)
  })

  it('stores the folder the user picked in the native dialog; a cancel changes nothing', async () => {
    chooseDirectory.mockResolvedValueOnce(null)
    await expect(
      ipc.call('settings:choose-download-directory', SENDERS.settings),
    ).resolves.toMatchObject({
      ok: true,
      value: { outcome: 'cancelled', settings: { 'downloads.directory': null } },
    })
    await expect(
      ipc.call('settings:choose-download-directory', SENDERS.settings),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        outcome: 'chosen',
        settings: { 'downloads.directory': '/Users/someone/Downloads/Dainamo' },
      },
    })
    expect(chooseDirectory).toHaveBeenLastCalledWith(SENDERS.settings)
    expect(settings.get('downloads.directory')).toBe('/Users/someone/Downloads/Dainamo')
    // The page cannot name a path.
    await expect(
      ipc.call('settings:choose-download-directory', SENDERS.settings, { path: '/etc' }),
    ).resolves.toMatchObject(invalid)
  })

  it('refuses while the window already shows a file dialog, and callers that are not tabs', async () => {
    chooseDirectory.mockRejectedValueOnce(new DialogAlreadyOpenError())
    await expect(
      ipc.call('settings:choose-download-directory', SENDERS.settings),
    ).resolves.toMatchObject(invalid)
    chooseDirectory.mockResolvedValueOnce(undefined)
    await expect(
      ipc.call('settings:choose-download-directory', SENDERS.settings),
    ).resolves.toMatchObject(forbidden)
    expect(settings.get('downloads.directory')).toBeNull()
  })

  it('clears browsing data', async () => {
    const request = { range: 'last-day', history: true, siteData: true, cache: false }
    await expect(
      ipc.call('settings:clear-browsing-data', SENDERS.settings, request),
    ).resolves.toEqual({ ok: true, value: undefined })
    expect(clearBrowsingData).toHaveBeenCalledWith(request)
  })

  it.each([
    { range: 'all', history: false, siteData: false, cache: false },
    { range: 'forever', history: true, siteData: false, cache: false },
    { range: 'all', history: true },
    { range: 'all', history: true, siteData: true, cache: true, settings: true },
    { range: 'all', history: 'yes', siteData: false, cache: false },
  ])('refuses the clear request %j', async (payload) => {
    await expect(
      ipc.call('settings:clear-browsing-data', SENDERS.settings, payload),
    ).resolves.toMatchObject(invalid)
    expect(clearBrowsingData).not.toHaveBeenCalled()
  })

  it('is not available to the browser UI, other internal pages or unknown senders', async () => {
    const before = settings.current()
    for (const sender of [
      SENDERS.chrome,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.newtab,
      SENDERS.downloads,
      SENDERS.unknown,
    ]) {
      await expect(ipc.call('settings:get-all', sender)).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('settings:set', sender, { key: 'search.engine', value: kagi }),
      ).resolves.toMatchObject(forbidden)
      await expect(
        ipc.call('settings:reset', sender, { key: 'search.engine' }),
      ).resolves.toMatchObject(forbidden)
      await expect(ipc.call('settings:choose-download-directory', sender)).resolves.toMatchObject(
        forbidden,
      )
      await expect(
        ipc.call('settings:clear-browsing-data', sender, {
          range: 'all',
          history: true,
          siteData: true,
          cache: true,
        }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(settings.current()).toBe(before)
    expect(chooseDirectory).not.toHaveBeenCalled()
    expect(clearBrowsingData).not.toHaveBeenCalled()
  })
})
