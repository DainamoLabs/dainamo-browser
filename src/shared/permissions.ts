/**
 * Site permissions the user is asked about (docs/security.md, "Permissions"; D-032). Every
 * other permission a page can request is denied without a prompt. `local-network` is not a
 * Chromium permission: the browser's own request gate asks for it when a public site reaches
 * the local network (D-060), so Electron's permission handlers never grant it.
 */
export const SITE_PERMISSIONS = [
  'geolocation',
  'notifications',
  'camera',
  'microphone',
  'local-network',
] as const

export type SitePermission = (typeof SITE_PERMISSIONS)[number]

export const PERMISSION_DECISIONS = ['allow', 'block'] as const

export type PermissionDecision = (typeof PERMISSION_DECISIONS)[number]

/** A remembered answer, as Settings → Privacy lists it. */
export interface SitePermissionEntry {
  readonly origin: string
  readonly permission: SitePermission
  readonly decision: PermissionDecision
  /** ms since epoch. */
  readonly updatedAt: number
}

/** Longest origin stored or accepted over IPC (scheme, a 253-character host and a port). */
export const MAX_PERMISSION_ORIGIN_LENGTH = 300

const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/

/**
 * Whether `origin` (as `originOf` serializes it) may be asked for a permission: https, or
 * http on a loopback host, which browsers also treat as a secure context. Internal pages,
 * plain http and every other scheme never get site permissions.
 */
export function isPermissionOrigin(origin: string): boolean {
  if (origin.length > MAX_PERMISSION_ORIGIN_LENGTH) return false
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  // Exactly an origin: no credentials, path, query or fragment.
  if (`${url.protocol}//${url.host}` !== origin || url.username !== '' || url.password !== '') {
    return false
  }
  if (url.protocol === 'https:') return url.hostname !== ''
  if (url.protocol !== 'http:') return false
  const host = url.hostname
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    IPV4_LOOPBACK.test(host) ||
    host === '[::1]'
  )
}

/**
 * The site permissions an Electron permission request stands for, or null if it is not
 * promptable. A media request names its kinds (`video`, `audio`); one without any is refused.
 */
export function sitePermissionsOf(
  permission: string,
  mediaTypes: readonly string[] = [],
): readonly SitePermission[] | null {
  switch (permission) {
    case 'geolocation':
      return ['geolocation']
    case 'notifications':
      return ['notifications']
    case 'media': {
      const wanted: SitePermission[] = []
      if (mediaTypes.includes('video')) wanted.push('camera')
      if (mediaTypes.includes('audio')) wanted.push('microphone')
      // Any other kind (or none) is not something the prompt can describe.
      const known = mediaTypes.every((type) => type === 'video' || type === 'audio')
      return wanted.length > 0 && known ? wanted : null
    }
    default:
      return null
  }
}

/** The site permission an Electron permission *check* asks about, or null. */
export function sitePermissionOfCheck(
  permission: string,
  mediaType?: string,
): SitePermission | null {
  if (permission === 'geolocation' || permission === 'notifications') return permission
  if (permission !== 'media') return null
  if (mediaType === 'video') return 'camera'
  if (mediaType === 'audio') return 'microphone'
  return null
}

/** Settings' name for each permission. */
export const PERMISSION_LABELS: Readonly<Record<SitePermission, string>> = {
  geolocation: 'Location',
  notifications: 'Notifications',
  camera: 'Camera',
  microphone: 'Microphone',
  'local-network': 'Local network',
}

const ASKS: Readonly<Record<SitePermission, string>> = {
  geolocation: 'know your location',
  notifications: 'show notifications',
  camera: 'use your camera',
  microphone: 'use your microphone',
  'local-network': 'connect to devices on your local network',
}

/** What the prompt says a site wants: "use your camera and microphone". */
export function permissionRequestText(permissions: readonly SitePermission[]): string {
  const ordered = SITE_PERMISSIONS.filter((permission) => permissions.includes(permission))
  if (ordered.includes('camera') && ordered.includes('microphone')) {
    const others = ordered.filter((p) => p !== 'camera' && p !== 'microphone').map((p) => ASKS[p])
    return joinAnd([...others, 'use your camera and microphone'])
  }
  return joinAnd(ordered.map((permission) => ASKS[permission]))
}

function joinAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`
}
