import { describe, expect, it } from 'vitest'
import { onceUntilFailure } from './once-until-failure'

describe('onceUntilFailure (D-087)', () => {
  it('shares one success', async () => {
    let calls = 0
    const get = onceUntilFailure(() => {
      calls += 1
      return Promise.resolve(calls)
    })
    expect(await Promise.all([get(), get()])).toEqual([1, 1])
    expect(await get()).toBe(1)
    expect(calls).toBe(1)
  })

  it('tries again after a failure', async () => {
    let calls = 0
    const get = onceUntilFailure(() => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('setup failed')) : Promise.resolve(calls)
    })
    await expect(get()).rejects.toThrow('setup failed')
    expect(await get()).toBe(2)
    expect(await get()).toBe(2)
    expect(calls).toBe(2)
  })
})
