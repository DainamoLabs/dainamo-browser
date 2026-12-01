import { describe, expect, it } from 'vitest'
import { createWindowOrder } from './window-order'

describe('createWindowOrder', () => {
  it('keeps windows most recently focused first', () => {
    const order = createWindowOrder()
    order.touch(1)
    order.touch(2)
    order.touch(3)
    order.touch(1)
    expect(order.list()).toEqual([1, 3, 2])
    order.remove(3)
    expect(order.list()).toEqual([1, 2])
  })

  it('finds the most recent window of a kind', () => {
    const order = createWindowOrder()
    const privateWindows = new Set([2])
    order.touch(1)
    order.touch(2)
    expect(order.mostRecent()).toBe(2)
    expect(order.mostRecent((id) => !privateWindows.has(id))).toBe(1)
    order.remove(1)
    expect(order.mostRecent((id) => !privateWindows.has(id))).toBeUndefined()
  })
})
