import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown } from './markdown/parse'
import { citationInlines, citationMarkers, quoteKey, scanCitations } from './research'

const markers = (text: string) =>
  scanCitations(text).flatMap((segment) => (segment.type === 'citation' ? [segment] : []))

describe('scanCitations', () => {
  it('finds single and listed markers, keeping the text around them', () => {
    expect(scanCitations('Turbines spin [1]. Blades bend [2, 3].')).toEqual([
      { type: 'text', text: 'Turbines spin ' },
      { type: 'citation', raw: '[1]', numbers: [1], quote: null },
      { type: 'text', text: '. Blades bend ' },
      { type: 'citation', raw: '[2, 3]', numbers: [2, 3], quote: null },
      { type: 'text', text: '.' },
    ])
    expect(markers('a[1][2]b').map((marker) => marker.numbers)).toEqual([[1], [2]])
    expect(markers('[1,2]')[0]?.numbers).toEqual([1, 2])
  })

  it('leaves malformed markers as text', () => {
    for (const text of [
      '[x]',
      '[]',
      '[1.5]',
      '[-1]',
      '[1234]',
      '[1,]',
      '[ 1]',
      '[1](javascript:alert(1))',
      '[^1]',
      '[1, 2, 3, 4, 5, 6, 7, 8, 9]',
    ]) {
      expect(markers(text), text).toEqual([])
    }
    // Unknown numbers are still markers here: main decides they are not sources.
    expect(markers('[0] [999]').map((marker) => marker.numbers)).toEqual([[0], [999]])
  })

  it('takes the quote in straight or curly double quotes right before a marker', () => {
    expect(markers('It says "blades turn slowly" [2].')[0]?.quote).toBe('blades turn slowly')
    expect(markers('It says “blades turn” [1]')[0]?.quote).toBe('blades turn')
    expect(markers('"a" and "b"[1]')[0]?.quote).toBe('b')
    // Only directly before: words between, or nothing quoted, is no quote.
    expect(markers('"a" said [1]')[0]?.quote).toBeNull()
    expect(markers('"" [1]')[0]?.quote).toBeNull()
    expect(markers('no quote [1]')[0]?.quote).toBeNull()
    // A quote never reaches back past the previous marker.
    expect(markers('"x [1] y" [2]')[1]?.quote).toBeNull()
    // Too long to be a quote.
    expect(markers(`"${'w'.repeat(501)}" [1]`)[0]?.quote).toBeNull()
    expect(markers(`"${'w'.repeat(500)}" [1]`)[0]?.quote).toHaveLength(500)
  })

  it('stays linear on hostile input', () => {
    const ordinary = 'Plain words of an answer, cited [1] and quoted "like this" [2]. '.repeat(500)
    const hostile = '"[1]'.repeat(8_000) + '"'.repeat(30_000) + '[1, 2, 3'.repeat(4_000)
    const time = (text: string) => {
      const start = performance.now()
      for (let round = 0; round < 5; round += 1) scanCitations(text)
      return performance.now() - start
    }
    time(ordinary)
    const base = time(ordinary) / ordinary.length
    const worst = time(hostile) / hostile.length
    expect(worst).toBeLessThan(Math.max(base * 20, 0.002))
  })
})

describe('citationInlines and citationMarkers', () => {
  it('joins text split at brackets and never looks inside links or code', () => {
    const nodes = citationInlines(
      parseInline('See [1] and `[2]` and [3](https://x.example/) "q" [4]'),
    )
    const found = nodes.flatMap((node) => (node.type === 'citation' ? [node] : []))
    expect(found.map((node) => node.numbers)).toEqual([[1], [4]])
    expect(found[1]?.quote).toBe('q')
    expect(nodes.some((node) => node.type === 'link')).toBe(true)
    expect(nodes.some((node) => node.type === 'code' && node.text === '[2]')).toBe(true)
  })

  it('finds markers in emphasis, lists, quotes, headings and tables, not in code blocks', () => {
    const blocks = parseMarkdown(
      [
        '# Heading [1]',
        '',
        'Text *with [2]* here.',
        '',
        '- item [3]',
        '',
        '> quoted [4]',
        '',
        '| a | b |',
        '| - | - |',
        '| [5] | x |',
        '',
        '```',
        'code [6]',
        '```',
      ].join('\n'),
    )
    expect(citationMarkers(blocks).map((marker) => marker.numbers)).toEqual([
      [1],
      [2],
      [3],
      [4],
      [5],
    ])
  })

  it('keys quotes by their numbers and text', () => {
    expect(quoteKey([1, 2], 'a')).not.toBe(quoteKey([1], 'a'))
    expect(quoteKey([1], 'a')).toBe(quoteKey([1], 'a'))
  })
})
