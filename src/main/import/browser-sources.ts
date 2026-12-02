import { constants } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { isAbsolute, join, posix, win32 } from 'node:path'
import type { ImportBrowser } from '@shared/import'
import {
  chromeUserDataDir,
  isChromeProfileId,
  listChromeProfiles,
  readBoundedFile,
} from '../bookmarks/chrome-bookmarks'
import type { Logger } from '../logging'
import type { ImportTask } from './protocol'

/**
 * Finding other browsers' data on this computer (D-072). Only on request (Settings → Import
 * lists them when it opens), read-only, and never from a path a page sends: pages name a
 * browser and a profile id from the list, and main looks the files up again.
 *
 * Platforms: macOS was tried with fixture profiles; the Windows and Linux paths (Firefox's
 * snap and Flatpak folders included) are documented but were never run.
 */

/** Where each browser keeps its profiles, for a given home folder and environment. */
export interface BrowserLocations {
  readonly chrome: string | null
  /** Firefox root folders (each with a `profiles.ini`), with a label when there are several. */
  readonly firefox: readonly { readonly dir: string; readonly label: string }[]
  /** `~/Library/Safari` on macOS only. */
  readonly safari: string | null
}

export function browserLocations(
  platform: NodeJS.Platform,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): BrowserLocations {
  const chrome = chromeUserDataDir(platform, home, env)
  // The target platform's path rules, not the host's (unit tests run on every OS).
  const path = platform === 'win32' ? win32 : posix
  switch (platform) {
    case 'darwin':
      return {
        chrome,
        firefox: [{ dir: path.join(home, 'Library', 'Application Support', 'Firefox'), label: '' }],
        safari: path.join(home, 'Library', 'Safari'),
      }
    case 'win32': {
      const appData = env.APPDATA
      return {
        chrome,
        firefox:
          appData === undefined || appData === ''
            ? []
            : [{ dir: path.join(appData, 'Mozilla', 'Firefox'), label: '' }],
        safari: null,
      }
    }
    case 'linux': {
      const config = env.XDG_CONFIG_HOME
      return {
        chrome,
        firefox: [
          { dir: path.join(home, '.mozilla', 'firefox'), label: '' },
          {
            dir: path.join(
              config === undefined || config === '' ? path.join(home, '.config') : config,
              'mozilla',
              'firefox',
            ),
            label: '',
          },
          {
            dir: path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox'),
            label: 'Snap',
          },
          {
            dir: path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox'),
            label: 'Flatpak',
          },
        ],
        safari: null,
      }
    }
    default:
      return { chrome, firefox: [], safari: null }
  }
}

/** A profile the page may choose. `id` is opaque to the page (never a path). */
export interface ImportProfileInfo {
  readonly id: string
  readonly name: string
  readonly bookmarks: boolean
  readonly history: boolean
}

export interface ImportBrowserInfo {
  readonly browser: ImportBrowser
  /** `needs-access`: macOS keeps Dainamo out of the browser's folder (Full Disk Access). */
  readonly status: 'ready' | 'needs-access'
  readonly profiles: readonly ImportProfileInfo[]
}

/** What to read for one profile. */
export interface ResolvedProfile {
  readonly bookmarks: Extract<ImportTask, { kind: 'bookmarks' }> | null
  readonly history: Extract<ImportTask, { kind: 'history' }> | null
}

const MAX_PROFILES = 50
const MAX_PROFILES_INI_BYTES = 1024 * 1024

/** Firefox profile ids: `<root index>:<profiles.ini section>`, e.g. `0:Profile1`. */
const FIREFOX_PROFILE_ID = /^([0-9]{1,2}):(Profile[0-9]{1,4})$/

interface FirefoxProfile {
  readonly section: string
  readonly name: string
  readonly path: string
  readonly isDefault: boolean
}

/**
 * The profiles of a Firefox `profiles.ini`: `[ProfileN]` sections with `Name`, `Path`,
 * `IsRelative` and `Default`. `[Install…]` sections name the profile each installation
 * uses (`Default=<path>`); that one is listed first.
 */
export function parseProfilesIni(text: string, root: string): FirefoxProfile[] {
  const sections = new Map<string, Map<string, string>>()
  let current: Map<string, string> | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith(';') || line.startsWith('#')) continue
    const header = /^\[([^\]]{1,100})\]$/.exec(line)
    if (header !== null) {
      current = new Map()
      sections.set(header[1] ?? '', current)
      continue
    }
    const equals = line.indexOf('=')
    if (current === null || equals <= 0) continue
    current.set(line.slice(0, equals).trim(), line.slice(equals + 1).trim())
  }
  const installDefaults = new Set<string>()
  for (const [name, values] of sections) {
    const path = values.get('Default')
    if (name.startsWith('Install') && path !== undefined) installDefaults.add(path)
  }
  const profiles: FirefoxProfile[] = []
  for (const [section, values] of sections) {
    if (!/^Profile[0-9]{1,4}$/.test(section)) continue
    const path = values.get('Path')
    if (path === undefined || path === '' || path.includes('\0')) continue
    const relative = values.get('IsRelative') !== '0'
    if (!relative && !isAbsolute(path)) continue
    profiles.push({
      section,
      name: (values.get('Name') ?? section).slice(0, 100),
      path: relative ? join(root, ...path.split('/')) : path,
      isDefault: installDefaults.has(path) || values.get('Default') === '1',
    })
  }
  return profiles.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
}

