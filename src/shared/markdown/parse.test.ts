import { describe, expect, it } from 'vitest'
import {
  MARKDOWN_LIMITS,
  parseInline,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from './parse'

/**
 * Speed is judged against ordinary Markdown of the same size, parsed in the same run, so the
 * budgets hold on a slow or loaded machine: hostile input may cost a few times as much
 * (measured on an M-series Mac: at most 1.4x streamed, 2.3x in one parse), while a
 * quadratic path costs hundreds of times as much (mutation-tested: 43 s against 0.15 s).
 */
const MAX_SLOWDOWN = 6
/** Below this, timings are noise (a timer tick, a garbage collection). */
const NOISE_MS = 50

const ORDINARY_MARKDOWN = [
  '## A heading\n\n',
  'Some prose with **strong** and _emphasis_, a [link](https://example.com/docs?a=1) and ',
  '`inline code`, plus a bare https://example.org/path address.\n\n',
  '- a list item with `code`\n- another with a [link](https://example.com/x)\n\n',
  '> a quote with *emphasis*\n\n',
  '```ts\nconst answer = 42\n```\n\n',
  '| a | b |\n|---|---|\n| 1 | 2 |\n\n',
].join('')

/** `unit` repeated to exactly `length` characters. */
const fill = (unit: string, length: number) =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length)

/** How long `work` takes, in milliseconds. */
const timed = (work: () => void) => {
  const started = performance.now()
  work()
  return performance.now() - started
}

/** The median of three runs of `work` (the baseline: robust to one slow run). */
const baseline = (work: () => void) => {
  const runs = [timed(work), timed(work), timed(work)].sort((a, b) => a - b)
  return runs[1] ?? 0
}

/** An answer arriving in 100-character deltas, each prefix parsed whole. */
const streamed = (payload: string) => () => {
  for (let end = 100; end <= payload.length; end += 100) parseMarkdown(payload.slice(0, end))
}

/** Every inline node of a tree, depth first. */
function inlines(blocks: readonly MarkdownBlock[]): MarkdownInline[] {
  const out: MarkdownInline[] = []
  const visitInline = (node: MarkdownInline) => {
    out.push(node)
    if ('children' in node) node.children.forEach(visitInline)
  }
  const visit = (block: MarkdownBlock) => {
    switch (block.type) {
      case 'paragraph':
      case 'heading':
        block.children.forEach(visitInline)
        break
      case 'quote':
        block.children.forEach(visit)
        break
      case 'list':
        block.items.forEach((item) => {
          item.forEach(visit)
        })
        break
      case 'table':
        block.head.forEach((cell) => {
          cell.forEach(visitInline)
        })
        block.rows.forEach((row) => {
          row.forEach((cell) => {
            cell.forEach(visitInline)
          })
        })
        break
      case 'code':
      case 'rule':
        break
    }
  }
  blocks.forEach(visit)
  return out
}

const links = (blocks: readonly MarkdownBlock[]) =>
  inlines(blocks).flatMap((node) => (node.type === 'link' ? [node.href] : []))

/** All text a tree shows, concatenated (code blocks included). */
function shownText(blocks: readonly MarkdownBlock[]): string {
  const parts: string[] = []
  const inline = (node: MarkdownInline) => {
    if (node.type === 'text' || node.type === 'code') parts.push(node.text)
    else if (node.type === 'image') parts.push(node.alt, node.src)
    else if ('children' in node) node.children.forEach(inline)
  }
  const visit = (block: MarkdownBlock) => {
    if (block.type === 'code') parts.push(block.text)
    else if (block.type === 'paragraph' || block.type === 'heading') block.children.forEach(inline)
    else if (block.type === 'quote') block.children.forEach(visit)
    else if (block.type === 'list') {
      block.items.forEach((item) => {
        item.forEach(visit)
      })
    }
  }
  blocks.forEach(visit)
  return parts.join('')
}

const depthOf = (blocks: readonly MarkdownBlock[]): number => {
  let deepest = 0
  for (const block of blocks) {
    if (block.type === 'quote') deepest = Math.max(deepest, 1 + depthOf(block.children))
    if (block.type === 'list') {
      for (const item of block.items) deepest = Math.max(deepest, 1 + depthOf(item))
    }
  }
  return deepest
}

const inlineDepth = (nodes: readonly MarkdownInline[]): number => {
  let deepest = 0
  for (const node of nodes) {
    if ('children' in node) deepest = Math.max(deepest, 1 + inlineDepth(node.children))
  }
  return deepest
}

