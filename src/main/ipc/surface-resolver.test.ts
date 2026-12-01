import { describe, expect, it } from 'vitest'
import type { ContentsRole } from '../app/contents-registry'
import { createSurfaceResolver, type IpcSenderInfo } from './surface-resolver'

const UI = 1
const TAB = 2
const UNKNOWN = 3
const OVERLAY = 4
const roles = new Map<number, ContentsRole>([
  [UI, 'browser-ui'],
  [TAB, 'tab'],
  [OVERLAY, 'suggestions'],
])

const resolve = createSurfaceResolver({
  roleOf: (id) => roles.get(id),
  browserUiOrigin: 'dainamo://ui',
})

const event = (id: number, url: string, isTopLevel = true): IpcSenderInfo => {
  const mainFrame = { url, parent: null }
  const subFrame = { url, parent: mainFrame }
  return { sender: { id, mainFrame }, senderFrame: isTopLevel ? mainFrame : subFrame }
}

describe('surface resolver', () => {
  it('recognizes the browser UI only from its own origin', () => {
    expect(resolve(event(UI, 'dainamo://ui/'))).toEqual({ kind: 'chrome' })
    expect(resolve(event(UI, 'https://evil.example/'))).toBeNull()
    expect(resolve(event(UI, 'dainamo://settings/'))).toBeNull()
  })

  it('recognizes the suggestion overlay only by its role, on the browser UI origin', () => {
    expect(resolve(event(OVERLAY, 'dainamo://ui/suggestions'))).toEqual({ kind: 'suggestions' })
    expect(resolve(event(OVERLAY, 'https://evil.example/'))).toBeNull()
    expect(resolve(event(OVERLAY, 'dainamo://ui/suggestions', false))).toBeNull()
    // The same document in a tab or an unregistered webContents is not the overlay.
    expect(resolve(event(TAB, 'dainamo://ui/suggestions'))).toBeNull()
    expect(resolve(event(UNKNOWN, 'dainamo://ui/suggestions'))).toBeNull()
  })

  it('recognizes internal pages only in registered tabs', () => {
    expect(resolve(event(TAB, 'dainamo://settings/search'))).toEqual({
      kind: 'internal',
      host: 'settings',
    })
    expect(resolve(event(UNKNOWN, 'dainamo://settings/'))).toBeNull()
  })

  it('never trusts web content, even in a tab', () => {
    expect(resolve(event(TAB, 'https://example.com/'))).toBeNull()
    expect(resolve(event(TAB, 'dainamo://ui/'))).toBeNull()
    expect(resolve(event(TAB, 'about:blank'))).toBeNull()
  })

  it('never trusts subframes or detached frames', () => {
    expect(resolve(event(UI, 'dainamo://ui/', false))).toBeNull()
    expect(resolve(event(TAB, 'dainamo://settings/', false))).toBeNull()
    expect(resolve({ sender: { id: UI, mainFrame: {} }, senderFrame: null })).toBeNull()
  })

  it("never trusts a frame that is not the sender's current main frame", () => {
    // e.g. a frame object from a previous document, or a nested page root with no parent
    const stale = { url: 'dainamo://ui/', parent: null }
    expect(resolve({ sender: { id: UI, mainFrame: {} }, senderFrame: stale })).toBeNull()
  })

  it('matches the dev server origin in development', () => {
    const dev = createSurfaceResolver({
      roleOf: (id) => roles.get(id),
      browserUiOrigin: 'http://localhost:5173',
    })
    expect(dev(event(UI, 'http://localhost:5173/chrome/index.html'))).toEqual({ kind: 'chrome' })
    expect(dev(event(UI, 'http://localhost:5174/chrome/index.html'))).toBeNull()
  })
})
