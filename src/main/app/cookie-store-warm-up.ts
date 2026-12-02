import type { Session } from 'electron'
import type { Logger } from '../logging'

/** A URL no cookie can belong to (`.invalid` is reserved, RFC 2606). */
export const COOKIE_WARM_UP_URL = 'https://cookie-store-warm-up.invalid/'

/**
 * Starts opening the session's cookie database now instead of on the first page load (D-101).
 *
 * Chromium opens, or on a new profile creates, a persistent session's cookie database on the
 * first cookie access, and every request that may carry cookies waits for it before it is
 * sent. Without this, that access is the first page load's main request. On Windows runners
 * the open took 150–650 ms on a new profile (net-log), added to the first page load after
 * launch. Started when the session is set up, it runs while the window opens.
 *
 * Logs `cookie database opening` when it starts and `cookie database opened` once the store
 * has answered: by then the database is open and initialised and the lookup's own key is
 * loaded; Chromium may still be loading the remaining cookies. Never rejects: if the store
 * cannot answer, the first page load opens it as before.
 */
export async function warmCookieStore(
  target: Pick<Session, 'cookies'>,
  log: Logger,
  now: () => number = () => performance.now(),
): Promise<void> {
  const started = now()
  log.info('cookie database opening')
  try {
    await target.cookies.get({ url: COOKIE_WARM_UP_URL })
    log.info('cookie database opened', { ms: Math.round(now() - started) })
  } catch (error) {
    log.warn('could not open the cookie database at startup', { error })
  }
}
