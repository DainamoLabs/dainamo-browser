/** Downloads a tab may start when it opens, and after the user loads a URL in it. */
export const INITIAL_DOWNLOADS = 1
/** Downloads a tab may start after each user action in its page (a click, a key). */
export const DOWNLOADS_PER_USER_ACTION = 3

/** How long a download the user asked for from the browser may take to start. */
const REQUEST_TTL_MS = 30_000
/** Downloads the user asked for that may be waiting to start at once. */
const MAX_REQUESTED = 16
/** Saves of the PDF the tab shows, from the built-in viewer, per PDF_VIEWER_WINDOW_MS. */
export const PDF_VIEWER_SAVES = 5
const PDF_VIEWER_WINDOW_MS = 60_000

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
  /**
   * Downloads the user asked the browser for (Save Image), oldest first: one grant per
   * request, so saving the same image twice gives two.
   */
  private requested: { readonly url: string; readonly expires: number }[] = []
  /** The tab's own document while the built-in PDF viewer shows it (without fragment). */
  private pdfViewerUrl: string | null = null
  private pdfViewerSaves: number[] = []

  constructor(private readonly now: () => number = Date.now) {}

  /** The user loaded a URL in the tab: it starts over with one download. */
  userNavigated(): void {
    this.remaining = INITIAL_DOWNLOADS
  }

  /** The user acted in the page: it may start a few downloads again. */
  userActed(): void {
    this.remaining = Math.max(this.remaining, DOWNLOADS_PER_USER_ACTION)
  }

  /**
   * The user asked the browser itself to download `url` (the context menu's Save Image):
   * that download is theirs and never spends or needs the page's budget, even if the page
   * used it up meanwhile. Expires if the download does not start soon.
   *
   * The grant is for the URL, not for the browser's own request: Electron reports the
   * page's origin as the initiator of both, so they cannot be told apart. A page that starts
   * a download of the same URL while the user's is starting may use the grant; it then
   * downloads exactly what the user asked for, and the user's request falls back on the
   * budget (docs/security.md, "Find in page and context menus").
   */
  userRequested(url: string): void {
    const now = this.now()
    this.requested = this.requested.filter((grant) => grant.expires > now)
    // A page cannot add to this; still, keep it small.
    if (this.requested.length >= MAX_REQUESTED) return
    this.requested.push({ url, expires: now + REQUEST_TTL_MS })
  }

  /**
   * Whether the user asked the browser to download `url` and it has not started yet
   * (nothing is used up). The ad blocker lets that request through (D-098).
   */
  isUserRequested(url: string): boolean {
    const now = this.now()
    return this.requested.some((grant) => grant.url === url && grant.expires > now)
  }

  /**
   * The tab shows its own document `url` in the built-in PDF viewer (D-047), or no longer
   * (null). The viewer's Download button saves that URL. Clicks in the viewer (an
   * out-of-process frame) never reach the tab's `input-event`, so they cannot refill the
   * budget; instead, downloads of exactly that URL are allowed PDF_VIEWER_SAVES times a
   * minute. Only a PDF document itself counts (no script runs in it), so a page cannot use
   * this to download in a loop.
   */
  pdfViewerShows(url: string | null): void {
    this.pdfViewerUrl = url === null ? null : withoutFragment(url)
  }

  /**
   * Uses one download, unless `url` is one the user requested (which is used up instead) or
   * the PDF the viewer shows; false if none is left.
   */
  take(url?: string): boolean {
    if (url !== undefined) {
      const now = this.now()
      const index = this.requested.findIndex((grant) => grant.url === url && grant.expires > now)
      if (index !== -1) {
        this.requested.splice(index, 1)
        return true
      }
      if (this.pdfViewerUrl !== null && withoutFragment(url) === this.pdfViewerUrl) {
        this.pdfViewerSaves = this.pdfViewerSaves.filter(
          (time) => now - time < PDF_VIEWER_WINDOW_MS,
        )
        if (this.pdfViewerSaves.length < PDF_VIEWER_SAVES) {
          this.pdfViewerSaves.push(now)
          return true
        }
      }
    }
    if (this.remaining <= 0) return false
    this.remaining -= 1
    return true
  }
}

/** `url` without its `#fragment`. */
function withoutFragment(url: string): string {
  const hash = url.indexOf('#')
  return hash === -1 ? url : url.slice(0, hash)
}
