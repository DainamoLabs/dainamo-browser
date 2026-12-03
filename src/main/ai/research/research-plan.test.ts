import { describe, expect, it } from 'vitest'
import { RESEARCH_BUDGETS, RESEARCH_LIMITS } from '@shared/research'
import { planResearch } from './research-plan'

describe('planResearch', () => {
  it('makes one request when every page fits the budget together', () => {
    expect(planResearch([10_000, 14_000], 'local')).toEqual({
      perPage: false,
      requests: 1,
      budget: RESEARCH_BUDGETS.local,
      stepTextCap: RESEARCH_BUDGETS.local,
      noteCap: 4_000,
    })
  })

  it('makes one request per page and one to combine when they do not fit', () => {
    const plan = planResearch([20_000, 5_000, 60_000], 'local')
    expect(plan).toMatchObject({ perPage: true, requests: 4, stepTextCap: 24_000 })
    expect(plan.noteCap).toBe(4_000)
    // Eight pages: nine requests, the cap; notes share the last request's budget.
    const most = planResearch(new Array<number>(8).fill(60_000), 'local')
    expect(most.requests).toBe(RESEARCH_LIMITS.maxRequests)
    expect(most.noteCap).toBe(3_000)
  })

  it('gives a remote model the message budget, which attached pages never exceed', () => {
    // Pages one message carries share 100,000 characters (D-141).
    expect(planResearch([50_000, 50_000], 'remote')).toMatchObject({ perPage: false, requests: 1 })
    expect(planResearch([50_000, 50_001], 'remote').perPage).toBe(true)
  })

  it('takes a budget override (the e2e one), with notes kept within bounds', () => {
    const plan = planResearch([300, 300, 300], 'remote', 500)
    expect(plan).toMatchObject({ perPage: true, requests: 4, stepTextCap: 500 })
    expect(plan.noteCap).toBe(RESEARCH_LIMITS.minNoteLength)
    expect(planResearch([100, 100], 'local', 500).perPage).toBe(false)
  })

  it('refuses too few or too many pages', () => {
    expect(() => planResearch([100], 'local')).toThrow(RangeError)
    expect(() => planResearch(new Array<number>(9).fill(1), 'local')).toThrow(RangeError)
  })
})
