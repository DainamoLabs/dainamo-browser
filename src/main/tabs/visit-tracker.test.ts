import { describe, expect, it, vi } from 'vitest'
import { MAX_HISTORY_URL_LENGTH } from '@shared/history'
import type { VisitRecorder } from '../services/history'
import { VISIT_LIMITS, VisitTracker } from './visit-tracker'

/** An in-memory history: visit id → URL. */
function fakeHistory() {
  const visits = new Map<number, string>()
  const titles = new Map<string, string>()
  let nextId = 1
  const recordTitle = vi.fn((url: string, title: string) => {
    titles.set(url, title)
  })
  const recorder: VisitRecorder = {
    recordVisit: vi.fn((url: string) => {
      const id = nextId++
      visits.set(id, url)
      return Promise.resolve(id)
    }),
    replaceVisit: vi.fn((id: number, url: string) => {
      visits.set(id, url)
      return Promise.resolve(id)
    }),
    recordTitle,
  }
  return { recorder, visits, titles, recordTitle }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('VisitTracker', () => {
  it('records web commits without credentials, fragments or repeats', async () => {
    const { recorder, visits } = fakeHistory()
    const tracker = new VisitTracker(recorder, () => 0)
    tracker.commit('https://user:pw@a.example/x#top', 'document', '')
    tracker.commit('https://a.example/x#other', 'push', '')
    tracker.commit('dainamo://history/', 'document', '')
    tracker.commit('about:blank', 'document', '')
    await settle()
    expect([...visits.values()]).toEqual(['https://a.example/x'])
  })

  it('passes on whether a new document was typed in the address bar', async () => {
    const recordVisit = vi.fn(() => Promise.resolve(1))
    const { recorder } = fakeHistory()
    const tracker = new VisitTracker({ ...recorder, recordVisit }, () => 0)
    tracker.commit('https://a.example/', 'document', 'A', true)
    tracker.commit('https://b.example/', 'document', 'B')
    await settle()
    expect(recordVisit).toHaveBeenNthCalledWith(1, 'https://a.example/', 'A', true)
    expect(recordVisit).toHaveBeenNthCalledWith(2, 'https://b.example/', 'B', false)
  })

  it('keeps the typed flag when a typed commit replaces the last visit (over budget)', async () => {
    const { recorder } = fakeHistory()
    const replaceVisit = vi.fn(() => Promise.resolve(1))
    const tracker = new VisitTracker({ ...recorder, replaceVisit }, () => 0, {
      ...VISIT_LIMITS,
      budgets: [{ visits: 1, windowMs: 60_000 }],
    })
    tracker.commit('https://a.example/', 'document', 'A')
    tracker.commit('https://b.example/', 'document', 'B', true)
    await settle()
    expect(replaceVisit).toHaveBeenCalledWith(1, 'https://b.example/', 'B', true)
  })

  it('never records URLs longer than the limit', async () => {
    const { recorder, visits, titles } = fakeHistory()
    const tracker = new VisitTracker(recorder, () => 0)
    const long = `https://a.example/${'x'.repeat(MAX_HISTORY_URL_LENGTH)}`
    tracker.commit(long, 'document', 'Long')
    tracker.title('Long page')
    await settle()
    expect(visits.size).toBe(0)
    expect(titles.size).toBe(0)
  })

  it('turns a pushState flood into one visit after the page’s own', async () => {
    const { recorder, visits } = fakeHistory()
    let time = 0
    const tracker = new VisitTracker(recorder, () => time)
    tracker.commit('https://a.example/', 'document', 'A')
    for (let n = 0; n < 1000; n += 1) {
      time += 10
      tracker.commit(`https://a.example/${n}`, 'push', 'A')
    }
    await settle()
    expect([...visits.values()]).toEqual(['https://a.example/', 'https://a.example/999'])
  })

  it('updates the visit of an entry replaced with replaceState', async () => {
    const { recorder, visits } = fakeHistory()
    let time = 0
    const tracker = new VisitTracker(recorder, () => time)
    tracker.commit('https://a.example/', 'document', 'A')
    for (let n = 0; n < 1000; n += 1) {
      time += 10_000
      tracker.commit(`https://a.example/?page=${n}`, 'replace', 'A')
    }
    await settle()
    expect([...visits.values()]).toEqual(['https://a.example/?page=999'])
  })

  it('records separate visits for same-document navigations a few seconds apart', async () => {
    const { recorder, visits } = fakeHistory()
    let time = 0
    const tracker = new VisitTracker(recorder, () => time)
    tracker.commit('https://a.example/feed', 'document', '')
    tracker.commit('https://a.example/post/1', 'push', '')
    time += VISIT_LIMITS.coalesceMs
    tracker.commit('https://a.example/post/2', 'push', '')
    await settle()
    expect([...visits.values()]).toEqual([
      'https://a.example/feed',
      'https://a.example/post/1',
      'https://a.example/post/2',
    ])
  })

  it('caps new visits per minute and per hour, replacing the last one beyond', async () => {
    const { recorder, visits } = fakeHistory()
    let time = 0
    const tracker = new VisitTracker(recorder, () => time)
    // A page navigating itself (new documents) as fast as Chromium allows (200 per 10 s).
    const commits = (minutes: number) => {
      for (let n = 0; n < minutes * 60 * 20; n += 1) {
        time += 50
        tracker.commit(`https://a.example/${time}`, 'document', '')
      }
    }
    commits(1)
    await settle()
    expect(visits.size).toBe(VISIT_LIMITS.budgets[0]?.visits)
    commits(119)
    await settle()
    expect(visits.size).toBe(2 * (VISIT_LIMITS.budgets[1]?.visits ?? 0))
    // The tab's last visit still shows where it is.
    expect([...visits.values()]).toContain(`https://a.example/${time}`)
  })

  it('records titles of the current page only, after its visit', async () => {
    const { recorder, titles, recordTitle } = fakeHistory()
    const tracker = new VisitTracker(recorder, () => 0)
    tracker.commit('https://a.example/', 'document', '')
    tracker.title('A')
    tracker.title('A')
    tracker.reset() // an error page committed
    tracker.title('Error page title')
    await settle()
    expect(titles).toEqual(new Map([['https://a.example/', 'A']]))
    expect(recordTitle).toHaveBeenCalledTimes(1)
  })

  it('does not coalesce across a document that was not recorded', async () => {
    const { recorder, visits } = fakeHistory()
    let time = 0
    const tracker = new VisitTracker(recorder, () => time)
    tracker.commit('https://a.example/', 'document', '')
    tracker.reset()
    time += 10
    tracker.commit('https://b.example/', 'document', '')
    await settle()
    expect(visits.size).toBe(2)
  })
})
