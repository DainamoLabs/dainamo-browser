/** Downloads a tab may start when it opens, and after the user loads a URL in it. */
export const INITIAL_DOWNLOADS = 1
/** Downloads a tab may start after each user action in its page (a click, a key). */
export const DOWNLOADS_PER_USER_ACTION = 3

/** The input events that count as the user acting in a page. */
const USER_ACTIONS: ReadonlySet<string> = new Set([
  'mouseDown',
  'rawKeyDown',
  'keyDown',
  'touchStart',
  'gestureTap',
])

/** Whether an Electron `input-event` type is a user action that refills the budget. */
export function isUserAction(type: string): boolean {
  return USER_ACTIONS.has(type)
}

/**
 * One tab's automatic-download budget (D-028). Electron has no download limiter and does not
 * say whether a download came from a user gesture, so a page could start downloads in a
 * loop. A tab may start INITIAL_DOWNLOADS downloads when it opens or the user loads a URL in
 * it (address bar, a link from an internal page), and DOWNLOADS_PER_USER_ACTION after each
 * user action in its page; anything beyond is refused. Page loads by the page itself do not
 * refill it, so a page that reloads itself gains nothing. (Chrome asks "download multiple
 * files?" instead; there is no prompt UI before the permissions panel.)
 */
export class DownloadBudget {
  private remaining = INITIAL_DOWNLOADS

  /** The user loaded a URL in the tab: it starts over with one download. */
  userNavigated(): void {
    this.remaining = INITIAL_DOWNLOADS
  }

  /** The user acted in the page: it may start a few downloads again. */
  userActed(): void {
    this.remaining = Math.max(this.remaining, DOWNLOADS_PER_USER_ACTION)
  }

  /** Uses one download; false if none is left. */
  take(): boolean {
    if (this.remaining <= 0) return false
    this.remaining -= 1
    return true
  }
}
