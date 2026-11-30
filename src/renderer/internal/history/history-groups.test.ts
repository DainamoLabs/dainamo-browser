import { describe, expect, it } from 'vitest'
import type { HistoryEntry } from '@shared/ipc/contract'
import { groupHistoryByDay, hostLabel } from './history-groups'

let nextId = 1000
const visit = (url: string, at: Date): HistoryEntry => {
  nextId -= 1
  return { id: nextId, urlId: url.length, url, title: url, visitedAt: at.getTime() }
}

/** Local time, so the tests hold in any time zone. */
const local = (day: number, hour: number, minute = 0, second = 0, ms = 0) =>
  new Date(2026, 10, day, hour, minute, second, ms)

const NOW = local(30, 15)
const format = (date: Date) => `day ${date.getDate()}`

describe('groupHistoryByDay', () => {
  it('labels today, yesterday and older days, newest first', () => {
    const days = groupHistoryByDay(
      [
        visit('https://a.example/', local(30, 9)),
        visit('https://b.example/', local(29, 22)),
        visit('https://c.example/', local(28, 8)),
        visit('https://d.example/', local(1, 8)),
      ],
      NOW,
      format,
    )
    expect(days.map((day) => [day.key, day.label])).toEqual([
      ['2026-11-30', 'Today'],
      ['2026-11-29', 'Yesterday'],
      ['2026-11-28', 'day 28'],
      ['2026-11-01', 'day 1'],
    ])
  })

  it('splits at local midnight', () => {
    const days = groupHistoryByDay(
      [
        visit('https://after.example/', local(30, 0, 0, 0, 0)),
        visit('https://before.example/', local(29, 23, 59, 59, 999)),
      ],
      NOW,
      format,
    )
    expect(days.map((day) => [day.label, day.rows.map((row) => row.url)])).toEqual([
      ['Today', ['https://after.example/']],
      ['Yesterday', ['https://before.example/']],
    ])
  })

  it('knows yesterday across a month boundary, early in the morning', () => {
    const days = groupHistoryByDay(
      [visit('https://a.example/', new Date(2026, 10, 30, 23))],
      new Date(2026, 11, 1, 0, 5),
      format,
    )
    expect(days.map((day) => day.label)).toEqual(['Yesterday'])
  })

  it('collapses back-to-back visits to a page, but not visits with others between', () => {
    const a1 = visit('https://a.example/', local(30, 12, 3))
    const a2 = visit('https://a.example/', local(30, 12, 2))
    const b = visit('https://b.example/', local(30, 12, 1))
    const a3 = visit('https://a.example/', local(30, 12, 0))
    const a4 = visit('https://a.example/', local(29, 23))
    const [today, yesterday] = groupHistoryByDay([a1, a2, b, a3, a4], NOW, format)
    expect(today?.rows.map((row) => [row.url, row.visitIds, row.visitedAt])).toEqual([
      ['https://a.example/', [a1.id, a2.id], a1.visitedAt],
      ['https://b.example/', [b.id], b.visitedAt],
      ['https://a.example/', [a3.id], a3.visitedAt],
    ])
    // Not merged across days.
    expect(yesterday?.rows.map((row) => row.visitIds)).toEqual([[a4.id]])
    expect(today?.rows.map((row) => row.dayStart)).toEqual(
      Array.from({ length: 3 }, () => local(30, 0).getTime()),
    )
    expect(yesterday?.rows[0]?.dayStart).toBe(local(29, 0).getTime())
  })

  it('returns nothing for no history', () => {
    expect(groupHistoryByDay([], NOW, format)).toEqual([])
  })
})

describe('hostLabel', () => {
  it('shows the host without www', () => {
    expect(hostLabel('https://www.example.com/path')).toBe('example.com')
    expect(hostLabel('http://127.0.0.1:8080/')).toBe('127.0.0.1:8080')
    expect(hostLabel('not a url')).toBe('not a url')
  })
})