const isMissing = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Whether `path` is a regular file Dainamo may open. `denied` is macOS privacy protection
 * (EPERM: Full Disk Access); a file that is merely not readable (EACCES) counts as there,
 * and its import explains the problem.
 */
async function probe(path: string): Promise<'file' | 'missing' | 'denied'> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return 'missing'
    // stat can succeed where macOS refuses to open the file (Full Disk Access): try that too.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    await handle.close()
    return 'file'
  } catch (error) {
    if (isMissing(error)) return 'missing'
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'EPERM') return 'denied'
    if (code === 'EACCES') return 'file'
    throw error
  }
}

async function firefoxProfiles(
  locations: BrowserLocations,
  log: Pick<Logger, 'warn'>,
): Promise<(FirefoxProfile & { readonly id: string; readonly label: string })[]> {
  const found: (FirefoxProfile & { id: string; label: string })[] = []
  for (const [index, { dir, label }] of locations.firefox.entries()) {
    let ini: Buffer | null
    try {
      ini = await readBoundedFile(join(dir, 'profiles.ini'), MAX_PROFILES_INI_BYTES)
    } catch (error) {
      log.warn("could not read Firefox's profile list", { error })
      continue
    }
    if (ini === null) continue
    for (const profile of parseProfilesIni(ini.toString('utf8'), dir)) {
      if (found.length >= MAX_PROFILES) break
      const places = await probe(join(profile.path, 'places.sqlite')).catch((error: unknown) => {
        log.warn('could not look at a Firefox profile', { error })
        return 'missing' as const
      })
      if (places === 'missing') continue
      found.push({ ...profile, id: `${String(index)}:${profile.section}`, label })
    }
  }
  return found
}

/** The browsers with data Dainamo can import, with their profiles. */
export async function detectBrowsers(
  locations: BrowserLocations,
  log: Pick<Logger, 'warn'>,
): Promise<ImportBrowserInfo[]> {
  const browsers: ImportBrowserInfo[] = []
  if (locations.chrome !== null) {
    const profiles = await listChromeProfiles(locations.chrome, log).catch((error: unknown) => {
      log.warn("could not list Chrome's profiles", { error })
      return []
    })
    if (profiles.length > 0) browsers.push({ browser: 'chrome', status: 'ready', profiles })
  }
  const firefox = await firefoxProfiles(locations, log)
  if (firefox.length > 0) {
    browsers.push({
      browser: 'firefox',
      status: 'ready',
      profiles: firefox.map(({ id, name, label }) => ({
        id,
        name: label === '' ? name : `${name} (${label})`,
        bookmarks: true,
        history: true,
      })),
    })
  }
  if (locations.safari !== null) {
    const safari = await safariInfo(locations.safari).catch((error: unknown) => {
      log.warn("could not look for Safari's data", { error })
      return null
    })
    if (safari !== null) browsers.push(safari)
  }
  return browsers
}

/** Safari's one "profile" (Safari's own profiles share these files). */
export const SAFARI_PROFILE_ID = 'default'

async function safariInfo(dir: string): Promise<ImportBrowserInfo | null> {
  const bookmarks = await probe(join(dir, 'Bookmarks.plist'))
  const history = await probe(join(dir, 'History.db'))
  if (bookmarks === 'missing' && history === 'missing') return null
  return {
    browser: 'safari',
    // Importing anyway explains how to allow access.
    status: bookmarks === 'denied' || history === 'denied' ? 'needs-access' : 'ready',
    profiles: [
      {
        id: SAFARI_PROFILE_ID,
        name: 'Safari',
        bookmarks: bookmarks !== 'missing',
        history: history !== 'missing',
      },
    ],
  }
}

/**
 * The files to read for `browser`'s profile `id`, looked up again from the browser's own
 * list (an id the page made up, or a profile that has gone, resolves to null).
 */
export async function resolveProfile(
  locations: BrowserLocations,
  browser: ImportBrowser,
  id: string,
  log: Pick<Logger, 'warn'>,
): Promise<ResolvedProfile | null> {
  switch (browser) {
    case 'chrome': {
      const dir = locations.chrome
      if (dir === null || !isChromeProfileId(id)) return null
      const profile = (await listChromeProfiles(dir, log)).find((known) => known.id === id)
      if (profile === undefined) return null
      return {
        bookmarks: profile.bookmarks
          ? { kind: 'bookmarks', format: 'chrome-json', path: join(dir, id, 'Bookmarks') }
          : null,
        history: profile.history
          ? { kind: 'history', format: 'chrome-history', path: join(dir, id, 'History') }
          : null,
      }
    }
    case 'firefox': {
      if (!FIREFOX_PROFILE_ID.test(id)) return null
      const profile = (await firefoxProfiles(locations, log)).find((known) => known.id === id)
      if (profile === undefined) return null
      const places = join(profile.path, 'places.sqlite')
      return {
        bookmarks: { kind: 'bookmarks', format: 'firefox-places', path: places },
        history: { kind: 'history', format: 'firefox-places', path: places },
      }
    }
    case 'safari': {
      const dir = locations.safari
      if (dir === null || id !== SAFARI_PROFILE_ID) return null
      // Both are offered even when macOS refused a look: the import then explains how to
      // allow access.
      return {
        bookmarks: {
          kind: 'bookmarks',
          format: 'safari-plist',
          path: join(dir, 'Bookmarks.plist'),
        },
        history: { kind: 'history', format: 'safari-history', path: join(dir, 'History.db') },
      }
    }
  }
}
