import {
  addressSpaceOfHost,
  addressSpaceOfIp,
  isIpLiteralHost,
} from '@shared/security/local-network'
import type { ProviderFetch } from './provider-http'

/** The part of Electron's `Session` the guard uses (the providers' own session). */
export interface HostResolver {
  resolveHost(
    host: string,
  ): Promise<{ readonly endpoints: readonly { readonly address: string }[] }>
}

/** Plain http to a name that resolves to a public address: refused (D-112). */
export class PublicPlainHttpError extends Error {
  constructor() {
    super('plain http to a host name with a public address')
    this.name = 'PublicPlainHttpError'
  }
}

/**
 * Plain http is allowed only on this device or the local network (D-112), but a local-looking
 * name (`nas.local`, a single label, `.lan`, …) is judged by its name when it is entered.
 * Before every plain-http request to such a name, it is resolved with the providers'
 * session's resolver (Chromium's host cache, as the request itself will use, D-078's
 * approach): if any of its addresses is public, the request is refused, so conversations and
 * keys never travel unencrypted over the internet because of how a name resolves. Address
 * literals were checked when entered; `localhost` names are loopback by definition; https
 * needs no check.
 */
export function guardPlainHttp(fetch: ProviderFetch, resolver: () => HostResolver): ProviderFetch {
  return async (url, init) => {
    const { protocol, hostname } = new URL(url)
    if (
      protocol === 'http:' &&
      !isIpLiteralHost(hostname) &&
      addressSpaceOfHost(hostname) !== 'loopback'
    ) {
      const { endpoints } = await resolver().resolveHost(hostname.replace(/\.+$/, ''))
      if (endpoints.length === 0) throw new Error('the host name did not resolve')
      if (endpoints.some((endpoint) => addressSpaceOfIp(endpoint.address) === 'public')) {
        throw new PublicPlainHttpError()
      }
    }
    return fetch(url, init)
  }
}
