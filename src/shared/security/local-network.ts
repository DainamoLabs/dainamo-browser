/**
 * Where a host is on the network, judged from its name or address literal alone (docs/security.md,
 * "Local network access"; D-060). Hostnames are never resolved here: a public name that
 * resolves to a private address (or is rebound to one) is "public" to this function; main
 * checks resolved and connected addresses separately with `addressSpaceOfIp` (D-078).
 *
 * - `loopback`: this machine (127.0.0.0/8, ::1, `localhost`, `*.localhost`).
 * - `local`: the local network: private, shared (CGNAT), link-local and unspecified addresses,
 *   unique-local and link-local IPv6, IPv4 embedded in IPv6 when the IPv4 part is local, local
 *   only names (`.local`, `.internal`, `.lan`, `.home.arpa`) and single-label names (`router`,
 *   `intranet`), which resolve through the local network's DNS.
 * - `public`: everything else.
 *
 * URLs are parsed with WHATWG `URL`, as Chromium does, so the IPv4 forms browsers accept
 * (`0x7f.1`, `2130706433`, `017700000001`, `127.1`) are normalised before classification.
 */
export type AddressSpace = 'loopback' | 'local' | 'public'

/** Names that only resolve on the local network (RFC 6762, RFC 8375, ICANN's `.internal`). */
const LOCAL_NAME_SUFFIXES = ['.local', '.internal', '.lan', '.home.arpa'] as const

/** The address space of a URL's host, or null if the URL has none (or cannot be parsed). */
export function addressSpaceOfUrl(url: string): AddressSpace | null {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  return host === '' ? null : addressSpaceOfHost(host)
}

/** Whether a URL's host is on this machine or the local network. */
export function isLocalNetworkUrl(url: string): boolean {
  const space = addressSpaceOfUrl(url)
  return space !== null && space !== 'public'
}

/**
 * The address space of a host as `URL.hostname` gives it: lowercase, IPv4 in dotted decimal,
 * IPv6 in brackets and compressed.
 */
export function addressSpaceOfHost(hostname: string): AddressSpace {
  let host = hostname.toLowerCase()
  // Every trailing dot ("localhost.." resolves like "localhost" on some resolvers).
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (host.startsWith('[') && host.endsWith(']')) return ipv6Space(host.slice(1, -1))
  const ipv4 = parseIpv4(host)
  if (ipv4 !== null) return ipv4Space(ipv4)
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'
  if (LOCAL_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return 'local'
  // Single-label names ("router", "nas") are looked up on the local network.
  if (host !== '' && !host.includes('.')) return 'local'
  return 'public'
}

/** Whether a host as `URL.hostname` gives it is an IP address literal rather than a name. */
export function isIpLiteralHost(hostname: string): boolean {
  let host = hostname
  while (host.endsWith('.')) host = host.slice(0, -1)
  return (host.startsWith('[') && host.endsWith(']')) || parseIpv4(host) !== null
}

/**
 * The address space of a bare IP address, as DNS answers and connections report it
 * (`session.resolveHost` endpoints, `webRequest`'s `ip`: IPv4 dotted decimal, IPv6 without
 * brackets, D-078). Brackets and an IPv6 zone (`fe80::1%en0`) are accepted. Anything that does
 * not parse as an address counts as local: an address the browser connected to is never
 * trusted to be public on a guess.
 */
export function addressSpaceOfIp(address: string): AddressSpace {
  let text = address.trim().toLowerCase()
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
  const ipv4 = parseIpv4(text)
  if (ipv4 !== null) return ipv4Space(ipv4)
  const zone = text.indexOf('%')
  if (zone !== -1) text = text.slice(0, zone)
  return ipv6Space(ipv6WithoutDottedTail(text) ?? '')
}

/**
 * An IPv6 literal whose last 32 bits are written as dotted IPv4 (`::ffff:127.0.0.1`, as some
 * resolvers print mapped addresses) in pure hexadecimal groups, or null if malformed. The URL
 * parser already does this for URLs; bare addresses come unnormalised.
 */
function ipv6WithoutDottedTail(text: string): string | null {
  const lastColon = text.lastIndexOf(':')
  if (lastColon === -1) return null
  const tail = text.slice(lastColon + 1)
  if (!tail.includes('.')) return text
  const ipv4 = parseIpv4(tail)
  if (ipv4 === null) return null
  const [a, b, c, d] = ipv4
  const hex = (high: number, low: number) => ((high << 8) | low).toString(16)
  return `${text.slice(0, lastColon + 1)}${hex(a, b)}:${hex(c, d)}`
}

/** Dotted-decimal IPv4 (as the URL parser normalises it) to its four octets, or null. */
function parseIpv4(host: string): readonly [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (match === null) return null
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  const [a = 0, b = 0, c = 0, d = 0] = octets
  return [a, b, c, d]
}

function ipv4Space([a, b]: readonly [number, number, number, number]): AddressSpace {
  if (a === 127) return 'loopback'
  if (
    a === 0 || // "this network"; 0.0.0.0 reaches services listening on this machine
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // shared address space (CGNAT, VPN overlays)
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224 // multicast, reserved and broadcast
  ) {
    return 'local'
  }
  return 'public'
}

/** An IPv6 literal (no brackets) to its eight 16-bit groups, or null if malformed. */
function parseIpv6(text: string): readonly number[] | null {
  const halves = text.split('::')
  if (halves.length > 2) return null
  const groupsOf = (part: string | undefined): number[] | null => {
    if (part === undefined || part === '') return []
    const groups: number[] = []
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null
      groups.push(Number.parseInt(group, 16))
    }
    return groups
  }
  const head = groupsOf(halves[0])
  const tail = groupsOf(halves[1])
  if (head === null || tail === null) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

function ipv6Space(text: string): AddressSpace {
  const groups = parseIpv6(text)
  // Not something the URL parser produces; never trust it to be public.
  if (groups === null) return 'local'
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups
  const embeddedIpv4 = (): AddressSpace =>
    ipv4Space([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff] as const)
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  if (firstFiveZero && g5 === 0) {
    if (g6 === 0 && g7 === 1) return 'loopback' // ::1
    if (g6 === 0 && g7 === 0) return 'local' // ::
    return embeddedIpv4() // IPv4-compatible ::a.b.c.d (deprecated, still routable on some hosts)
  }
  if (firstFiveZero && g5 === 0xffff) return embeddedIpv4() // IPv4-mapped ::ffff:a.b.c.d
  // IPv4-translated ::ffff:0:a.b.c.d (RFC 2765).
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return embeddedIpv4()
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return embeddedIpv4() // NAT64 64:ff9b::a.b.c.d
  }
  // Local-use NAT64 64:ff9b:1::/48 (RFC 8215): a translator on the local network.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return 'local'
  if ((g0 & 0xfe00) === 0xfc00) return 'local' // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return 'local' // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return 'local' // site-local fec0::/10 (deprecated)
  if ((g0 & 0xff00) === 0xff00) return 'local' // multicast
  return 'public'
}
