import { RESEARCH_BUDGETS, RESEARCH_LIMITS } from '@shared/research'

/**
 * How a research run is split into requests (P3-3, D-146, D-147): one request when every
 * page's text fits the model's budget together, otherwise one request per page ("what in this
 * page is relevant to the question") and a last one combining their notes. Pure.
 */
export interface ResearchPlan {
  /** One request per page, then one to combine; false: a single request. */
  readonly perPage: boolean
  /** Requests the run makes (the user is told before it starts). */
  readonly requests: number
  /** Page text one request may carry. */
  readonly budget: number
  /** A page's text in its per-page step is cut to this. */
  readonly stepTextCap: number
  /** A step's notes are cut to this. */
  readonly noteCap: number
}

/**
 * The plan for pages of these text lengths sent to a model at `location` (`budget` replaces
 * the location's budget: a test-only override, D-149). Throws if the pages are too many or too
 * few for a run.
 */
export function planResearch(
  lengths: readonly number[],
  location: 'local' | 'remote',
  budget: number = RESEARCH_BUDGETS[location],
): ResearchPlan {
  const count = lengths.length
  if (count < RESEARCH_LIMITS.minSources || count > RESEARCH_LIMITS.maxSources) {
    throw new RangeError('research needs between minSources and maxSources pages')
  }
  const cap = Math.max(1, Math.floor(budget))
  const total = lengths.reduce((sum, length) => sum + Math.max(0, length), 0)
  const perPage = total > cap
  const requests = perPage ? count + 1 : 1
  if (requests > RESEARCH_LIMITS.maxRequests) {
    throw new RangeError('a research run makes at most maxRequests requests')
  }
  // The notes of every page share the final request's budget, within fixed bounds.
  const noteCap = Math.max(
    RESEARCH_LIMITS.minNoteLength,
    Math.min(RESEARCH_LIMITS.maxNoteLength, Math.floor(cap / count)),
  )
  return { perPage, requests, budget: cap, stepTextCap: cap, noteCap }
}
