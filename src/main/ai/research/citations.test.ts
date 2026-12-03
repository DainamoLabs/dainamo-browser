import { describe, expect, it } from 'vitest'
import { RESEARCH_LIMITS } from '@shared/research'
import { normalizeForQuote, occursIn, resolveCitations } from './citations'

const SOURCES = [
  { number: 1, text: 'Wind turbines turn their blades slowly.\nThey   make POWER.' },
  { number: 2, text: 'Solar panels face south in the northern hemisphere.' },
  { number: 3, text: null },
]

describe('resolveCitations', () => {
  it('cites only numbers of sources that were sent', () => {
    const resolved = resolveCitations(
      'Turbines turn [1]. Panels face south [2]. Both [1, 2]. Again [2].',
      SOURCES,
    )
    expect(resolved).toEqual({ citations: [1, 2], invalid: 0, quotes: [] })
  })

  it('counts unknown numbers and failed sources as invalid, never as citations', () => {
    const resolved = resolveCitations('A [0]. B [4]. C [3]. D [1, 9]. E [999].', SOURCES)
    // [1, 9] is invalid as a whole: source 1 is not cited by it.
    expect(resolved.citations).toEqual([])
    expect(resolved.invalid).toBe(5)
    expect(resolveCitations('"Wind turbines" [1, 9] and [2]', SOURCES)).toEqual({
      citations: [2],
      invalid: 1,
      quotes: [],
    })
  })

  it('ignores markers in code and links, and malformed ones', () => {
    const resolved = resolveCitations(
      ['`[1]` and [x] and [2](https://e.example/)', '', '```', '[2]', '```'].join('\n'),
      SOURCES,
    )
    expect(resolved).toEqual({ citations: [], invalid: 0, quotes: [] })
  })

  it('checks quotes against the text sent, folding case, whitespace, quotes and dashes', () => {
    const resolved = resolveCitations(
      [
        'They say "Wind turbines turn their blades slowly." [1]',
        'and “they make power” [1],',
        'and "panels face north" [2],',
        'and "solar panels" [1, 2],',
        'and "turbines" [9].',
      ].join(' '),
      SOURCES,
    )
    expect(resolved.quotes).toEqual([
      { numbers: [1], text: 'Wind turbines turn their blades slowly.', found: true },
      { numbers: [1], text: 'they make power', found: true },
      { numbers: [2], text: 'panels face north', found: false },
      { numbers: [1, 2], text: 'solar panels', found: true },
    ])
    // A quote before an invalid marker is not checked (and not shown as found).
    expect(resolved.invalid).toBe(1)
  })

  it('bounds the work on huge answers and huge counts', () => {
    const answer = '"x" [1] '.repeat(2_000) + '[7] '.repeat(20_000)
    const resolved = resolveCitations(answer, SOURCES)
    expect(resolved.quotes).toHaveLength(RESEARCH_LIMITS.maxQuotes)
    expect(resolved.invalid).toBe(RESEARCH_LIMITS.maxInvalid)
    expect(resolved.citations).toEqual([1])
  })

  it('stays fast on quotes built to make naive matching quadratic', () => {
    const text = 'a'.repeat(60_000)
    const quote = `${'a'.repeat(499)}b`
    const answer = `"${quote}" [1] `.repeat(RESEARCH_LIMITS.maxQuotes)
    const start = performance.now()
    const resolved = resolveCitations(answer, [{ number: 1, text }])
    expect(performance.now() - start).toBeLessThan(2_000)
    expect(resolved.quotes.every((check) => !check.found)).toBe(true)
  })
})

describe('quote check bounds', () => {
  it('leaves quotes unchecked, not "not found", when NFKC would grow a source too much', () => {
    // U+FDFA is one code unit that NFKC turns into 18.
    const grown = '\ufdfa'.repeat(60_000)
    const answer = `"never there" [1] `.repeat(RESEARCH_LIMITS.maxQuotes) + '"x" [2]'
    const start = performance.now()
    const resolved = resolveCitations(answer, [
      { number: 1, text: grown },
      { number: 2, text: 'x marks' },
    ])
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(resolved.citations).toEqual([1, 2])
    expect(resolved.quotes).toEqual([{ numbers: [2], text: 'x', found: true }])
  })

  it('stops checking at the scan budget, leaving later quotes unchecked', () => {
    const sources = [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
      number,
      text: `${String(number)} `.repeat(30_000),
    }))
    const answer = '"absent words" [1, 2, 3, 4, 5, 6, 7, 8] '.repeat(RESEARCH_LIMITS.maxQuotes)
    const start = performance.now()
    const resolved = resolveCitations(answer, sources)
    expect(performance.now() - start).toBeLessThan(2_000)
    const perQuote = sources.reduce((sum, source) => sum + source.text.trim().length, 0)
    expect(resolved.quotes).toHaveLength(Math.floor(RESEARCH_LIMITS.maxQuoteScan / perQuote))
    expect(resolved.quotes.every((quote) => !quote.found)).toBe(true)
  })
})

describe('quote matching', () => {
  it('normalizes text the same way on both sides', () => {
    expect(normalizeForQuote('  The Turbine’s  “Blade” — x​ ')).toBe('the turbine\'s "blade" - x')
  })

  it('finds a pattern with Knuth-Morris-Pratt, including overlaps', () => {
    expect(occursIn('abababc', 'ababc')).toBe(true)
    expect(occursIn('aaaa', 'aaab')).toBe(false)
    expect(occursIn('abc', '')).toBe(true)
    expect(occursIn('ab', 'abc')).toBe(false)
  })
})
