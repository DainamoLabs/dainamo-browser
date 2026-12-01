import { describe, expect, it } from 'vitest'
import { testLogger } from '../storage/testing'
import { PRIVATE_URL, privateLogger, urlForLogFrom } from './private-logger'

describe('privateLogger', () => {
  it('hides page addresses at every level and keeps the rest', () => {
    const base = testLogger()
    const log = privateLogger(base)
    log.info('main frame failed to load', {
      tabId: 3,
      errorCode: -105,
      url: 'https://secret.test/path',
    })
    log.warn('blocked', { requestingUrl: 'https://a.test/', frame: 'https://b.test/' })
    log.debug('x', { initiatorUrl: 'https://c.test/', origin: 'https://d.test' })
    log.error('failed', { pageUrl: undefined, tabId: 1 })
    expect(base.info).toHaveBeenCalledWith('main frame failed to load', {
      tabId: 3,
      errorCode: -105,
      url: PRIVATE_URL,
    })
    expect(base.warn).toHaveBeenCalledWith('blocked', {
      requestingUrl: PRIVATE_URL,
      frame: PRIVATE_URL,
    })
    expect(base.debug).toHaveBeenCalledWith('x', {
      initiatorUrl: PRIVATE_URL,
      origin: PRIVATE_URL,
    })
    expect(base.error).toHaveBeenCalledWith('failed', { pageUrl: undefined, tabId: 1 })
  })

  it('keeps errors diagnosable and plain values as they are', () => {
    const base = testLogger()
    privateLogger(base).error('failed', new Error('boom'))
    privateLogger(base).info('plain')
    expect(base.error).toHaveBeenCalledWith('failed', { name: 'Error', message: 'boom' })
    expect(base.info).toHaveBeenCalledWith('plain', undefined)
  })

  it('hides addresses inside errors, nested values and messages', () => {
    const base = testLogger()
    const loadError = Object.assign(
      new Error(
        "ERR_NAME_NOT_RESOLVED (-105) loading 'https://secret-clinic.example/search?q=diagnosis'",
      ),
      { errno: -105, code: 'ERR_NAME_NOT_RESOLVED', url: 'https://secret-clinic.example/x' },
    )
    const fsError = Object.assign(
      new Error("ENOENT: no such file or directory, open '/Users/me/Downloads/secret.pdf'"),
      { code: 'ENOENT', path: '/Users/me/Downloads/secret.pdf' },
    )
    const log = privateLogger(base)
    log.warn('tab load failed', {
      tabId: 2,
      url: 'https://secret-clinic.example/',
      error: loadError,
    })
    log.error('rename failed', { error: fsError, details: { pageUrl: 'https://a.test/', n: 1 } })
    log.info('opened https://secret-clinic.example/?q=1 in a tab', { list: ['data:text/html,x'] })
    expect(base.warn).toHaveBeenCalledWith('tab load failed', {
      tabId: 2,
      url: PRIVATE_URL,
      error: {
        name: 'Error',
        message: `ERR_NAME_NOT_RESOLVED (-105) loading '${PRIVATE_URL}'`,
        code: 'ERR_NAME_NOT_RESOLVED',
        errno: -105,
      },
    })
    expect(base.error).toHaveBeenCalledWith('rename failed', {
      error: {
        name: 'Error',
        message: `ENOENT: no such file or directory, open '${PRIVATE_URL}'`,
        code: 'ENOENT',
      },
      details: { pageUrl: PRIVATE_URL, n: 1 },
    })
    expect(base.info).toHaveBeenCalledWith(`opened ${PRIVATE_URL} in a tab`, {
      list: [PRIVATE_URL],
    })
    expect(
      JSON.stringify([base.warn.mock.calls, base.error.mock.calls, base.info.mock.calls]),
    ).not.toMatch(/secret|diagnosis|a\.test/)
  })
})

describe('urlForLogFrom', () => {
  const owner = (persistent: boolean) => ({ session: { isPersistent: () => persistent } })

  it('hides the URL of a private (in-memory) session, and trims the others', () => {
    const url = 'https://example.com/path?token=secret#frag'
    expect(urlForLogFrom(owner(false), url)).toBe(PRIVATE_URL)
    expect(urlForLogFrom(owner(true), url)).toBe('https://example.com/path')
    expect(urlForLogFrom(null, url)).toBe('https://example.com/path')
  })
})
