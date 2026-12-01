import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportProgress, ImportResult, ImportState } from '@shared/ipc/contract'
import { DialogAlreadyOpenError } from '../../windows/dialog-guard'
import { registerImportHandlers } from './import'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_SETTINGS,
  SENDERS,
  type TestRouter,
} from './test-router'

let router: TestRouter
const sent: { to?: number; channel: string; payload: unknown }[] = []
const pageWith = (id: number, tagged: boolean) => ({
  id,
  isDestroyed: () => false,
  send: (channel: string, payload: unknown) => {
    sent.push(tagged ? { to: id, channel, payload } : { channel, payload })
  },
})
const target = pageWith(SENDERS.settings, false)
/** Another settings page (opened in a second tab while the import runs). */
const otherPage = pageWith(OTHER_SETTINGS, true)
const progress: ImportProgress = { phase: 'saving', bookmarks: 3, visits: 0 }
const importer = {
  listBrowsers: vi.fn(() =>
    Promise.resolve([
      {
        browser: 'firefox' as const,
        status: 'ready' as const,
        profiles: [{ id: '0:Profile0', name: 'default', bookmarks: true, history: true }],
      },
    ]),
  ),
  start: vi.fn(
    (
      _request: unknown,
      _contentsId: number,
      onProgress: (value: ImportProgress) => void,
    ): Promise<ImportResult> => {
      onProgress(progress)
      return Promise.resolve({ outcome: 'dismissed' })
    },
  ),
  state: vi.fn((): ImportState => ({ running: false })),
  cancel: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  sent.length = 0
  router = createTestRouter()
  registerImportHandlers(router.router, {
    importer,
    contentsOf: (id) =>
      id === SENDERS.settings ? target : id === OTHER_SETTINGS ? otherPage : undefined,
  })
})

describe('import IPC (D8)', () => {
  it('lists browsers, starts and cancels imports for the settings page', async () => {
    await expect(router.call('import:list-browsers', SENDERS.settings)).resolves.toMatchObject({
      ok: true,
      value: [{ browser: 'firefox' }],
    })
    const request = { source: 'firefox', profile: '0:Profile0', bookmarks: true, history: true }
    await expect(router.call('import:start', SENDERS.settings, request)).resolves.toEqual({
      ok: true,
      value: { outcome: 'dismissed' },
    })
    expect(importer.start).toHaveBeenCalledWith(request, SENDERS.settings, expect.any(Function))
    // Progress goes to the page that asked.
    expect(sent).toEqual([{ channel: 'import:progress', payload: progress }])
    await expect(
      router.call('import:start', SENDERS.settings, {
        source: 'html',
        bookmarks: true,
        history: false,
      }),
    ).resolves.toMatchObject({ ok: true })
    await expect(router.call('import:cancel', SENDERS.settings)).resolves.toEqual({
      ok: true,
      value: undefined,
    })
    expect(importer.cancel).toHaveBeenCalledOnce()
  })

  it('lets a page opened or reloaded during an import follow it, cancel it and hear its end', async () => {
    let finish: (result: ImportResult) => void = () => undefined
    let report: (value: ImportProgress) => void = () => undefined
    importer.start.mockImplementationOnce((_request, _contentsId, onProgress) => {
      report = onProgress
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    const request = { source: 'chrome', profile: 'Default', bookmarks: false, history: true }
    const running = router.call('import:start', SENDERS.settings, request)
    // Settings opens in another tab: the page asks what is going on.
    importer.state.mockReturnValueOnce({ running: true, source: 'chrome', progress })
    await expect(router.call('import:state', OTHER_SETTINGS)).resolves.toEqual({
      ok: true,
      value: { running: true, source: 'chrome', progress },
    })
    report(progress)
    await router.call('import:cancel', OTHER_SETTINGS)
    expect(importer.cancel).toHaveBeenCalledOnce()
    const result: ImportResult = {
      outcome: 'finished',
      cancelled: true,
      bookmarks: null,
      history: null,
    }
    finish(result)
    await expect(running).resolves.toEqual({ ok: true, value: result })
    expect(sent).toEqual([
      { channel: 'import:progress', payload: progress },
      { to: OTHER_SETTINGS, channel: 'import:progress', payload: progress },
      { channel: 'import:finished', payload: { source: 'chrome', result } },
      {
        to: OTHER_SETTINGS,
        channel: 'import:finished',
        payload: { source: 'chrome', result },
      },
    ])
    // Nothing runs any more: nobody is followed (the next import tells only its own page).
    sent.length = 0
    await router.call('import:state', OTHER_SETTINGS)
    await router.call('import:start', SENDERS.settings, request)
    expect(sent).toEqual([{ channel: 'import:progress', payload: progress }])
  })

  it('turns a second file dialog into a user-safe rejection', async () => {
    importer.start.mockImplementationOnce(() => Promise.reject(new DialogAlreadyOpenError()))
    await expect(
      router.call('import:start', SENDERS.settings, {
        source: 'html',
        bookmarks: true,
        history: false,
      }),
    ).resolves.toMatchObject(invalid)
  })

  it.each([
    [{ source: 'firefox', profile: '0:Profile0', bookmarks: false, history: false }],
    [{ source: 'firefox', bookmarks: true, history: true }],
    [{ source: 'html', profile: 'x', bookmarks: true, history: false }],
    [{ source: 'html', bookmarks: true, history: true }],
    [{ source: 'opera', profile: 'Default', bookmarks: true, history: false }],
    [{ source: 'chrome', profile: '', bookmarks: true, history: false }],
    [{ source: 'chrome', profile: 'x'.repeat(65), bookmarks: true, history: false }],
    [{ source: 'chrome', profile: 'Default', bookmarks: true, history: false, path: '/etc' }],
    [{ source: 'chrome', profile: 'Default', bookmarks: 'yes', history: false }],
    [undefined],
  ])('rejects the start request %j', async (payload) => {
    await expect(router.call('import:start', SENDERS.settings, payload)).resolves.toMatchObject(
      invalid,
    )
    expect(importer.start).not.toHaveBeenCalled()
  })

  it('rejects payloads on the channels that take none', async () => {
    await expect(
      router.call('import:list-browsers', SENDERS.settings, { home: '/' }),
    ).resolves.toMatchObject(invalid)
    await expect(router.call('import:cancel', SENDERS.settings, 1)).resolves.toMatchObject(invalid)
    await expect(router.call('import:state', SENDERS.settings, {})).resolves.toMatchObject(invalid)
  })

  it('keeps importing away from every other surface', async () => {
    const calls: [string, unknown?][] = [
      ['import:list-browsers'],
      ['import:state'],
      ['import:start', { source: 'html', bookmarks: true, history: false }],
      ['import:cancel'],
    ]
    for (const sender of [
      SENDERS.chrome,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.newtab,
      SENDERS.downloads,
      SENDERS.suggestions,
      SENDERS.unknown,
    ]) {
      for (const [channel, payload] of calls) {
        await expect(router.call(channel, sender, payload), channel).resolves.toMatchObject(
          forbidden,
        )
      }
    }
    expect(importer.listBrowsers).not.toHaveBeenCalled()
    expect(importer.start).not.toHaveBeenCalled()
    expect(importer.cancel).not.toHaveBeenCalled()
    expect(importer.state).not.toHaveBeenCalled()
  })
})
