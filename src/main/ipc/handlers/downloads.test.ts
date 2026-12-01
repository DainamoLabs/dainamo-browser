import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Download } from '@shared/ipc/contract'
import { registerDownloadHandlers, type DownloadHandlerDeps } from './downloads'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

const download: Download = {
  id: 3,
  url: 'https://a.example/f.pdf',
  filename: 'f.pdf',
  mimeType: 'application/pdf',
  receivedBytes: 10,
  totalBytes: 10,
  state: 'completed',
  paused: false,
  canResume: false,
  startedAt: 1,
  endedAt: 2,
  fileMissing: false,
}

const summary = { active: 0, receivedBytes: 0, totalBytes: 0, indeterminate: false, started: 1 }

const fakeDownloads = () => ({
  list: vi.fn(() => Promise.resolve([download])),
  cancel: vi.fn((id: number) => id === 3),
  pause: vi.fn((id: number) => id === 3),
  resume: vi.fn((id: number) => id === 3),
  showInFolder: vi.fn((id: number) => Promise.resolve(id === 3 ? ('shown' as const) : undefined)),
  remove: vi.fn((id: number) => Promise.resolve(id === 3)),
  clear: vi.fn(() => Promise.resolve()),
  summary: vi.fn(() => summary),
})

let ipc: TestRouter
let downloads: ReturnType<typeof fakeDownloads>
/** A private window's downloads page (D-051): its own list. */
let privateDownloads: ReturnType<typeof fakeDownloads>
const PRIVATE_DOWNLOADS_PAGE = 66
const showPage = vi.fn<DownloadHandlerDeps['showPage']>()

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  downloads = fakeDownloads()
  privateDownloads = fakeDownloads()
  registerDownloadHandlers(ipc.router, {
    downloadsFor: (senderId) =>
      senderId === PRIVATE_DOWNLOADS_PAGE ? privateDownloads : downloads,
    showPage,
  })
})

const PAGE_CHANNELS = [
  ['downloads:list', undefined],
  ['downloads:cancel', { id: 3 }],
  ['downloads:pause', { id: 3 }],
  ['downloads:resume', { id: 3 }],
  ['downloads:show-in-folder', { id: 3 }],
  ['downloads:remove', { id: 3 }],
  ['downloads:clear', undefined],
] as const

describe('downloads IPC handlers', () => {
  it('lists and acts on downloads by id for the downloads page', async () => {
    await expect(ipc.call('downloads:list', SENDERS.downloads)).resolves.toEqual({
      ok: true,
      value: [download],
    })
    for (const channel of ['downloads:cancel', 'downloads:pause', 'downloads:resume'] as const) {
      await expect(ipc.call(channel, SENDERS.downloads, { id: 3 })).resolves.toMatchObject({
        ok: true,
      })
    }
    expect(downloads.cancel).toHaveBeenCalledWith(3)
    await expect(
      ipc.call('downloads:show-in-folder', SENDERS.downloads, { id: 3 }),
    ).resolves.toEqual({ ok: true, value: 'shown' })
    await expect(ipc.call('downloads:remove', SENDERS.downloads, { id: 3 })).resolves.toMatchObject(
      { ok: true },
    )
    await expect(ipc.call('downloads:clear', SENDERS.downloads)).resolves.toMatchObject({
      ok: true,
    })
    expect(downloads.clear).toHaveBeenCalled()
  })

  it.each([
    'downloads:cancel',
    'downloads:pause',
    'downloads:resume',
    'downloads:show-in-folder',
    'downloads:remove',
  ])('%s refuses unknown or finished downloads', async (channel) => {
    await expect(ipc.call(channel, SENDERS.downloads, { id: 4 })).resolves.toMatchObject(invalid)
  })

  it.each([
    { id: 0 },
    { id: -1 },
    { id: 1.5 },
    { id: '3' },
    { id: 3, path: '/etc/passwd' },
    { path: '/etc/passwd' },
    undefined,
  ])('refuses the payload %j', async (payload) => {
    await expect(
      ipc.call('downloads:show-in-folder', SENDERS.downloads, payload),
    ).resolves.toMatchObject(invalid)
    expect(downloads.showInFolder).not.toHaveBeenCalled()
  })

  it.each(PAGE_CHANNELS)('%s is forbidden for every other surface', async (channel, payload) => {
    for (const sender of [
      SENDERS.chrome,
      SENDERS.history,
      SENDERS.bookmarks,
      SENDERS.settings,
      SENDERS.newtab,
      SENDERS.unknown,
    ]) {
      await expect(ipc.call(channel, sender, payload)).resolves.toMatchObject(forbidden)
    }
    expect(Object.values(downloads).every((fn) => fn.mock.calls.length === 0)).toBe(true)
  })

  it('gives the browser UI the summary and opens the page in its window', async () => {
    await expect(ipc.call('downloads:get-summary', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: summary,
    })
    await expect(ipc.call('downloads:show-page', SENDERS.chrome)).resolves.toMatchObject({
      ok: true,
    })
    expect(showPage).toHaveBeenCalledWith(SENDERS.chrome)
    await expect(ipc.call('downloads:show-page', SENDERS.chrome, {})).resolves.toMatchObject(
      invalid,
    )
    for (const sender of [SENDERS.downloads, SENDERS.settings, SENDERS.unknown]) {
      await expect(ipc.call('downloads:get-summary', sender)).resolves.toMatchObject(forbidden)
      await expect(ipc.call('downloads:show-page', sender)).resolves.toMatchObject(forbidden)
    }
    expect(showPage).toHaveBeenCalledTimes(1)
  })

  it("acts on the sender window's own list", async () => {
    // A private downloads page is a downloads page to the router; main picks its list.
    await expect(ipc.call('downloads:list', SENDERS.downloads)).resolves.toMatchObject({
      ok: true,
    })
    expect(downloads.list).toHaveBeenCalledTimes(1)
    expect(privateDownloads.list).not.toHaveBeenCalled()
  })
})
