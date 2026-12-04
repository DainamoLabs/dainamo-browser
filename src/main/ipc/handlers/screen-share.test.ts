import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenShareState } from '@shared/ipc/contract'
import { ShareRejection } from '../../screen-share/screen-sharing'
import { registerScreenShareHandlers, type ScreenShareHandlerDeps } from './screen-share'
import {
  createTestRouter,
  forbidden,
  invalid,
  OTHER_CHROME,
  SENDERS,
  type TestRouter,
} from './test-router'

const ok = (value: unknown) => ({ ok: true, value })

const STATE: ScreenShareState = {
  picker: {
    requestId: 3,
    tabId: 10,
    origin: 'https://meet.example',
    audioRequested: false,
    loading: false,
    screenAccess: 'granted',
    canOpenSystemSettings: false,
    sources: [
      { id: 'screen-1', kind: 'screen', name: 'Entire Screen', detail: '', thumbnail: null },
    ],
  },
  shares: [],
  captured: [],
  stopped: [],
}

let router: TestRouter
let sharing: {
  [K in keyof ScreenShareHandlerDeps['sharing']]: ReturnType<typeof vi.fn>
}
let focused: Set<number>

beforeEach(() => {
  router = createTestRouter()
  focused = new Set([SENDERS.chrome, OTHER_CHROME])
  sharing = {
    state: vi.fn((uiId: number) =>
      uiId === SENDERS.chrome ? STATE : { picker: null, shares: [], captured: [], stopped: [] },
    ),
    choose: vi.fn((_uiId: number, _requestId: number, sourceId: string) => {
      if (sourceId !== 'screen-1') throw new ShareRejection('not offered')
      return 'shared'
    }),
    cancel: vi.fn(),
    stop: vi.fn(),
    openSystemSettings: vi.fn(),
  }
  registerScreenShareHandlers(router.router, {
    sharing: sharing as unknown as ScreenShareHandlerDeps['sharing'],
    isWindow: (uiId) => uiId === SENDERS.chrome || uiId === OTHER_CHROME,
    isFocused: (uiId) => focused.has(uiId),
  })
})

describe('screen sharing IPC', () => {
  it('serves the sender window’s own state', async () => {
    expect(await router.call('screen-share:get-state', SENDERS.chrome)).toEqual(ok(STATE))
    expect(await router.call('screen-share:get-state', OTHER_CHROME)).toEqual(
      ok({ picker: null, shares: [], captured: [], stopped: [] }),
    )
    expect(sharing.state).toHaveBeenLastCalledWith(OTHER_CHROME)
  })

  it('takes valid intents for the sender’s own window', async () => {
    expect(
      await router.call('screen-share:choose', SENDERS.chrome, {
        requestId: 3,
        sourceId: 'screen-1',
        audio: false,
      }),
    ).toEqual(ok({ outcome: 'shared' }))
    expect(sharing.choose).toHaveBeenCalledWith(SENDERS.chrome, 3, 'screen-1', false)
    expect(await router.call('screen-share:cancel', OTHER_CHROME, { requestId: 3 })).toEqual(
      ok(undefined),
    )
    expect(sharing.cancel).toHaveBeenCalledWith(OTHER_CHROME, 3)
    expect(await router.call('screen-share:stop', SENDERS.chrome, { tabId: 10 })).toEqual(
      ok(undefined),
    )
    expect(sharing.stop).toHaveBeenCalledWith(SENDERS.chrome, 10)
    expect(
      await router.call('screen-share:open-system-settings', SENDERS.chrome, { requestId: 3 }),
    ).toEqual(ok(undefined))
    expect(sharing.openSystemSettings).toHaveBeenCalledWith(SENDERS.chrome, 3)
  })

  it('rejects a source id main did not offer', async () => {
    expect(
      await router.call('screen-share:choose', SENDERS.chrome, {
        requestId: 3,
        sourceId: 'window-7',
        audio: false,
      }),
    ).toMatchObject(invalid)
  })

  it.each([
    ['screen-share:choose', { requestId: 3, sourceId: 'screen:1:0', audio: false }],
    ['screen-share:choose', { requestId: 3, sourceId: 'window:42:0', audio: false }],
    ['screen-share:choose', { requestId: 3, sourceId: 'screen-1' }],
    ['screen-share:choose', { requestId: 0, sourceId: 'screen-1', audio: false }],
    ['screen-share:choose', { requestId: 3, sourceId: 's'.repeat(17), audio: false }],
    ['screen-share:choose', { requestId: 3, sourceId: 'screen-1', audio: 'yes' }],
    ['screen-share:choose', { requestId: 3, sourceId: 'screen-1', audio: false, extra: 1 }],
    ['screen-share:cancel', { requestId: -1 }],
    ['screen-share:cancel', {}],
    ['screen-share:stop', { tabId: 'x' }],
    ['screen-share:open-system-settings', { requestId: 1.5 }],
  ])('rejects an invalid %s payload', async (channel, payload) => {
    expect(await router.call(channel, SENDERS.chrome, payload)).toMatchObject(invalid)
    expect(sharing.choose).not.toHaveBeenCalled()
  })

  it.each([
    SENDERS.settings,
    SENDERS.newtab,
    SENDERS.history,
    SENDERS.suggestions,
    SENDERS.unknown,
  ])('refuses every surface but the browser UI (sender %i)', async (sender) => {
    expect(await router.call('screen-share:get-state', sender)).toMatchObject(forbidden)
    expect(
      await router.call('screen-share:choose', sender, {
        requestId: 3,
        sourceId: 'screen-1',
        audio: false,
      }),
    ).toMatchObject(forbidden)
    expect(await router.call('screen-share:cancel', sender, { requestId: 3 })).toMatchObject(
      forbidden,
    )
    expect(await router.call('screen-share:stop', sender, { tabId: 10 })).toMatchObject(forbidden)
    expect(sharing.choose).not.toHaveBeenCalled()
    expect(sharing.stop).not.toHaveBeenCalled()
  })

  it('shares and opens settings only from a focused window; cancel and stop always work', async () => {
    focused.delete(SENDERS.chrome)
    expect(
      await router.call('screen-share:choose', SENDERS.chrome, {
        requestId: 3,
        sourceId: 'screen-1',
        audio: false,
      }),
    ).toMatchObject(forbidden)
    expect(
      await router.call('screen-share:open-system-settings', SENDERS.chrome, { requestId: 3 }),
    ).toMatchObject(forbidden)
    expect(sharing.choose).not.toHaveBeenCalled()
    expect(await router.call('screen-share:cancel', SENDERS.chrome, { requestId: 3 })).toEqual(
      ok(undefined),
    )
    expect(await router.call('screen-share:stop', SENDERS.chrome, { tabId: 10 })).toEqual(
      ok(undefined),
    )
  })
})
