import {
  loginHostOf,
  loginOriginOf,
  MAX_LOGIN_PASSWORD_LENGTH,
  MAX_LOGIN_USERNAME_LENGTH,
} from '@shared/passwords'
import type { ImportedLogin, LoginSecret } from './login-store'

/**
 * Password CSV files (D-108): import of Chrome's, Firefox's and Safari's exports (and other
 * files with the same columns), export in Chrome's format. Files are untrusted input: the
 * parser is strict RFC 4180 with bounds, linear in the input, and every row is checked
 * (an http(s) origin, a non-empty password, bounded lengths) before anything is saved.
 */

/** Largest CSV file read. */
export const MAX_CSV_BYTES = 4 * 1024 * 1024
/** Most rows imported from one file. */
export const MAX_CSV_ROWS = 10_000
/** Most columns per row. */
const MAX_COLUMNS = 64
/** Longest field (a URL may be long; user names and passwords are bounded below). */
const MAX_FIELD_LENGTH = 16 * 1024

export type CsvFailure = 'not-csv' | 'no-columns' | 'too-many-rows'

export type CsvParse =
  | { readonly ok: true; readonly logins: ImportedLogin[]; readonly invalid: number }
  | { readonly ok: false; readonly reason: CsvFailure }

/** Header names of each column, lower case, as the browsers and managers export them. */
const URL_COLUMNS = ['url', 'origin', 'website', 'login_uri', 'hostname']
const USERNAME_COLUMNS = ['username', 'login', 'login_username', 'user name', 'user']
const PASSWORD_COLUMNS = ['password', 'login_password']

/**
 * Splits CSV text into rows of fields (RFC 4180: commas, double-quoted fields with `""`
 * escapes, CRLF or LF line ends). Null if it is malformed or exceeds the bounds.
 */
export function parseCsvRows(text: string, maxRows: number): string[][] | 'too-many-rows' | null {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let afterQuote = false
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const endField = (): boolean => {
    if (field.length > MAX_FIELD_LENGTH || row.length >= MAX_COLUMNS) return false
    row.push(field)
    field = ''
    afterQuote = false
    return true
  }
  const endRow = (): boolean | 'too-many-rows' => {
    if (!endField()) return false
    // Blank lines are skipped.
    if (!(row.length === 1 && row[0] === '')) {
      if (rows.length >= maxRows) return 'too-many-rows'
      rows.push(row)
    }
    row = []
    return true
  }
  for (; i < text.length; i++) {
    const char = text.charAt(i)
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
          afterQuote = true
        }
      } else {
        field += char
        if (field.length > MAX_FIELD_LENGTH) return null
      }
      continue
    }
    if (char === ',') {
      if (!endField()) return null
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++
      const ended = endRow()
      if (ended !== true) return ended === false ? null : ended
    } else if (char === '"') {
      // A quote only opens a field.
      if (field !== '' || afterQuote) return null
      quoted = true
    } else {
      if (afterQuote) return null
      field += char
      if (field.length > MAX_FIELD_LENGTH) return null
    }
  }
  if (quoted) return null
  if (field !== '' || row.length > 0 || afterQuote) {
    const ended = endRow()
    if (ended !== true) return ended === false ? null : ended
  }
  return rows
}

const columnOf = (header: readonly string[], names: readonly string[]) =>
  header.findIndex((name) => names.includes(name.trim().toLowerCase()))

/** Reads logins from a CSV export; rows that are not usable logins count as invalid. */
export function parseLoginCsv(text: string): CsvParse {
  const rows = parseCsvRows(text, MAX_CSV_ROWS + 1)
  if (rows === null) return { ok: false, reason: 'not-csv' }
  if (rows === 'too-many-rows') return { ok: false, reason: 'too-many-rows' }
  const [header, ...records] = rows
  if (header === undefined) return { ok: false, reason: 'no-columns' }
  const url = columnOf(header, URL_COLUMNS)
  const username = columnOf(header, USERNAME_COLUMNS)
  const password = columnOf(header, PASSWORD_COLUMNS)
  if (url === -1 || password === -1) return { ok: false, reason: 'no-columns' }
  const logins: ImportedLogin[] = []
  let invalid = 0
  for (const record of records) {
    const origin = loginOriginOf((record[url] ?? '').trim())
    const user = username === -1 ? '' : (record[username] ?? '')
    const secret = record[password] ?? ''
    if (
      origin === null ||
      secret === '' ||
      secret.length > MAX_LOGIN_PASSWORD_LENGTH ||
      user.length > MAX_LOGIN_USERNAME_LENGTH ||
      secret.includes('\0') ||
      user.includes('\0')
    ) {
      invalid += 1
      continue
    }
    logins.push({ origin, username: user, password: secret })
  }
  return { ok: true, logins, invalid }
}

/** One CSV field, quoted when it needs to be. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) || value !== value.trim()
    ? `"${value.replaceAll('"', '""')}"`
    : value
}

/** Chrome's export format: `name,url,username,password,note`, CRLF line ends. */
export function loginsToCsv(logins: readonly LoginSecret[]): string {
  const lines = ['name,url,username,password,note']
  for (const login of logins) {
    lines.push(
      [loginHostOf(login.origin), `${login.origin}/`, login.username, login.password, '']
        .map(csvField)
        .join(','),
    )
  }
  return `${lines.join('\r\n')}\r\n`
}
