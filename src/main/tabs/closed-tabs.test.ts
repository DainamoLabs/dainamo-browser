import { describe, expect, it } from 'vitest'
import { createClosedTabStack } from './closed-tabs'

const closed = (n: number) => ({
  entries: [{ url: `https://e.example/${n}`, title: '' }],
  index: 0,
  title: String(n),
})

describe('closed tab stack', () => {
  it('reopens the most recently closed tab first', () => {
    const stack = createClosedTabStack()
    stack.push({ ...closed(1), position: 0 })
    stack.push({ ...closed(2), position: 3 })
    expect(stack.pop()?.title).toBe('2')
    expect(stack.pop()?.title).toBe('1')
    expect(stack.pop()).toBeUndefined()
  })

  it('keeps only the most recent tabs, and forgets them all with all history', () => {
    const stack = createClosedTabStack(3)
    for (let n = 1; n <= 5; n += 1) stack.push({ ...closed(n), position: 0 })
    expect(stack.size).toBe(3)
    expect([stack.pop()?.title, stack.pop()?.title, stack.pop()?.title]).toEqual(['5', '4', '3'])
    stack.push({ ...closed(6), position: 0 })
    stack.forget({ all: true })
    expect(stack.size).toBe(0)
  })

  it('drops deleted pages from closed tabs, and tabs that showed one', () => {
    const stack = createClosedTabStack()
    stack.push({
      entries: [
        { url: 'https://e.example/gone#top', title: 'gone' },
        { url: 'https://e.example/kept', title: 'kept' },
      ],
      index: 1,
      title: 'back history',
      position: 2,
    })
    stack.push({ ...closed(7), position: 0 })
    stack.forget({ all: false, urls: new Set(['https://e.example/gone', 'https://e.example/7']) })
    expect(stack.size).toBe(1)
    expect(stack.pop()).toEqual({
      entries: [{ url: 'https://e.example/kept', title: 'kept' }],
      index: 0,
      title: 'back history',
      position: 2,
    })
  })
})
