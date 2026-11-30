import { describe, expect, it } from 'vitest'
import {
  MAX_SHORTCUT_TITLE_LENGTH,
  shortcutLabelOf,
  shortcutTitleOf,
  shortcutUrlOf,
} from './shortcuts'

describe('shortcutUrlOf', () => {
  it.each([
    ['github.com', 'https://github.com/'],
    ['  x.com  ', 'https://x.com/'],
    ['https://www.youtube.com/feed', 'https://www.youtube.com/feed'],
    ['HTTP://Example.COM/A', 'http://example.com/A'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['192.168.1.1', 'http://192.168.1.1/'],
    ['https://user:secret@a.example/x#top', 'https://a.example/x#top'],
  ])('accepts %s as %s', (input, url) => {
    expect(shortcutUrlOf(input)).toBe(url)
  })

  it.each([
    '',
    '   ',
    'hello world',
    'github',
    'user@example.com',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,hi',
    'dainamo://settings/',
    'about:blank',
    'mailto:a@b.example',
    'ftp://a.example/',
    `https://a.example/${'x'.repeat(8200)}`,
  ])('refuses %j', (input) => {
    expect(shortcutUrlOf(input)).toBeNull()
  })
})

describe('shortcutTitleOf', () => {
  it('trims and bounds titles without splitting characters', () => {
    expect(shortcutTitleOf('  News  ')).toBe('News')
    expect(shortcutTitleOf('x'.repeat(100))).toHaveLength(MAX_SHORTCUT_TITLE_LENGTH)
    // Each emoji is two UTF-16 units: 32 fit, and none is cut in half.
    expect(shortcutTitleOf('😀'.repeat(100))).toBe('😀'.repeat(32))
    expect(shortcutTitleOf(`x${'😀'.repeat(100)}`)).toBe(`x${'😀'.repeat(31)}`)
  })
})

describe('shortcutLabelOf', () => {
  it('uses the title, or the host without www.', () => {
    expect(shortcutLabelOf({ url: 'https://www.youtube.com/', title: 'YouTube' })).toBe('YouTube')
    expect(shortcutLabelOf({ url: 'https://www.youtube.com/', title: '' })).toBe('youtube.com')
    expect(shortcutLabelOf({ url: 'http://127.0.0.1:8080/x', title: '' })).toBe('127.0.0.1')
  })
})
