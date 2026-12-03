import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FeatureCards, LATER_FEATURES } from './FeatureCards'

const html = renderToStaticMarkup(createElement(FeatureCards, { onAskAi: () => undefined }))

/** Each card's markup (the list items), in order. */
const cards = [...html.matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map((match) => match[0])

/** What can take the focus or be activated in `markup`. */
const INTERACTIVE = /<(button|a|input|select|textarea)\b|\btabindex=|\brole="(button|link)"/

describe('the new-tab feature cards', () => {
  it('shows Ask AI first, Research, then the later phases', () => {
    expect(cards).toHaveLength(2 + LATER_FEATURES.length)
    // Every card's title is an h3 (Ask AI's holds its button).
    const titles = cards.map((card) =>
      /<h3 data-testid="feature-card-title"[^>]*>([\s\S]*?)<\/h3>/
        .exec(card)?.[1]
        ?.replace(/<[^>]+>/g, ''),
    )
    expect(titles).toEqual(['Ask AI', 'Research', 'Automate', 'Memory'])
  })

  it('makes Ask AI a real button, keyboard reachable', () => {
    const [askAi] = cards
    expect(askAi).toMatch(/<button type="button" data-testid="feature-card-ask-ai"/)
    expect(askAi).toContain('data-available="true"')
    expect(askAi).not.toContain('Coming later')
    expect(askAi).not.toContain('WIP')
  })

  it('says where Research works (the AI sidebar), as plain text, nothing clickable', () => {
    const research = cards[1] ?? ''
    expect(research).toContain('data-available="sidebar"')
    expect(research).toContain('>In the AI sidebar<')
    expect(research).toContain('open tabs')
    expect(research).not.toContain('Coming later')
    expect(research).not.toMatch(INTERACTIVE)
    expect(research).not.toMatch(/cursor-pointer|hover:/)
  })

  it('shows later phases as plain text marked "Coming later", nothing clickable', () => {
    for (const card of cards.slice(2)) {
      expect(card).toContain('data-available="false"')
      expect(card).toContain('>Coming later<')
      expect(card).not.toMatch(INTERACTIVE)
      expect(card).not.toMatch(/cursor-pointer|hover:/)
    }
    expect(html).not.toContain('WIP')
  })
})
