import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { downloadUrlOf } from './download-url'

/**
 * The macOS quarantine attribute's flags as Chromium-based browsers write them for a web
 * download (Safari writes 0083); macOS adds bits once Gatekeeper has assessed the file.
 * Gatekeeper checks a file carrying the attribute when it is first opened; the flags hold
 * no "user approved" bit.
 */
const QUARANTINE_FLAGS = '0081'

/** The quarantine attribute value: `flags;hex seconds since 1970;agent;UUID`. */
export function quarantineValue(agent: string, now: number, uuid: string): string {
  const seconds = Math.floor(now / 1000).toString(16)
  // The agent name is ours; ';' would split the value.
  return `${QUARANTINE_FLAGS};${seconds};${agent.replaceAll(';', ' ')};${uuid.toUpperCase()}`
}

/**
 * The Windows Mark-of-the-Web (`<file>:Zone.Identifier`): Internet zone (3) and the source
 * URL without credentials. URLs that are not http(s), or too long, are recorded as
 * `about:internet`, which SmartScreen treats the same way. Without a URL (a private
 * window's download, D-051) only the zone is written: SmartScreen still checks the file.
 */
export function zoneIdentifier(url: string | null): string {
  if (url === null) return '[ZoneTransfer]\r\nZoneId=3\r\n'
  const stored = downloadUrlOf(url)
  const host = /^https?:\/\//i.test(stored) && !/[\r\n]/.test(stored) ? stored : 'about:internet'
  return `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${host}\r\n`
}

export interface MarkDownloadedOptions {
  readonly platform: NodeJS.Platform
  /** The app name recorded as the quarantine agent. */
  readonly agent: string
  /**
   * Whether the mark names the source URL (Windows `HostUrl`); false for private windows,
   * whose downloads must not say where they came from (D-051). Default true.
   */
  readonly recordSource?: boolean
  readonly now?: () => number
  /** Runs a program without a shell (tests pass a fake). */
  readonly run?: (file: string, args: readonly string[]) => Promise<unknown>
  readonly write?: (path: string, data: string) => Promise<void>
}

/**
 * Marks a downloaded file as coming from the internet, as other browsers do, so the OS
 * checks it before it runs: the `com.apple.quarantine` extended attribute on macOS (checked
 * by Gatekeeper) and the Mark-of-the-Web stream on Windows (checked by SmartScreen and
 * Office). Electron does neither for `will-download` saves. Linux has no such convention.
 * Rejects if the mark could not be written.
 */
export function createDownloadMarker(options: MarkDownloadedOptions) {
  const now = options.now ?? Date.now
  const run =
    options.run ?? ((file: string, args: readonly string[]) => promisify(execFile)(file, [...args]))
  const write = options.write ?? ((path: string, data: string) => writeFile(path, data))

  return async (path: string, url: string): Promise<void> => {
    switch (options.platform) {
      case 'darwin':
        // `xattr` is part of macOS; execFile passes the path as one argument, no shell.
        await run('/usr/bin/xattr', [
          '-w',
          'com.apple.quarantine',
          quarantineValue(options.agent, now(), randomUUID()),
          path,
        ])
        return
      case 'win32':
        await write(
          `${path}:Zone.Identifier`,
          zoneIdentifier(options.recordSource === false ? null : url),
        )
        return
      default:
        return
    }
  }
}

export type DownloadMarker = ReturnType<typeof createDownloadMarker>
