import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatRequest } from '@core/ai/types'
import { testLogger } from '../../storage/testing'
import { chunked, createFakeProvider, type FakeStep } from '../testing/fake-provider'
import { collectAnswer, runResearchSteps, type StepOutcome } from './research-steps'

const TIMEOUTS = { firstEventMs: 1_000, idleMs: 1_000, totalMs: 5_000 }

const request = (page: string): ChatRequest => ({
  model: 'm',
  messages: [{ role: 'user', content: [{ kind: 'text', text: page }] }],
})

const pageOf = (req: ChatRequest) => {
  const part = req.messages[0]?.content[0]
  return part?.kind === 'text' ? part.text : ''
}

function provider(respond: (page: string) => readonly FakeStep[]) {
  return createFakeProvider({
    id: 'p',
    displayName: 'P',
    location: 'local',
    models: [{ id: 'm', displayName: 'M' }],
    respond: (req) => respond(pageOf(req)),
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('collectAnswer', () => {
  it('collects the text, cut at its bound (and the stream stopped)', async () => {
    const fake = provider(() => chunked('x'.repeat(100), 10, 1))
    const signal = new AbortController().signal
    const outcome = await collectAnswer(fake, request('a'), {
      signal,
      timeouts: TIMEOUTS,
      maxChars: 35,
      log: testLogger(),
    })
    expect(outcome).toEqual({ kind: 'ok', text: 'x'.repeat(35), cut: true })
    await vi.waitFor(() => {
      expect(fake.active()).toBe(0)
    })
  })

  it('reports errors, thrown network failures and timeouts', async () => {
    const signal = new AbortController().signal
    const options = { signal, timeouts: TIMEOUTS, maxChars: 100, log: testLogger() }
    await expect(
      collectAnswer(
        provider(() => [{ error: 'rate-limited', message: 'slow' }]),
        request('a'),
        options,
      ),
    ).resolves.toEqual({ kind: 'failed', failure: 'rate-limited', detail: 'slow' })
    await expect(
      collectAnswer(
        provider(() => [{ throws: 'fetch failed' }]),
        request('a'),
        options,
      ),
    ).resolves.toEqual({ kind: 'failed', failure: 'unavailable', detail: '' })
    vi.useFakeTimers()
    const hung = provider(() => [{ hang: true }])
    const pending = collectAnswer(hung, request('a'), options)
    await vi.advanceTimersByTimeAsync(TIMEOUTS.firstEventMs)
    await expect(pending).resolves.toEqual({ kind: 'failed', failure: 'timeout', detail: '' })
    expect(hung.active()).toBe(0)
  })
})

describe('runResearchSteps', () => {
  const steps = (pages: readonly string[]) =>
    pages.map((page, index) => ({ number: index + 1, request: request(page) }))

  it('runs every step, at most two at once, and goes on when one fails', async () => {
    let peak = 0
    const fake = provider((page) =>
      page === 'bad'
        ? [{ error: 'invalid-request' }]
        : [
            { text: `notes on ${page}`, delayMs: 5 },
            { text: '.', delayMs: 5 },
          ],
    )
    const settled: [number, StepOutcome][] = []
    const outcomes = await runResearchSteps({
      provider: fake,
      steps: steps(['a', 'bad', 'c', 'd', 'e']),
      signal: new AbortController().signal,
      maxInFlight: 2,
      timeouts: TIMEOUTS,
      maxChars: 100,
      mayStart: () => {
        peak = Math.max(peak, fake.active() + 1)
        return true
      },
      onSettled: (number, outcome) => settled.push([number, outcome]),
      log: testLogger(),
    })
    expect(peak).toBeLessThanOrEqual(2)
    expect(fake.requests.map(pageOf)).toEqual(['a', 'bad', 'c', 'd', 'e'])
    expect(outcomes.get(2)).toMatchObject({ kind: 'failed', failure: 'invalid-request' })
    expect(outcomes.get(5)).toEqual({ kind: 'ok', text: 'notes on e.', cut: false })
    expect(settled).toHaveLength(5)
  })

  it('aborts the requests in flight on cancel and starts no more', async () => {
    const fake = provider(() => [{ hang: true }])
    const controller = new AbortController()
    const run = runResearchSteps({
      provider: fake,
      steps: steps(['a', 'b', 'c', 'd']),
      signal: controller.signal,
      maxInFlight: 2,
      timeouts: TIMEOUTS,
      maxChars: 100,
      mayStart: () => true,
      onSettled: () => undefined,
      log: testLogger(),
    })
    await vi.waitFor(() => {
      expect(fake.active()).toBe(2)
    })
    controller.abort()
    const outcomes = await run
    expect(fake.active()).toBe(0)
    expect(fake.requests).toHaveLength(2)
    // Ended by the cancel itself, not by a step's timeout later.
    expect([...outcomes.values()]).toEqual([
      { kind: 'failed', failure: 'interrupted', detail: '' },
      { kind: 'failed', failure: 'interrupted', detail: '' },
    ])
  })

  it('starts nothing more once mayStart says no', async () => {
    const fake = provider(() => chunked('ok', 2, 1))
    let allowed = 1
    const outcomes = await runResearchSteps({
      provider: fake,
      steps: steps(['a', 'b', 'c']),
      signal: new AbortController().signal,
      maxInFlight: 1,
      timeouts: TIMEOUTS,
      maxChars: 100,
      mayStart: () => allowed-- > 0,
      onSettled: () => undefined,
      log: testLogger(),
    })
    expect(fake.requests).toHaveLength(1)
    expect(outcomes.size).toBe(1)
  })
})
