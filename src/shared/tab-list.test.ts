import { describe, expect, it } from 'vitest'
import {
  buildTabList,
  isListableUrl,
  TAB_LIST_LIMITS,
  tabListAddress,
  tabListText,
  tabListTitle,
} from './tab-list'

describe('tab list addresses (P3-2, D-142)', () => {
  it('keeps the host and path only: no scheme, credentials, query or fragment', () => {
    expect(tabListAddress('https://user:pw@mail.example:8443/inbox/?q=from:bob#msg-1')).toBe(
      'mail.example:8443/inbox',
    )
    expect(tabListAddress('http://example.com/')).toBe('example.com')
    expect(tabListAddress('https://shop.example/cart;jsessionid=ABC123/items')).toBe(
      'shop.example/cart/items',
    )
  })

  it('elides token-like path segments but keeps words, slugs and short ids', () => {
    expect(tabListAddress('https://drive.example/file/d/1aB2cD3eF4gH5iJ6kL7mN8oP9qR/view')).toBe(
      'drive.example/file/d/…/view',
    )
    expect(tabListAddress('https://blog.example/how-to-bake-sourdough-bread-at-home')).toBe(
      'blog.example/how-to-bake-sourdough-bread-at-home',
    )
    expect(tabListAddress('https://shop.example/item/12345/v2')).toBe('shop.example/item/12345/v2')
  })

  it("names Dainamo's own pages and nothing else", () => {
    expect(tabListAddress('dainamo://settings/ai')).toBe('dainamo://settings')
    expect(tabListAddress('about:blank')).toBe('')
    expect(tabListAddress('data:text/html,secret')).toBe('')
    expect(tabListAddress('file:///Users/me/secret.pdf')).toBe('')
    expect(tabListAddress('not a url')).toBe('')
    expect(isListableUrl('https://a.example/')).toBe(true)
    expect(isListableUrl('dainamo://history/')).toBe(true)
    expect(isListableUrl('blob:https://a.example/1')).toBe(false)
  })

  it('bounds an address', () => {
    const long = `https://a.example/${'word-'.repeat(100)}`
    expect(Array.from(tabListAddress(long))).toHaveLength(TAB_LIST_LIMITS.maxAddressLength)
  })
})

describe('tab list titles (P3-2, D-142)', () => {
  it('drops a title that is the address or shows its query or fragment', () => {
    const url = 'https://mail.example/inbox?q=from%3Abob#msg-7'
    expect(tabListTitle('mail.example/inbox?q=from:bob', url)).toBe('')
    expect(tabListTitle('https://mail.example/inbox', url)).toBe('')
    expect(tabListTitle('www.mail.example', 'https://www.mail.example/')).toBe('')
    expect(tabListTitle('Search q=from:bob', url)).toBe('')
    expect(tabListTitle('Message msg-7', url)).toBe('')
    expect(tabListTitle('Inbox (3)', url)).toBe('Inbox (3)')
  })

  it('cleans and bounds a title, and has none for other schemes', () => {
    expect(tabListTitle('Ev‮il\u0000\n Title', 'https://a.example/')).toBe('Evil Title')
    expect(Array.from(tabListTitle('x'.repeat(500), 'https://a.example/'))).toHaveLength(
      TAB_LIST_LIMITS.maxTitleLength,
    )
    expect(tabListTitle('Settings', 'dainamo://settings/')).toBe('Settings')
    expect(tabListTitle('secret.pdf', 'file:///secret.pdf')).toBe('')
  })
})

describe('building a tab list (P3-2, D-142)', () => {
  it('lists listable tabs in order, bounded, and counts the rest', () => {
    const tabs = [
      { title: 'One', url: 'https://one.example/a?token=SECRET' },
      { title: 'Blank', url: 'about:blank' },
      ...Array.from({ length: 105 }, (_, index) => ({
        title: `Tab ${String(index)}`,
        url: `https://t${String(index)}.example/`,
      })),
    ]
    const list = buildTabList(tabs)
    expect(list.tabs).toHaveLength(TAB_LIST_LIMITS.maxTabs)
    expect(list.leftOut).toBe(6)
    expect(list.tabs[0]).toEqual({ title: 'One', address: 'one.example/a' })
    expect(JSON.stringify(list)).not.toContain('SECRET')
    expect(JSON.stringify(list)).not.toContain('about:blank')
  })

  it('writes one numbered line per tab', () => {
    expect(
      tabListText([
        { title: 'One', address: 'one.example' },
        { title: '', address: 'two.example/x' },
        { title: 'Three', address: '' },
      ]),
    ).toBe('1. One — one.example\n2. (no title) — two.example/x\n3. Three')
  })
})
