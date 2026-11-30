import { describe, expect, it } from 'vitest'
import { createPendingWrites } from './pending-writes'

interface Shape {
  readonly a: string
  readonly b: string
}

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('pending settings writes', () => {
  it('keeps the newest value over stale answers and events until it is answered', () => {
    const pending = createPendingWrites<Shape>()
    const first = pending.start('a', 'one')
    const second = pending.start('a', 'two')
    expect(pending.apply({ a: 'old', b: 'x' })).toEqual({ a: 'two', b: 'x' })

    // The first answer (main stored 'one') arrives: the screen keeps showing 'two'.
    first.finish()
    expect(pending.apply({ a: 'one', b: 'x' })).toEqual({ a: 'two', b: 'x' })
    second.finish()
    expect(pending.apply({ a: 'two', b: 'y' })).toEqual({ a: 'two', b: 'y' })
    // Nothing pending: snapshots pass through untouched.
    const snapshot = { a: 'z', b: 'z' }
    expect(pending.apply(snapshot)).toBe(snapshot)
  })

  it('sends writes of a key in order, each after the previous one is answered', async () => {
    const pending = createPendingWrites<Shape>()
    const sent: string[] = []
    const gate = deferred<undefined>()
    const first = pending.start('a', 'one').send(async () => {
      sent.push('a:one')
      await gate.promise
    })
    const second = pending.start('a', 'two').send(() => {
      sent.push('a:two')
      return Promise.resolve()
    })
    const other = pending.start('b', 'x').send(() => {
      sent.push('b:x')
      return Promise.resolve()
    })
    await other
    expect(sent).toEqual(['a:one', 'b:x'])
    gate.resolve(undefined)
    await Promise.all([first, second])
    expect(sent).toEqual(['a:one', 'b:x', 'a:two'])
  })

  it('still sends a write after an earlier one of the key failed', async () => {
    const pending = createPendingWrites<Shape>()
    const failed = pending.start('a', 'bad').send(() => Promise.reject(new Error('refused')))
    const next = pending.start('a', 'good').send(() => Promise.resolve('stored'))
    await expect(failed).rejects.toThrow('refused')
    await expect(next).resolves.toBe('stored')
  })

  it('stops overriding once the newest write is refused', () => {
    const pending = createPendingWrites<Shape>()
    const write = pending.start('a', 'refused')
    write.finish()
    expect(pending.apply({ a: 'stored', b: 'x' })).toEqual({ a: 'stored', b: 'x' })
  })
})
