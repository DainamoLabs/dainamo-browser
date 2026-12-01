import { isLocalNetworkUrl } from '@shared/security/local-network'

/**
 * Whether a URL's host is loopback, link-local, private-network or a local-only name: the
 * same classification as the local network access gate (`addressSpaceOfUrl`, D-060).
 * Hostnames are not resolved, so a public name pointing at a private address is not caught
 * (DNS rebinding); this narrows what pages can make the main process fetch, it is not a
 * network boundary.
 */
export function isPrivateHost(url: string): boolean {
  return isLocalNetworkUrl(url)
}
