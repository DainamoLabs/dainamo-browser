import { describe, expect, it, vi } from 'vitest'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import { testLogger } from '../storage/testing'
import type { PermissionAnswer } from '../tabs/tab'
import { createLocalNetworkGate, type GateContents, type GateRequest } from './local-network-gate'

const SITE = 'https://site.example'

/** A tab's webContents whose committed URL and listeners the test controls. */
function fakeContents(id: number, url = `${SITE}/page`) {
  const navigate = new Set<() => void>()
  const destroyed = new Set<() => void>()
  const listenersOf = (event: 'did-navigate' | 'destroyed') =>
    event === 'did-navigate' ? navigate : destroyed
  let current = url
  let isDestroyed = false
  const contents: GateContents = {
    id,
    getURL: () => current,
    isDestroyed: () => isDestroyed,
    on: (event, listener) => listenersOf(event).add(listener),
    off: (event, listener) => listenersOf(event).delete(listener),
  }
  return {
    contents,
    navigate(to: string) {
      current = to
      for (const listener of [...navigate]) listener()
    },
    destroy() {
      isDestroyed = true
      for (const listener of [...destroyed]) listener()
    },
    /** Listeners the gate keeps on this webContents, of both kinds. */
    listeners: () => navigate.size + destroyed.size,
  }
}

/** A tab whose prompts the test answers. */
function fakeTab() {
  const prompts: { origin: string; permissions: readonly SitePermission[] }[] = []
  const answers: ((answer: PermissionAnswer) => void)[] = []
  return {
    prompts,
    answer(answer: PermissionAnswer) {
      answers.shift()?.(answer)
    },
    tab: {
      requestPermission(origin: string, permissions: readonly SitePermission[]) {
        prompts.push({ origin, permissions })
        return new Promise<PermissionAnswer>((resolve) => answers.push(resolve))
      },
    },
  }
}

function setup() {
  const stored = new Map<string, PermissionDecision>()
  const remember = vi.fn((origin: string, _p: readonly SitePermission[], d: PermissionDecision) => {
    stored.set(origin, d)
    return Promise.resolve()
  })
  const page = fakeContents(1)
  const prompting = fakeTab()
  const gate = createLocalNetworkGate({
    decisions: {
      decision: (origin, permission) =>
        permission === 'local-network' ? stored.get(origin) : undefined,
      remember,
    },
    tabOf: (id) => (id === 1 ? prompting.tab : undefined),
    log: testLogger(),
  })
  /** Electron leaves out `initiatorOrigin` and `webContents` when there is none. */
  const check = (overrides: { [K in keyof GateRequest]?: GateRequest[K] | undefined } = {}) => {
    const done = vi.fn<(cancel: boolean) => void>()
    const request = {
      url: 'http://192.168.1.1/admin',
      method: 'GET',
      resourceType: 'xhr',
      initiatorOrigin: SITE,
      webContents: page.contents,
      ...overrides,
    } as GateRequest
    gate.check(request, done)
    return done
  }
  return { gate, check, page, prompting, stored, remember }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createLocalNetworkGate', () => {
  it('holds the request that asked until the user allows it, and remembers the answer', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    expect(first).not.toHaveBeenCalled()
    expect(prompting.prompts).toEqual([{ origin: SITE, permissions: ['local-network'] }])
    prompting.answer('allow')
    await flush()
    expect(first).toHaveBeenCalledWith(false)
    expect(remember).toHaveBeenCalledWith(SITE, ['local-network'], 'allow')
    // Allowed from now on, without asking.
    const later = check({ url: 'http://10.0.0.5/' })
    expect(later).toHaveBeenCalledWith(false)
    expect(prompting.prompts).toHaveLength(1)
  })

  it('cancels requests while the prompt shows, and the waiting one on Block', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    const during = check({ url: 'http://127.0.0.1:8080/' })
    expect(during).toHaveBeenCalledWith(true)
    prompting.answer('block')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).toHaveBeenCalledWith(SITE, ['local-network'], 'block')
    expect(check()).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(1)
  })

  it('asks once per page load: a dismissed prompt is not shown again until the page navigates', async () => {
    const { check, prompting, page, remember } = setup()
    const first = check()
    prompting.answer('dismissed')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).not.toHaveBeenCalled()
    expect(check()).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(1)
    page.navigate(`${SITE}/next`)
    check()
    expect(prompting.prompts).toHaveLength(2)
  })

  it('never prompts outside tabs', () => {
    const { check, prompting } = setup()
    const other = fakeContents(2)
    expect(check({ webContents: other.contents })).toHaveBeenCalledWith(true)
    expect(check({ webContents: undefined })).toHaveBeenCalledWith(true)
    expect(prompting.prompts).toHaveLength(0)
  })

  it('lets allowed requests through at once', () => {
    const { check, prompting } = setup()
    expect(check({ url: 'https://cdn.example/x.js' })).toHaveBeenCalledWith(false)
    expect(check({ resourceType: 'mainFrame', initiatorOrigin: undefined })).toHaveBeenCalledWith(
      false,
    )
    expect(prompting.prompts).toHaveLength(0)
  })

  it('cancels waiting requests and stops watching tabs when disposed', async () => {
    const { gate, check, page, prompting } = setup()
    const waiting = check()
    expect(page.listeners()).toBe(2)
    gate.dispose()
    expect(waiting).toHaveBeenCalledWith(true)
    expect(page.listeners()).toBe(0)
    // A late answer does not call back twice.
    prompting.answer('allow')
    await flush()
    expect(waiting).toHaveBeenCalledTimes(1)
  })

  it('forgets a tab, and removes its listeners, when its webContents is destroyed', () => {
    const { check, page } = setup()
    check()
    expect(page.listeners()).toBe(2)
    page.destroy()
    expect(page.listeners()).toBe(0)
  })

  it('asks again later when another prompt was showing (busy), without remembering', async () => {
    const { check, prompting, remember } = setup()
    const first = check()
    // A geolocation prompt is showing: the tab never shows this one.
    prompting.answer('busy')
    await flush()
    expect(first).toHaveBeenCalledWith(true)
    expect(remember).not.toHaveBeenCalled()
    // Once that prompt is gone, the same page load may ask.
    const second = check()
    expect(prompting.prompts).toHaveLength(2)
    prompting.answer('allow')
    await flush()
    expect(second).toHaveBeenCalledWith(false)
  })
})
