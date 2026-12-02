import type { Session } from 'electron'
import { describe, expect, it } from 'vitest'
import { testLogger } from '../storage/testing'
import { COOKIE_WARM_UP_URL, warmCookieStore } from './cookie-store-warm-up'

type CookieStore = Pick<Session, 'cookies'>

const storeAnswering = (answer: () => Promise<unknown>, asked: unknown[] = []) =>
  ({
    cookies: {
      get: (filter: unknown) => {
        asked.push(filter)
        return answer()
      },
    },
  }) as unknown as CookieStore

describe('warmCookieStore', () => {
  it('asks the store about a URL no cookie belongs to and logs how long it took', async () => {
    const asked: unknown[] = []
    let time = 100
    const log = testLogger()
    await warmCookieStore(
      storeAnswering(() => {
        time += 420
        return Promise.resolve([])
      }, asked),
      log,
      () => time,
    )
    expect(asked).toEqual([{ url: COOKIE_WARM_UP_URL }])
    expect(new URL(COOKIE_WARM_UP_URL).hostname.endsWith('.invalid')).toBe(true)
    expect(log.info).toHaveBeenNthCalledWith(1, 'cookie database opening')
    expect(log.info).toHaveBeenNthCalledWith(2, 'cookie database opened', { ms: 420 })
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('logs a store that cannot answer and resolves anyway', async () => {
    const log = testLogger()
    const failure = new Error('store closed')
    await expect(
      warmCookieStore(
        storeAnswering(() => Promise.reject(failure)),
        log,
      ),
    ).resolves.toBeUndefined()
    expect(log.warn).toHaveBeenCalledWith('could not open the cookie database at startup', {
      error: failure,
    })
    expect(log.info).toHaveBeenCalledTimes(1)
  })
})
