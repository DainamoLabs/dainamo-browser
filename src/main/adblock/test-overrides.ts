import { FILTER_LIST_IDS } from './filter-lists'

/** Longest `DAINAMO_E2E_FILTER_RULES` accepted. */
const MAX_TEST_RULES_LENGTH = 16 * 1024

/**
 * e2e only: `DAINAMO_E2E_FILTER_RULES`, filter rules (one per line) the engine is built from
 * instead of the lists, so tests can name their fixture hosts (D-099). Read only in
 * unpackaged builds, like `DAINAMO_E2E_PUBLIC_ORIGINS`.
 */
export function testFilterRules(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): string | undefined {
  if (isPackaged) return undefined
  const value = env.DAINAMO_E2E_FILTER_RULES
  if (value === undefined || value === '' || value.length > MAX_TEST_RULES_LENGTH) return undefined
  return value
}

/**
 * e2e only: `DAINAMO_E2E_FILTER_LIST_URLS`, `id=url` pairs (comma-separated) that list
 * updates download from instead of the lists' own URLs, so the update path runs against a
 * local fixture (D-099). Only `http://127.0.0.1:<port>/…` URLs of known lists are accepted;
 * unpackaged builds only.
 */
export function testFilterListUrls(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): ReadonlyMap<string, string> | undefined {
  if (isPackaged) return undefined
  const value = env.DAINAMO_E2E_FILTER_LIST_URLS
  if (value === undefined || value === '' || value.length > 2048) return undefined
  const urls = new Map<string, string>()
  for (const pair of value.split(',')) {
    const [id, url] = pair.split('=', 2).map((part) => part.trim())
    if (id === undefined || url === undefined) return undefined
    if (!(FILTER_LIST_IDS as readonly string[]).includes(id)) return undefined
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[\w./-]*$/.test(url)) return undefined
    urls.set(id, url)
  }
  return urls.size === FILTER_LIST_IDS.length ? urls : undefined
}
