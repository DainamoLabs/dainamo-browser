import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'

/** The name used when nothing usable is left of the suggested one. */
export const FALLBACK_FILENAME = 'download'
/** Most file systems allow 255 bytes per name; leave room for " (999)" and PARTIAL_SUFFIX. */
export const MAX_FILENAME_BYTES = 200
/**
 * A download in progress is written to `<final name>` + this suffix and renamed when it
 * completes, so a cut-off download never looks like a complete file. Distinct from other
 * browsers' suffixes (`.crdownload`, `.part`) so cleaning up ours never touches theirs.
 */
export const PARTIAL_SUFFIX = '.dainamo-partial'

/**
 * Windows device names, reserved with any extension (`CON.txt` is still CON) and with
 * spaces or dots before it (Windows ignores them: `con .txt` and `CON. ` are CON too).
 */
const WINDOWS_RESERVED =
  /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)[\s.]*(\..*)?$/i

/**
 * C0/C1 controls, DEL, line/paragraph separators, and the invisible bidi, joiner and
 * formatting characters used to disguise extensions (Arabic letter mark, Mongolian vowel
 * separator, zero-width and word-joiner characters, embeddings, overrides and isolates).
 */
const CONTROL_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  /[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

/** Characters Windows forbids in names; replaced everywhere so a profile moves between OSes. */
const FORBIDDEN_CHARACTERS = /[<>:"|?*]/g

/**
 * A safe file name from a server-suggested one (Content-Disposition, URL). The suggestion is
 * untrusted: only its last path component is used, control and bidi characters are removed,
 * characters Windows forbids are replaced, leading dots (hidden files, `..`) and trailing dots
 * and spaces are removed, Windows device names are prefixed, and the name is cut to
 * MAX_FILENAME_BYTES keeping its extension. Never empty.
 */
export function sanitizeFilename(suggested: string): string {
  const lastComponent = suggested.split(/[/\\]/).at(-1) ?? ''
  let name = lastComponent
    .normalize('NFC')
    .replace(CONTROL_CHARACTERS, '')
    .replace(FORBIDDEN_CHARACTERS, '_')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
  if (name === '') return FALLBACK_FILENAME
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`
  return truncateName(name, MAX_FILENAME_BYTES)
}

/** Cuts `name` to `maxBytes` of UTF-8, keeping a short extension and whole characters. */
function truncateName(name: string, maxBytes: number): string {
  if (byteLength(name) <= maxBytes) return name
  const extension = extname(name)
  const keep = extension.length > 0 && byteLength(extension) <= 16 ? extension : ''
  const stem = name.slice(0, name.length - keep.length)
  let cut = ''
  for (const character of stem) {
    if (byteLength(cut + character) + byteLength(keep) > maxBytes) break
    cut += character
  }
  const trimmed = cut.replace(/[.\s]+$/, '')
  return trimmed === '' ? FALLBACK_FILENAME : `${trimmed}${keep}`
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** `report.pdf` → `report (n).pdf`; `archive.tar.gz` → `archive (n).tar.gz`. */
export function numberedName(name: string, n: number): string {
  const match = /^(.+?)((?:\.tar)?\.[^.\s]{1,16})?$/i.exec(name)
  const stem = match?.[1] ?? name
  const extension = match?.[2] ?? ''
  return `${stem} (${n})${extension}`
}

/** The most numbered names tried before falling back to a timestamp. */
const MAX_ATTEMPTS = 1000

/**
 * A path in `directory` for `name` that neither exists nor is `reserved` (another download
 * in progress will write it): `name`, then `name (1)`, `name (2)`, … Downloads never
 * overwrite a file.
 *
 * Synchronous on purpose: Electron needs the save path before `will-download` returns.
 * It checks a few paths of one directory, once per download.
 */
export function uniquePath(
  directory: string,
  name: string,
  reserved: ReadonlySet<string> = new Set(),
  exists: (path: string) => boolean = existsSync,
): string {
  const free = (path: string) =>
    !reserved.has(path) && !exists(path) && !exists(`${path}${PARTIAL_SUFFIX}`)
  const first = join(directory, name)
  if (free(first)) return first
  for (let n = 1; n < MAX_ATTEMPTS; n += 1) {
    const candidate = join(directory, numberedName(name, n))
    if (free(candidate)) return candidate
  }
  return join(directory, numberedName(name, Date.now()))
}
