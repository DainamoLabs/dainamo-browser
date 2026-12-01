import { session, type Session } from 'electron'

/**
 * All regular tabs share this persistent partition: cookies, cache, permissions and the
 * internal pages protocol live here. The browser UI uses the default session, which never
 * holds website data (docs/architecture.md, "Sessions and storage partitioning").
 */
export const BROWSING_PARTITION = 'persist:browsing'

export function browsingSession(): Session {
  return session.fromPartition(BROWSING_PARTITION)
}
