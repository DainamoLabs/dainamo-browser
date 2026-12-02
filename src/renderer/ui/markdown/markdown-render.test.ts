import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'

const render = (source: string) =>
  renderToStaticMarkup(
    createElement(Markdown, {
      source,
      onOpenLink: () => undefined,
      onCopy: () => Promise.resolve(true),
    }),
  )

/** Every tag name in rendered markup. */
const tags = (html: string) => new Set([...html.matchAll(/<([a-z0-9]+)[\s>/]/g)].map((m) => m[1]))

/** Tags that load something, run something or navigate. */
const FETCHING_OR_ACTIVE = [
  'img',
  'image',
  'picture',
  'source',
  'video',
  'audio',
  'iframe',
  'frame',
  'object',
  'embed',
  'script',
  'link',
  'style',
  'svg',
  'a',
  'form',
  'input',
  'meta',
  'base',
]

describe('Markdown rendering of model output', () => {
  it('renders the supported subset as plain elements', () => {
    const html = render(
      '# Title\n\nSome *em* **strong** `code`\n\n- one\n- two\n\n> quote\n\n```js\nlet a = 1\n```\n\n| a |\n|---|\n| b |',
    )
    expect(html).toContain('<h1')
    expect(html).toContain('<em>em</em>')
    expect(html).toContain('strong</strong>')
    expect(html).toContain('<ul')
    expect(html).toContain('<blockquote')
    expect(html).toContain('<pre')
    expect(html).toContain('<table')
  })

  it('never renders an element that fetches, runs or navigates', () => {
    const html = render(
      [
        '![pixel](http://127.0.0.1:9/pixel.png)',
        '[![badge](https://img.example/badge.svg)](https://example.com/)',
        '<img src="http://127.0.0.1:9/x.png" onerror="alert(1)">',
        '<script>alert(1)</script><iframe src="https://evil.example/"></iframe>',
        '<a href="javascript:alert(1)">x</a> <svg onload=alert(1)>',
        '[js](javascript:alert(1)) [data](data:text/html,x) <javascript:alert(1)>',
        '<link rel=stylesheet href=https://evil.example/x.css><style>*{}</style>',
        '<form action=https://evil.example/><input name=x></form><base href=https://evil.example/>',
      ].join('\n\n'),
    )
    for (const tag of FETCHING_OR_ACTIVE) expect(tags(html).has(tag), tag).toBe(false)
    // Attributes (inside tags, not the escaped text): nothing that loads, runs or styles, and
    // no script or data URL anywhere.
    const openTags = html.match(/<[a-z][^>]*>/g) ?? []
    expect(openTags.length).toBeGreaterThan(5)
    for (const tag of openTags) {
      expect(tag).not.toMatch(/\s(src|href|srcset|action|style|on[a-z]+)=/i)
      expect(tag).not.toMatch(/="\s*(javascript|data|vbscript):/i)
    }
    // The image is shown as text, with its address.
    expect(html).toContain('[Image: pixel (http://127.0.0.1:9/pixel.png)]')
    // The raw HTML is visible text.
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('renders http(s) links as link-role elements showing their URL, never as anchors', () => {
    const html = render('[the docs](https://example.com/docs) and [bad](javascript:alert(1))')
    expect(html).toContain('role="link"')
    expect(html).toContain('title="https://example.com/docs"')
    expect(html).toContain('data-href="https://example.com/docs"')
    expect(tags(html).has('a')).toBe(false)
    // Only the http(s) link is one.
    expect(html.match(/role="link"/g)).toHaveLength(1)
    expect(html).not.toContain('javascript:')
    expect(html).toContain('bad')
  })
})
