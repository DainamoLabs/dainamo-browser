import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginTabState } from '@shared/ipc/contract'
import { registerPasswordHandlers, type PasswordHandlerDeps } from './passwords'
import { createTestRouter, forbidden, invalid, SENDERS, type TestRouter } from './test-router'

let router: TestRouter
const STATE: LoginTabState = { tabId: 3, origin: 'https://a.example', hasLogins: true, offer: null }
const LOGIN = {
  id: 4,
  origin: 'https://a.example',
  username: 'alice',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  timesUsed: 0,
}

const deps = {
  tabState: vi.fn((_ui: number, tabId: number) => (tabId === 3 ? STATE : undefined)),
  resolveOffer: vi.fn(() => Promise.resolve(true)),
  accounts: vi.fn((_ui: number, tabId: number) =>
    Promise.resolve(
      tabId === 3
        ? { origin: 'https://a.example', insecure: false, accounts: [{ id: 4, username: 'alice' }] }
        : undefined,
    ),
  ),
  fill: vi.fn(() => Promise.resolve('filled' as const)),
  authSaved: vi.fn(() => Promise.resolve({ id: 4, username: 'alice' })),
  authSignIn: vi.fn(() => Promise.resolve(true)),
  status: vi.fn(() => Promise.resolve({ available: true, reason: null, reauth: 'none' as const })),
  list: vi.fn(() => Promise.resolve([LOGIN])),
  reveal: vi.fn(() => Promise.resolve({ outcome: 'revealed' as const, password: 'pw' })),
  copy: vi.fn(() => Promise.resolve('copied' as const)),
  edit: vi.fn(() => Promise.resolve('edited' as const)),
  remove: vi.fn(() => Promise.resolve()),
  neverSaved: vi.fn(() => Promise.resolve([{ origin: 'https://b.example', addedAt: 2 }])),
  removeNeverSaved: vi.fn(() => Promise.resolve()),
  exportCsv: vi.fn(() => Promise.resolve({ outcome: 'saved' as const, count: 1 })),
  importCsv: vi.fn(() =>
    Promise.resolve({
      outcome: 'imported' as const,
      reason: null,
      imported: 1,
      duplicates: 0,
      conflicts: 0,
      invalid: 0,
      skipped: 0,
    }),
  ),
} satisfies PasswordHandlerDeps

const CHROME_CALLS: [string, unknown][] = [
  ['passwords:get-tab-state', { tabId: 3 }],
  ['passwords:resolve-offer', { tabId: 3, offerId: 1, action: 'save' }],
  ['passwords:accounts', { tabId: 3 }],
  ['passwords:fill', { tabId: 3, loginId: 4 }],
  ['passwords:auth-saved', { tabId: 3, requestId: 2 }],
  ['passwords:auth-sign-in', { tabId: 3, requestId: 2, loginId: 4 }],
]
const PAGE_CALLS: [string, unknown][] = [
  ['passwords:status', undefined],
  ['passwords:list', undefined],
  ['passwords:reveal', { id: 4 }],
  ['passwords:copy', { id: 4 }],
  ['passwords:edit', { id: 4, password: 'new' }],
  ['passwords:remove', { id: 4 }],
  ['passwords:list-never-saved', undefined],
  ['passwords:remove-never-saved', { origin: 'https://b.example' }],
  ['passwords:export', undefined],
  ['passwords:import', undefined],
]

const call = (channel: string, sender: number, payload: unknown) =>
  payload === undefined ? router.call(channel, sender) : router.call(channel, sender, payload)

beforeEach(() => {
  vi.clearAllMocks()
  router = createTestRouter()
  registerPasswordHandlers(router.router, deps)
})

