import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerTabDragHandlers } from './tab-drag'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
const controller = {
  setLayout: vi.fn(),
  detach: vi.fn(),
  drop: vi.fn(() => 'moved' as const),
  cancel: vi.fn(),
  isOverOwnWindow: vi.fn(() => true),
}
const layout = {
  left: 80,
  top: 4,
  right: 600,
  bottom: 36,
  items: [
    { kind: 'tab', id: 3, left: 80, width: 200 },
    { kind: 'group', id: 2, left: 282, width: 40.5 },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  router = createTestRouter()
  registerTabDragHandlers(router.router, controller, (id) => id === SENDERS.chrome)
})

describe('tab drag IPC (D-065)', () => {
  it('forwards the strip layout and the drag of the sender window', async () => {
    await expect(
      router.call('tabs:set-strip-layout', SENDERS.chrome, layout),
    ).resolves.toMatchObject({ ok: true })
    expect(controller.setLayout).toHaveBeenCalledWith(SENDERS.chrome, layout)
    await router.call('tabs:drag-detach', SENDERS.chrome, { subject: { kind: 'tab', tabId: 3 } })
    expect(controller.detach).toHaveBeenCalledWith(SENDERS.chrome, { kind: 'tab', tabId: 3 })
    await router.call('tabs:drag-detach', SENDERS.chrome, {
      subject: { kind: 'group', groupId: 2 },
    })
    expect(controller.detach).toHaveBeenLastCalledWith(SENDERS.chrome, {
      kind: 'group',
      groupId: 2,
    })
    await expect(router.call('tabs:drag-drop', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: 'moved',
    })
    await router.call('tabs:drag-cancel', SENDERS.chrome)
    expect(controller.cancel).toHaveBeenCalledWith(SENDERS.chrome)
    await expect(router.call('tabs:drag-over-own-window', SENDERS.chrome)).resolves.toEqual({
      ok: true,
      value: true,
    })
    expect(controller.isOverOwnWindow).toHaveBeenCalledWith(SENDERS.chrome)
  })

  it.each([
    ['tabs:set-strip-layout', { ...layout, items: [{ kind: 'link', id: 1, left: 0, width: 1 }] }],
    ['tabs:set-strip-layout', { ...layout, top: Number.POSITIVE_INFINITY }],
    ['tabs:set-strip-layout', { ...layout, extra: 1 }],
    [
      'tabs:set-strip-layout',
      { ...layout, items: Array.from({ length: 2001 }, () => layout.items[0]) },
    ],
    ['tabs:drag-detach', { subject: { kind: 'tab', tabId: 0 } }],
    ['tabs:drag-detach', { subject: { kind: 'group', tabId: 3 } }],
    ['tabs:drag-detach', { subject: { kind: 'window', id: 1 } }],
    ['tabs:drag-detach', {}],
    ['tabs:drag-drop', { now: true }],
    ['tabs:drag-over-own-window', { uiId: 2 }],
  ])('rejects malformed %s payloads', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    expect(controller.setLayout).not.toHaveBeenCalled()
    expect(controller.detach).not.toHaveBeenCalled()
    expect(controller.drop).not.toHaveBeenCalled()
    expect(controller.isOverOwnWindow).not.toHaveBeenCalled()
  })

  it('refuses internal pages, the overlay and unknown senders', async () => {
    for (const sender of [SENDERS.settings, SENDERS.newtab, SENDERS.suggestions, SENDERS.unknown]) {
      await expect(router.call('tabs:set-strip-layout', sender, layout)).resolves.toMatchObject(
        forbidden,
      )
      await expect(
        router.call('tabs:drag-detach', sender, { subject: { kind: 'tab', tabId: 3 } }),
      ).resolves.toMatchObject(forbidden)
      await expect(router.call('tabs:drag-drop', sender)).resolves.toMatchObject(forbidden)
      await expect(router.call('tabs:drag-over-own-window', sender)).resolves.toMatchObject(
        forbidden,
      )
      await expect(router.call('tabs:drag-cancel', sender)).resolves.toMatchObject(forbidden)
    }
    expect(controller.detach).not.toHaveBeenCalled()
  })
})
