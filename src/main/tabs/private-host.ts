import { isIP } from 'node:net'

/**
 * Whether a URL's host is loopback, link-local, private-network or a local-only name.
 * Hostnames are not resolved, so a public name pointing at a private address is not caught
 * (DNS rebinding); this narrows what pages can make the main process fetch, it is not a
 * network boundary.
 */
export function isPrivateHost(url: string): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)

  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return true

  switch (isIP(host)) {
    case 4:
      return isPrivateIpv4(host)
    case 6:
      return isPrivateIpv6(host)
    default:
      // Single-label names (e.g. "router", "intranet") resolve on the local network.
      return !host.includes('.')
  }
}

function isPrivateIpv4(host: string): boolean {
  const [a = 0, b = 0] = host.split('.').map(Number)
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

function isPrivateIpv6(host: string): boolean {
  if (host === '::' || host === '::1') return true
  // IPv4-mapped addresses; the URL parser normalises them to hex (::ffff:7f00:1).
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mapped?.[1] !== undefined && mapped[2] !== undefined) {
    const high = Number.parseInt(mapped[1], 16)
    const low = Number.parseInt(mapped[2], 16)
    return isPrivateIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`)
  }
  const first = Number.parseInt(host.split(':')[0] ?? '', 16)
  if (Number.isNaN(first)) return false
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}
