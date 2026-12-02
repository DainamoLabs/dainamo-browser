import { describe, expect, it } from 'vitest'
import { fakeFetch, respond } from './adapters/test-support'
import { guardPlainHttp, PublicPlainHttpError } from './plain-http-guard'
import type { ProviderRequestInit } from './provider-http'

const init: ProviderRequestInit = {
  method: 'GET',
  headers: {},
  signal: new AbortController().signal,
  redirect: 'error',
  credentials: 'omit',
  cache: 'no-store',
}

function setup(addresses: Readonly<Record<string, readonly string[]>>) {
  const fetch = fakeFetch(() => respond(200, '{}'))
  const lookups: string[] = []
  const guarded = guardPlainHttp(fetch, () => ({
    resolveHost: (host) => {
      lookups.push(host)
      const found = addresses[host]
      return found === undefined
        ? Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED'))
        : Promise.resolve({ endpoints: found.map((address) => ({ address })) })
    },
  }))
  return { fetch, guarded, lookups }
}

describe('plain http to a host name (L1, D-112)', () => {
  it('sends when every address of the name is local', async () => {
    const { fetch, guarded, lookups } = setup({
      'nas.local': ['192.168.1.20', 'fe80::1'],
      router: ['10.0.0.1'],
    })
    await guarded('http://nas.local:11434/api/tags', init)
    await guarded('http://router/v1/models', init)
    expect(lookups).toEqual(['nas.local', 'router'])
    expect(fetch.requests).toHaveLength(2)
  })

  it('refuses when any address of the name is public', async () => {
    const { fetch, guarded } = setup({ 'models.lan': ['192.168.1.2', '203.0.113.9'] })
    await expect(guarded('http://models.lan:8080/v1/models', init)).rejects.toBeInstanceOf(
      PublicPlainHttpError,
    )
    expect(fetch.requests).toHaveLength(0)
  })

  it('refuses a name that does not resolve, without sending', async () => {
    const { fetch, guarded } = setup({})
    await expect(guarded('http://gone.local/v1', init)).rejects.toThrow()
    expect(fetch.requests).toHaveLength(0)
  })

  it('leaves https, address literals and localhost to the entry-time check', async () => {
    const { fetch, guarded, lookups } = setup({})
    await guarded('https://models.example.com/v1/models', init)
    await guarded('http://192.168.1.20:1234/v1/models', init)
    await guarded('http://[fd00::5]:8080/v1/models', init)
    await guarded('http://localhost:11434/api/tags', init)
    expect(lookups).toEqual([])
    expect(fetch.requests).toHaveLength(4)
  })
})
