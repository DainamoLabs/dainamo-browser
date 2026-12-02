import { constants } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import type { Logger } from '../logging'

// The JSON parser runs in the import sandbox and lives on its own, free of Node (D-087).
export { ChromeBookmarksFormatError, parseChromeBookmarks } from './chrome-bookmarks-json'

/**
 * Importing bookmarks straight from Google Chrome on this machine (D-057): only on an
 * explicit user action, read-only, size-bounded, and through the same URL rules as a file
 * import. Chrome keeps each profile's bookmarks as JSON in `<user data>/<profile>/Bookmarks`.
 */

/** Chrome's user data folder on each platform (only macOS was tried; see D-057). */
export function chromeUserDataDir(
  platform: NodeJS.Platform,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  // The target platform's path rules, not the host's (unit tests run on every OS).
  const path = platform === 'win32' ? win32 : posix
  switch (platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
    case 'win32': {
      const local = env.LOCALAPPDATA
      return local === undefined || local === ''
        ? null
        : path.join(local, 'Google', 'Chrome', 'User Data')
    }
    case 'linux': {
      const config = env.XDG_CONFIG_HOME
      return path.join(
        config === undefined || config === '' ? path.join(home, '.config') : config,
        'google-chrome',
      )
    }
    default:
      return null
  }
}

/**
 * A Chrome profile with a bookmarks or a history file. `id` is its folder name ("Default",
 * "Profile 1").
 */
export interface ChromeProfile {
  readonly id: string
  readonly name: string
  readonly bookmarks: boolean
  readonly history: boolean
}

/** Profile folder names Chrome creates; nothing else (no path separators, no `..`). */
const PROFILE_DIR = /^(Default|Profile [0-9]{1,4}|Guest Profile)$/

/** Most profiles listed. */
const MAX_PROFILES = 50

/** `Local State` (profile names) is read only when smaller than this. */
const MAX_LOCAL_STATE_BYTES = 5 * 1024 * 1024

export function isChromeProfileId(id: string): boolean {
  return PROFILE_DIR.test(id)
}

/**
 * Reads a file of at most `maxBytes`; null if it is missing, not a regular file (a folder, a
 * FIFO, a device), too large, or grew while being read.
 */
export async function readBoundedFile(path: string, maxBytes: number): Promise<Buffer | null> {
  let handle
  try {
    // Checked before opening: opening a FIFO for reading waits for a writer forever.
    const before = await stat(path)
    if (!before.isFile() || before.size > maxBytes) return null
    // O_NONBLOCK: should the path become a FIFO in between, opening it does not block either.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxBytes) return null
    // One byte more than the size, to notice growth. A read may return fewer bytes than
    // asked, so read until end of file or until the buffer is full.
    const buffer = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) return buffer.subarray(0, length)
      length += bytesRead
    }
    return null
  } finally {
    await handle.close()
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * The display names Chrome's `Local State` gives its profiles. An unreadable file only costs
 * the names (profiles are then listed by folder name), so it is reported and not thrown.
 */
function profileNames(
  localState: Buffer | null,
  warn: (error: unknown) => void,
): Map<string, string> {
  const names = new Map<string, string>()
  if (localState === null) return names
  let parsed: unknown
  try {
    parsed = JSON.parse(localState.toString('utf8'))
  } catch (error) {
    warn(error)
    return names
  }
  const cache = (parsed as { profile?: { info_cache?: unknown } } | null)?.profile?.info_cache
  if (typeof cache !== 'object' || cache === null) return names
  for (const [id, info] of Object.entries(cache)) {
    const name = (info as { name?: unknown } | null)?.name
    if (isChromeProfileId(id) && typeof name === 'string') names.set(id, name.slice(0, 100))
  }
  return names
}

/**
 * Chrome profiles in `userDataDir` that have a bookmarks or history file. Empty if Chrome is
 * absent.
 */
export async function listChromeProfiles(
  userDataDir: string,
  log: Pick<Logger, 'warn'>,
): Promise<ChromeProfile[]> {
  let entries: string[]
  try {
    entries = await readdir(userDataDir)
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
  const names = profileNames(
    await readBoundedFile(join(userDataDir, 'Local State'), MAX_LOCAL_STATE_BYTES),
    (error) => {
      log.warn("could not read Chrome's profile names", { error })
    },
  )
  const profiles: ChromeProfile[] = []
  const isFile = async (path: string) =>
    (
      await stat(path).catch((error: unknown) => {
        if (isMissing(error)) return null
        throw error
      })
    )?.isFile() === true
  for (const id of entries.filter(isChromeProfileId).sort(byProfileOrder)) {
    if (profiles.length >= MAX_PROFILES) break
    const bookmarks = await isFile(join(userDataDir, id, 'Bookmarks'))
    const history = await isFile(join(userDataDir, id, 'History'))
    if (bookmarks || history) profiles.push({ id, name: names.get(id) ?? id, bookmarks, history })
  }
  return profiles
}

/** "Default" first, then "Profile 1", "Profile 2", … in number order. */
function byProfileOrder(a: string, b: string): number {
  const rank = (id: string) =>
    id === 'Default' ? -1 : Number.parseInt(id.replace(/\D/g, '') || '0', 10)
  return rank(a) - rank(b)
}