describe('parseMarkdown: the supported subset', () => {
  it('parses paragraphs, headings, rules and line breaks', () => {
    expect(parseMarkdown('# Title\n\nFirst line\nsecond line\n\n---\n\n### Small ##')).toEqual([
      { type: 'heading', level: 1, children: [{ type: 'text', text: 'Title' }] },
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'First line' },
          { type: 'break' },
          { type: 'text', text: 'second line' },
        ],
      },
      { type: 'rule' },
      { type: 'heading', level: 3, children: [{ type: 'text', text: 'Small' }] },
    ])
    expect(parseMarkdown('#hashtag')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: '#hashtag' }] },
    ])
  })

  it('parses emphasis, strong, strikethrough and inline code', () => {
    expect(parseInline('a *b* __c__ ~~d~~ `e*f*` ***g***')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'emphasis', children: [{ type: 'text', text: 'b' }] },
      { type: 'text', text: ' ' },
      { type: 'strong', children: [{ type: 'text', text: 'c' }] },
      { type: 'text', text: ' ' },
      { type: 'strike', children: [{ type: 'text', text: 'd' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'e*f*' },
      { type: 'text', text: ' ' },
      {
        type: 'emphasis',
        children: [{ type: 'strong', children: [{ type: 'text', text: 'g' }] }],
      },
    ])
    // Intraword underscores and lone asterisks stay text.
    expect(parseInline('snake_case_name and 2 * 3 * 4')).toEqual([
      { type: 'text', text: 'snake_case_name and 2 * 3 * 4' },
    ])
    expect(parseInline('**unclosed')).toEqual([{ type: 'text', text: '**unclosed' }])
  })

  it('parses fenced code blocks, keeping their text verbatim', () => {
    expect(parseMarkdown('```ts\nconst a = 1 < 2 && "<b>"\n\n**not bold**\n```\nafter')).toEqual([
      {
        type: 'code',
        language: 'ts',
        text: 'const a = 1 < 2 && "<b>"\n\n**not bold**',
      },
      { type: 'paragraph', children: [{ type: 'text', text: 'after' }] },
    ])
    // An unclosed fence (a streaming answer) runs to the end.
    expect(parseMarkdown('~~~\npartial')).toEqual([{ type: 'code', language: '', text: 'partial' }])
    // The language label is a plain word.
    expect(parseMarkdown('```<img src=x onerror=alert(1)>\nx\n```')[0]).toMatchObject({
      type: 'code',
      language: 'img',
    })
  })

  it('parses bullet and ordered lists, nested, and lists right after a paragraph', () => {
    expect(parseMarkdown('Steps:\n1. one\n2. two\n   - sub *a*\n   - sub b\n3. three')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Steps:' }] },
      {
        type: 'list',
        ordered: true,
        start: 1,
        items: [
          [{ type: 'paragraph', children: [{ type: 'text', text: 'one' }] }],
          [
            { type: 'paragraph', children: [{ type: 'text', text: 'two' }] },
            {
              type: 'list',
              ordered: false,
              start: 1,
              items: [
                [
                  {
                    type: 'paragraph',
                    children: [
                      { type: 'text', text: 'sub ' },
                      { type: 'emphasis', children: [{ type: 'text', text: 'a' }] },
                    ],
                  },
                ],
                [{ type: 'paragraph', children: [{ type: 'text', text: 'sub b' }] }],
              ],
            },
          ],
          [{ type: 'paragraph', children: [{ type: 'text', text: 'three' }] }],
        ],
      },
    ])
    expect(parseMarkdown('3) c\n4) d')[0]).toMatchObject({ type: 'list', ordered: true, start: 3 })
    // Loose items (blank lines between them) are still one list.
    expect(parseMarkdown('- a\n\n- b\n\n  more b')).toEqual([
      {
        type: 'list',
        ordered: false,
        start: 1,
        items: [
          [{ type: 'paragraph', children: [{ type: 'text', text: 'a' }] }],
          [
            { type: 'paragraph', children: [{ type: 'text', text: 'b' }] },
            { type: 'paragraph', children: [{ type: 'text', text: 'more b' }] },
          ],
        ],
      },
    ])
  })

  it('parses block quotes, including nested quotes and lazy lines', () => {
    expect(parseMarkdown('> quoted\nlazy\n> > inner')).toEqual([
      {
        type: 'quote',
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'quoted' },
              { type: 'break' },
              { type: 'text', text: 'lazy' },
            ],
          },
          {
            type: 'quote',
            children: [{ type: 'paragraph', children: [{ type: 'text', text: 'inner' }] }],
          },
        ],
      },
    ])
  })

  it('parses tables with alignment', () => {
    expect(parseMarkdown('| a | b |\n|:--|--:|\n| 1 | **2** |\n| x \\| y |')).toEqual([
      {
        type: 'table',
        align: ['left', 'right'],
        head: [[{ type: 'text', text: 'a' }], [{ type: 'text', text: 'b' }]],
        rows: [
          [
            [{ type: 'text', text: '1' }],
            [{ type: 'strong', children: [{ type: 'text', text: '2' }] }],
          ],
          [[{ type: 'text', text: 'x | y' }], []],
        ],
      },
    ])
    // A header and delimiter row of different widths is not a table.
    expect(parseMarkdown('| a | b |\n|---|')[0]?.type).toBe('paragraph')
  })

  it('parses http(s) links: inline, angle-bracket and bare', () => {
    expect(
      parseInline('[the *docs*](https://example.com/a_(b) "t") and <http://x.test/y>'),
    ).toEqual([
      {
        type: 'link',
        href: 'https://example.com/a_(b)',
        children: [
          { type: 'text', text: 'the ' },
          { type: 'emphasis', children: [{ type: 'text', text: 'docs' }] },
        ],
      },
      { type: 'text', text: ' and ' },
      {
        type: 'link',
        href: 'http://x.test/y',
        children: [{ type: 'text', text: 'http://x.test/y' }],
      },
    ])
    expect(parseInline('See https://example.com/path_x?q=1. Or (https://example.org/).')).toEqual([
      { type: 'text', text: 'See ' },
      {
        type: 'link',
        href: 'https://example.com/path_x?q=1',
        children: [{ type: 'text', text: 'https://example.com/path_x?q=1' }],
      },
      { type: 'text', text: '. Or (' },
      {
        type: 'link',
        href: 'https://example.org/',
        children: [{ type: 'text', text: 'https://example.org/' }],
      },
      { type: 'text', text: ').' },
    ])
    // An IDN host is shown as what it is.
    expect(links(parseMarkdown('[bank](https://ex\u0430mple.com/)'))).toEqual([
      'https://xn--exmple-4nf.com/',
    ])
  })
})

