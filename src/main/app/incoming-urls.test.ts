import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  acceptIncomingUrls,
  checkIncomingUrl,
  createIncomingUrlQueue,
  MAX_INCOMING_URL_LENGTH,
  MAX_INCOMING_URLS,
  urlsFromArgv,
} from './incoming-urls'

describe('checkIncomingUrl', () => {
  it('accepts http and https pages, normalised', () => {
    expect(checkIncomingUrl('https://example.com')).toEqual({ url: 'https://example.com/' })
    expect(checkIncomingUrl(' HTTP://Example.com/a?b#c ')).toEqual({
      url: 'http://example.com/a?b#c',
    })
  })

  it('refuses other schemes, credentials and overlong URLs', () => {
    expect(checkIncomingUrl('javascript:alert(1)')).toEqual({ refused: 'scheme' })
    expect(checkIncomingUrl('file:///etc/passwd')).toEqual({ refused: 'scheme' })
    expect(checkIncomingUrl('dainamo://settings/')).toEqual({ refused: 'scheme' })
    expect(checkIncomingUrl('data:text/html,hi')).toEqual({ refused: 'scheme' })
    expect(checkIncomingUrl('about:blank')).toEqual({ refused: 'scheme' })
    expect(checkIncomingUrl('https://user:pass@example.com/')).toEqual({
      refused: 'credentials',
    })
    expect(checkIncomingUrl('not a url')).toEqual({ refused: 'unparseable' })
    expect(checkIncomingUrl(`https://a.test/${'x'.repeat(MAX_INCOMING_URL_LENGTH)}`)).toEqual({
      refused: 'too-long',
    })
  })
})

describe('acceptIncomingUrls', () => {
  it('keeps acceptable URLs in order, bounded, and logs refusals without the URL', () => {
    const log = testLogger()
    const many = Array.from({ length: MAX_INCOMING_URLS + 5 }, (_, i) => `https://a.test/${i}`)
    const accepted = acceptIncomingUrls(['javascript:alert(document.cookie)', ...many], log)
    expect(accepted).toHaveLength(MAX_INCOMING_URLS)
    expect(accepted[0]).toBe('https://a.test/0')
    expect(log.debug).toHaveBeenCalledWith('refused a URL from another app', {
      reason: 'scheme',
    })
    expect(JSON.stringify(log.debug.mock.calls)).not.toContain('cookie')
  })
})

describe('urlsFromArgv', () => {
  it('finds page URLs and ignores the executable, the app path and Chromium switches', () => {
    expect(
      urlsFromArgv([
        '/Applications/Dainamo Browser.app/Contents/MacOS/Dainamo Browser',
        '/Users/me/dainamo-browser',
        '.',
        '--user-data-dir=/tmp/profile',
        '--enable-logging',
        '--url=https://switch.test/',
        'https://example.com/page',
        'mailto:someone@example.com',
        'http://other.test',
      ]),
    ).toEqual(['https://example.com/page', 'http://other.test'])
    expect(urlsFromArgv([])).toEqual([])
  })
})

describe('createIncomingUrlQueue', () => {
  it('holds URLs until the browser starts, then passes them straight through', () => {
    const queue = createIncomingUrlQueue(testLogger())
    expect(queue.push(['https://a.test/', 'file:///x'])).toBe(1)
    queue.push(['https://b.test/'])
    const open = vi.fn()
    queue.start(open)
    expect(open).toHaveBeenCalledWith(['https://a.test/', 'https://b.test/'])
    queue.push(['https://c.test/'])
    expect(open).toHaveBeenLastCalledWith(['https://c.test/'])
    expect(queue.push(['javascript:1'])).toBe(0)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('bounds what it holds before the start', () => {
    const queue = createIncomingUrlQueue(testLogger())
    for (let i = 0; i < 3; i += 1) {
      queue.push(Array.from({ length: MAX_INCOMING_URLS }, (_, j) => `https://a.test/${i}/${j}`))
    }
    const open = vi.fn()
    queue.start(open)
    expect((open.mock.calls[0]?.[0] as string[]).length).toBe(MAX_INCOMING_URLS)
  })
})
