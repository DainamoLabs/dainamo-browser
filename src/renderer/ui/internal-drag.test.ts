import { describe, expect, it } from 'vitest'
import { INTERNAL_DRAG_TYPE_PREFIX, internalDrags } from './internal-drag'

/** A stand-in for a drag's DataTransfer: what was set, and the types a drop would see. */
function fakeData() {
  const set = new Map<string, string>()
  return {
    setData: (type: string, value: string) => {
      set.set(type, value)
    },
    types: () => [...set.keys()],
  }
}

describe('internalDrags', () => {
  let counter = 0
  const tokens = () => {
    counter += 1
    return `Token-${String(counter)}`
  }

  it('knows its own drag by the token it set', () => {
    const drags = internalDrags<number>(tokens)
    const data = fakeData()
    drags.start(7, data)
    expect(data.types()).toEqual([expect.stringMatching(`^${INTERNAL_DRAG_TYPE_PREFIX}token-`)])
    expect(drags.current(['text/uri-list', ...data.types()])).toBe(7)
    expect(drags.current(data.types())).toBe(7)
    drags.end()
    expect(drags.current(data.types())).toBeNull()
  })

  it('forgets a stale drag when another drag comes by', () => {
    const drags = internalDrags<string>(tokens)
    const stale = fakeData()
    // The source went away before its dragend: the drag is still remembered.
    drags.start('tab 3', stale)
    // A file from Finder, plain text, or a page's drag naming our prefix: not ours.
    expect(drags.current(['Files'])).toBeNull()
    // Forgotten for good, even if the old token showed up again.
    expect(drags.current(stale.types())).toBeNull()
    drags.start('tab 4', fakeData())
    expect(drags.current([`${INTERNAL_DRAG_TYPE_PREFIX}forged`, 'text/uri-list'])).toBeNull()
  })

  it('gives every drag a different token', () => {
    const drags = internalDrags<number>()
    const first = fakeData()
    const second = fakeData()
    drags.start(1, first)
    drags.start(2, second)
    expect(first.types()[0]).not.toBe(second.types()[0])
    expect(drags.current(first.types())).toBeNull()
  })
})
