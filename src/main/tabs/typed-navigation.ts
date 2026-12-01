/**
 * Whether the document a tab commits was loaded from the address bar, for history's typed
 * visits (D-041). Electron-free: `Tab` reports its navigation events here.
 *
 * The typed URL is kept from `load` until a document commits (through redirects: the page
 * the typed address ended up at is the typed visit). Any other navigation, a failed load,
 * and a typed load that stays in the same document (`page#x`) end it, so a later load of
 * that URL by the page never counts as typed.
 */
export class TypedNavigation {
  private typedUrl: string | null = null

  /** A browser-initiated load; `typed` if the user typed or picked it in the address bar. */
  loaded(url: string, typed: boolean): void {
    this.typedUrl = typed ? normalizedUrl(url) : null
  }

  /** A main-frame navigation started (`did-start-navigation`). */
  started(url: string, isSameDocument: boolean): void {
    if (this.typedUrl === null) return
    // A same-document navigation commits no document: the typed load (or the page's own
    // pushState) is over either way. Another URL is a navigation the user did not type.
    if (isSameDocument || normalizedUrl(url) !== this.typedUrl) this.typedUrl = null
  }

  /** The main frame changed its URL within the document (`did-navigate-in-page`). */
  inPage(): void {
    this.typedUrl = null
  }

  /** The navigation failed before committing (or was stopped). */
  failed(): void {
    this.typedUrl = null
  }

  /** A new document committed: whether it is the typed one. Ends the typed navigation. */
  committed(): boolean {
    const typed = this.typedUrl !== null
    this.typedUrl = null
    return typed
  }
}

/** `url` as Chromium reports it (normalised by the URL parser), or `url` if unparsable. */
function normalizedUrl(url: string): string {
  try {
    return new URL(url).href
  } catch {
    return url
  }
}