describe('password IPC (D17)', () => {
  it('serves the browser UI, by tab id of its own window', async () => {
    for (const [channel, payload] of CHROME_CALLS) {
      await expect(call(channel, SENDERS.chrome, payload)).resolves.toMatchObject({ ok: true })
    }
    expect(deps.fill).toHaveBeenCalledWith(SENDERS.chrome, 3, 4)
    expect(deps.resolveOffer).toHaveBeenCalledWith(SENDERS.chrome, 3, 1, 'save')
    expect(deps.authSignIn).toHaveBeenCalledWith(SENDERS.chrome, 3, 2, 4)
    await expect(
      router.call('passwords:fill', SENDERS.chrome, { tabId: 3, loginId: 4 }),
    ).resolves.toEqual({ ok: true, value: { outcome: 'filled' } })
  })

  it('serves dainamo://passwords, naming the page for re-authentication', async () => {
    for (const [channel, payload] of PAGE_CALLS) {
      await expect(call(channel, SENDERS.passwords, payload)).resolves.toMatchObject({ ok: true })
    }
    expect(deps.reveal).toHaveBeenCalledWith(SENDERS.passwords, 4)
    expect(deps.copy).toHaveBeenCalledWith(SENDERS.passwords, 4)
    expect(deps.exportCsv).toHaveBeenCalledWith(SENDERS.passwords)
    expect(deps.edit).toHaveBeenCalledWith(4, { password: 'new' })
    expect(deps.removeNeverSaved).toHaveBeenCalledWith('https://b.example')
  })

  it('rejects tabs that are not in the window', async () => {
    await expect(
      router.call('passwords:get-tab-state', SENDERS.chrome, { tabId: 9 }),
    ).resolves.toMatchObject(invalid)
    await expect(
      router.call('passwords:accounts', SENDERS.chrome, { tabId: 9 }),
    ).resolves.toMatchObject(invalid)
  })

  it.each([
    ['passwords:get-tab-state', { tabId: -1 }],
    ['passwords:resolve-offer', { tabId: 3, offerId: 1, action: 'steal' }],
    ['passwords:resolve-offer', { tabId: 3, offerId: 1, action: 'save', password: 'x' }],
    // A renderer never names an origin or a password for filling.
    ['passwords:fill', { tabId: 3, loginId: 4, origin: 'https://evil.example' }],
    ['passwords:fill', { tabId: 3 }],
    ['passwords:auth-sign-in', { tabId: 3, requestId: 2, loginId: 4, password: 'x' }],
  ])('rejects %s %j from the browser UI', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.chrome, payload)).resolves.toMatchObject(invalid)
    expect(deps.fill).not.toHaveBeenCalled()
    expect(deps.resolveOffer).not.toHaveBeenCalled()
    expect(deps.authSignIn).not.toHaveBeenCalled()
  })

  it.each([
    ['passwords:reveal', { id: 'x' }],
    ['passwords:reveal', { id: 0 }],
    ['passwords:edit', { id: 4 }],
    ['passwords:edit', { id: 4, password: '' }],
    ['passwords:edit', { id: 4, password: 'p'.repeat(4097) }],
    ['passwords:edit', { id: 4, username: 'u'.repeat(1025) }],
    ['passwords:edit', { id: 4, origin: 'https://evil.example', password: 'p' }],
    ['passwords:remove-never-saved', { origin: 'https://b.example/' }],
    ['passwords:remove-never-saved', { origin: 'javascript:alert(1)' }],
    ['passwords:remove-never-saved', { origin: 'x'.repeat(301) }],
  ])('rejects %s %j from the page', async (channel, payload) => {
    await expect(router.call(channel, SENDERS.passwords, payload)).resolves.toMatchObject(invalid)
    expect(deps.reveal).not.toHaveBeenCalled()
    expect(deps.edit).not.toHaveBeenCalled()
    expect(deps.removeNeverSaved).not.toHaveBeenCalled()
  })

  it('refuses every other surface', async () => {
    for (const sender of [
      SENDERS.passwords,
      SENDERS.settings,
      SENDERS.newtab,
      SENDERS.history,
      SENDERS.unknown,
    ]) {
      for (const [channel, payload] of CHROME_CALLS) {
        await expect(call(channel, sender, payload)).resolves.toMatchObject(forbidden)
      }
    }
    // Only dainamo://passwords reads saved logins: not even Settings or the browser UI.
    for (const sender of [
      SENDERS.chrome,
      SENDERS.settings,
      SENDERS.newtab,
      SENDERS.downloads,
      SENDERS.suggestions,
      SENDERS.unknown,
    ]) {
      for (const [channel, payload] of PAGE_CALLS) {
        await expect(call(channel, sender, payload)).resolves.toMatchObject(forbidden)
      }
    }
    for (const fn of Object.values(deps)) expect(fn).not.toHaveBeenCalled()
  })
})
