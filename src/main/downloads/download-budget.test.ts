import { describe, expect, it } from 'vitest'
import {
  DOWNLOADS_PER_USER_ACTION,
  DownloadBudget,
  INITIAL_DOWNLOADS,
  isUserAction,
} from './download-budget'

const takeAll = (budget: DownloadBudget) => {
  let taken = 0
  while (budget.take()) taken += 1
  return taken
}

describe('DownloadBudget', () => {
  it('allows one download before the user acts, then none', () => {
    const budget = new DownloadBudget()
    expect(takeAll(budget)).toBe(INITIAL_DOWNLOADS)
    expect(budget.take()).toBe(false)
  })

  it('refills to a small burst on each user action, without accumulating', () => {
    const budget = new DownloadBudget()
    takeAll(budget)
    budget.userActed()
    budget.userActed()
    budget.userActed()
    expect(takeAll(budget)).toBe(DOWNLOADS_PER_USER_ACTION)
    budget.userActed()
    expect(budget.take()).toBe(true)
  })

  it('starts over with one download when the user loads a URL', () => {
    const budget = new DownloadBudget()
    budget.userActed()
    budget.userNavigated()
    expect(takeAll(budget)).toBe(1)
    budget.userNavigated()
    expect(takeAll(budget)).toBe(1)
  })
})

describe('isUserAction', () => {
  it.each(['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart', 'gestureTap'])('%s is', (type) => {
    expect(isUserAction(type)).toBe(true)
  })

  it.each(['mouseMove', 'mouseWheel', 'mouseUp', 'keyUp', 'char', 'mouseEnter'])(
    '%s is not',
    (type) => {
      expect(isUserAction(type)).toBe(false)
    },
  )
})