describe('parseMarkdown: hostile input', () => {
  it('never makes a link of anything but http(s)', () => {
    const hostile = [
      '[click](javascript:alert(1))',
      '[click](JaVaScRiPt:alert(1))',
      '[click](  javascript:alert(1) )',
      '[click](java\tscript:alert(1))',
      '[click](data:text/html,<script>alert(1)</script>)',
      '[click](file:///etc/passwd)',
      '[click](dainamo://settings)',
      '[click](vbscript:msgbox)',
      '[click](//evil.example/)',
      '[click](/relative)',
      '[click](https://bank.example@evil.example/)',
      '[click](https://user:pass@evil.example/)',
      '[click](<javascript:alert(1)>)',
      '<javascript:alert(1)>',
      '<data:text/html,x>',
      'javascript:alert(1)',
      `[long](https://example.com/${'a'.repeat(3000)})`,
      '[x](https://exa\u202Emple.com)',
      '[x](https://exam\u200Bple.com/)',
    ]
    for (const source of hostile) {
      const blocks = parseMarkdown(source)
      expect(links(blocks), source.slice(0, 60)).toEqual([])
    }
    // The link's text stays (its target is dropped).
    expect(shownText(parseMarkdown('[click me](javascript:alert(1))'))).toBe('click me')
  })

  it('keeps images as text and never as a link or a fetch', () => {
    const blocks = parseMarkdown(
      '![tracking pixel](http://127.0.0.1:1/pixel.png) and [![badge](https://x.test/b.svg)](https://x.test/)',
    )
    const nodes = inlines(blocks)
    expect(nodes.filter((node) => node.type === 'image')).toEqual([
      { type: 'image', alt: 'tracking pixel', src: 'http://127.0.0.1:1/pixel.png' },
      { type: 'image', alt: 'badge', src: 'https://x.test/b.svg' },
    ])
    // The only link is the outer one; the image inside it is still text.
    expect(links(blocks)).toEqual(['https://x.test/'])
  })

  it('renders HTML as text', () => {
    const source =
      '<img src=x onerror="alert(1)"><script>alert(1)</script><a href="javascript:x">a</a>'
    const blocks = parseMarkdown(source)
    expect(links(blocks)).toEqual([])
    expect(shownText(blocks)).toBe(source)
  })

  it('strips bidi controls from prose and shows them in code', () => {
    const blocks = parseMarkdown(
      '[safe\u202Etxt.exe](https://example.com/) `a\u202Eb`\n\n```\nif (x\u2067) {}\n```',
    )
    expect(inlines(blocks)).toContainEqual({
      type: 'link',
      href: 'https://example.com/',
      children: [{ type: 'text', text: 'safetxt.exe' }],
    })
    expect(inlines(blocks)).toContainEqual({ type: 'code', text: 'a<U+202E>b' })
    expect(blocks.at(-1)).toEqual({ type: 'code', language: '', text: 'if (x<U+2067>) {}' })
    expect(shownText(parseMarkdown('a\u0000b\u0007c\u009Fd'))).toBe('abcd')
  })

  it('caps nesting depth', () => {
    const quotes = parseMarkdown(`${'>'.repeat(500)} deep`)
    expect(depthOf(quotes)).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxBlockDepth)
    expect(shownText(quotes)).toContain('deep')
    const lists = parseMarkdown(
      Array.from({ length: 200 }, (_, level) => `${'  '.repeat(level)}- item ${level}`).join('\n'),
    )
    expect(depthOf(lists)).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxBlockDepth)
    expect(shownText(lists)).toContain('item 199')
    const emphasis = parseInline(`${'*_'.repeat(400)}x${'_*'.repeat(400)}`)
    expect(inlineDepth(emphasis)).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxInlineDepth)
    const brackets = parseInline(`${'['.repeat(500)}x${'](https://e.test/)'.repeat(500)}`)
    expect(inlineDepth(brackets)).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxInlineDepth)
  })

  it(
    'stays fast when an answer streams in, re-parsed after every delta',
    () => {
      // An answer of 30K characters in 100-character deltas, each prefix parsed whole (the
      // renderer throttles this, but the parser must not depend on it).
      const budget = Math.max(
        baseline(streamed(fill(ORDINARY_MARKDOWN, 30_000))) * MAX_SLOWDOWN,
        NOISE_MS,
      )
      const payloads = [
        fill(`http://${')'.repeat(2040)} `, 30_000),
        fill(`${'[]('.repeat(680)})`, 30_000),
        fill(`[a](${'('.repeat(40)}x`, 30_000),
        fill('[a](<', 30_000),
        fill('![a](', 30_000),
        fill('**a _b `c [d](e ', 30_000),
        fill('https://a.test/', 30_000),
      ]
      for (const payload of payloads) {
        expect(timed(streamed(payload)), payload.slice(0, 20)).toBeLessThan(budget)
      }
    },
    // A slow CI machine needs time for the baseline too; a quadratic path fails the budget.
    60_000,
  )

  it('stays fast on huge and pathological input', () => {
    const ordinary = fill(ORDINARY_MARKDOWN, MARKDOWN_LIMITS.maxLength)
    const budget = Math.max(
      (baseline(() => {
        for (let round = 0; round < 10; round += 1) parseMarkdown(ordinary)
      }) /
        10) *
        MAX_SLOWDOWN,
      NOISE_MS,
    )
    const cases = [
      'a'.repeat(MARKDOWN_LIMITS.maxLength * 3),
      '*a '.repeat(30_000),
      '_x'.repeat(30_000) + 'x* '.repeat(20_000),
      '`'.repeat(50_000),
      '` '.repeat(40_000),
      '['.repeat(50_000) + ']'.repeat(50_000),
      '[a]('.repeat(20_000),
      '![a]('.repeat(20_000),
      '[a](<'.repeat(20_000),
      '[a](x "'.repeat(14_000),
      `[a](${'x'.repeat(2000)} `.repeat(45),
      '<'.repeat(80_000),
      `# ${' '.repeat(90_000)}#`,
      '- '.repeat(40_000),
      '> '.repeat(40_000),
      '\n'.repeat(90_000),
      '- a\n\n'.repeat(15_000),
      '|a|\n|-|\n'.repeat(10_000),
      'https://a.test/'.repeat(5_000),
      '~~a '.repeat(25_000),
      '\\'.repeat(90_000),
      '1. a\n   '.repeat(12_000),
    ]
    for (const source of cases) {
      let blocks: unknown = null
      const elapsed = timed(() => {
        blocks = parseMarkdown(source)
      })
      expect(Array.isArray(blocks)).toBe(true)
      expect(elapsed, source.slice(0, 20)).toBeLessThan(budget)
    }
  }, 60_000)

  it('caps the node count, keeping the rest as text', () => {
    const blocks = parseMarkdown('*a* '.repeat(30_000))
    // Tokens are capped; emphasis adds at most one node per pair of delimiter tokens.
    expect(inlines(blocks).length).toBeLessThanOrEqual(MARKDOWN_LIMITS.maxNodes * 1.5)
    expect(shownText(blocks).length).toBeGreaterThan(30_000)
  })

  it('never throws on random input', () => {
    const alphabet = [
      '*',
      '_',
      '~',
      '`',
      '[',
      ']',
      '(',
      ')',
      '<',
      '>',
      '!',
      '#',
      '-',
      '|',
      '\\',
      '\n',
      ' ',
      'a',
      '1.',
      'http://x.y',
      '\u202E',
      '> ',
    ]
    let seed = 7
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return seed / 2_147_483_648
    }
    for (let round = 0; round < 300; round += 1) {
      const length = Math.floor(random() * 400)
      let source = ''
      for (let index = 0; index < length; index += 1) {
        source += alphabet[Math.floor(random() * alphabet.length)] ?? ''
      }
      const blocks = parseMarkdown(source)
      for (const href of links(blocks)) expect(href).toMatch(/^https?:\/\//)
    }
  })
})
