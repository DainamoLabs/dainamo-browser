import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../tabs/tab'
import { nextLoadEnd } from './tab-page'

describe('waiting for a tab to load (P3-2, D-140)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const fakeTab = (destroyed = false) => {
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => destroyed })
    return { tab: { contents } as unknown as Tab, contents }
  }

  it('ends when the load stops or the tab goes, and removes its listeners', async () => {
    for (const event of ['did-stop-loading', 'destroyed']) {
      const { tab, contents } = fakeTab()
      const done = nextLoadEnd(tab, 60_000)
      expect(contents.listenerCount(event)).toBe(1)
      contents.emit(event)
      await done
      expect(contents.listenerCount('did-stop-loading')).toBe(0)
      expect(contents.listenerCount('destroyed')).toBe(0)
    }
    await nextLoadEnd(fakeTab(true).tab)
  })

  it('gives up after its time limit', async () => {
    vi.useFakeTimers()
    const { tab, contents } = fakeTab()
    const done = nextLoadEnd(tab, 1000)
    vi.advanceTimersByTime(1000)
    await done
    expect(contents.listenerCount('did-stop-loading')).toBe(0)
  })
})
