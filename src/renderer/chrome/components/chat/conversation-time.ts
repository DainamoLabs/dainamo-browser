const DAY_MS = 24 * 60 * 60 * 1000

/**
 * When a saved chat last changed, as its row in the list says it: the time today, "Yesterday",
 * the weekday within a week, else the date (with the year when it is not this year).
 */
export function conversationTime(updatedAt: number, now: number, locale?: string): string {
  const then = new Date(updatedAt)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (updatedAt >= startOfToday) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(then)
  }
  if (updatedAt >= startOfToday - DAY_MS) return 'Yesterday'
  if (updatedAt >= startOfToday - 6 * DAY_MS) {
    return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(then)
  }
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() !== today.getFullYear() && { year: 'numeric' }),
  }).format(then)
}
