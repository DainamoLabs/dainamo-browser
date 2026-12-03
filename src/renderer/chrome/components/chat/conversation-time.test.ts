import { describe, expect, it } from 'vitest'
import { conversationTime } from './conversation-time'

const at = (year: number, month: number, day: number, hour = 12) =>
  new Date(year, month - 1, day, hour).getTime()

describe('conversationTime', () => {
  const now = at(2026, 12, 3, 15)

  it('says the time today, then Yesterday and the weekday within a week', () => {
    expect(conversationTime(at(2026, 12, 3, 9), now, 'en-US')).toBe('9:00 AM')
    expect(conversationTime(at(2026, 12, 2, 23), now, 'en-US')).toBe('Yesterday')
    expect(conversationTime(at(2026, 11, 28), now, 'en-US')).toBe('Saturday')
  })

  it('says the date further back, with the year when it is another year', () => {
    expect(conversationTime(at(2026, 11, 20), now, 'en-US')).toBe('Nov 20')
    expect(conversationTime(at(2025, 11, 20), now, 'en-US')).toBe('Nov 20, 2025')
  })
})
