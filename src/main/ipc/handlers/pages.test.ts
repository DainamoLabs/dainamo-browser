import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPageHandlers, type OpenFromTab } from './pages'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let ipc: TestRouter
const openFromTab = vi.fn<OpenFromTab>(() => true)

beforeEach(() => {
  vi.clearAllMocks()
  ipc = createTestRouter()
  registerPageHandlers(ipc.router, openFromTab, (id) => id === SENDERS.downloads)
})

describe('page IPC handlers', () => {
  it('tells the new-tab and downloads pages whether their window is private', async () => {
    await expect(ipc.call('pages:get-window-kind', SENDERS.newtab)).resolves.toEqual({
      ok: true,
      value: { isPrivate: false },
    })
    await expect(ipc.call('pages:get-window-kind', SENDERS.downloads)).resolves.toEqual({
      ok: true,
      value: { isPrivate: true },
    })
    await expect(
      ipc.call('pages:get-window-kind', SENDERS.newtab, { tab: 1 }),
    ).resolves.toMatchObject(invalid)
    for (const sender of [SENDERS.chrome, SENDERS.settings, SENDERS.history, SENDERS.unknown]) {
      await expect(ipc.call('pages:get-window-kind', sender)).resolves.toMatchObject(forbidden)
    }
  })

  it('opens web links from the history, bookmarks, new-tab and settings pages', async () => {
    await expect(
      ipc.call('pages:open-url', SENDERS.history, {
        url: 'https://a.example/',
        disposition: 'current',
      }),
    ).resolves.toEqual({ ok: true, value: undefined })
    await ipc.call('pages:open-url', SENDERS.bookmarks, {
      url: 'http://127.0.0.1:8080/x',
      disposition: 'background-tab',
    })
    await ipc.call('pages:open-url', SENDERS.newtab, {
      url: 'https://github.com/',
      disposition: 'current',
    })
    await ipc.call('pages:open-url', SENDERS.settings, {
      url: 'https://github.com/dainamolabs/',
      disposition: 'new-tab',
    })
    expect(openFromTab.mock.calls).toEqual([
      [SENDERS.history, 'https://a.example/', 'current'],
      [SENDERS.bookmarks, 'http://127.0.0.1:8080/x', 'background-tab'],
      [SENDERS.newtab, 'https://github.com/', 'current'],
      [SENDERS.settings, 'https://github.com/dainamolabs/', 'new-tab'],
    ])
  })

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>1</script>',
    'dainamo://settings/',
    'dainamo://ui/',
    'about:blank',
    'mailto:a@b.example',
    ' https://a.example/',
    'https://',
  ])('refuses to open %s', async (url) => {
    await expect(
      ipc.call('pages:open-url', SENDERS.history, { url, disposition: 'new-tab' }),
    ).resolves.toMatchObject(invalid)
    expect(openFromTab).not.toHaveBeenCalled()
  })

  it.each([
    { url: 'https://a.example/' },
    { url: 'https://a.example/', disposition: 'new-window' },
    { url: '', disposition: 'current' },
  ])('rejects malformed payload %j', async (payload) => {
    await expect(ipc.call('pages:open-url', SENDERS.history, payload)).resolves.toMatchObject(
      invalid,
    )
  })

  it('is not available to the browser UI or other internal pages', async () => {
    for (const sender of [SENDERS.chrome, SENDERS.downloads, SENDERS.unknown]) {
      await expect(
        ipc.call('pages:open-url', sender, { url: 'https://a.example/', disposition: 'current' }),
      ).resolves.toMatchObject(forbidden)
    }
    expect(openFromTab).not.toHaveBeenCalled()
  })

  it('rejects callers that are not tabs', async () => {
    openFromTab.mockReturnValueOnce(false)
    await expect(
      ipc.call('pages:open-url', SENDERS.history, {
        url: 'https://a.example/',
        disposition: 'current',
      }),
    ).resolves.toMatchObject(forbidden)
  })
})
