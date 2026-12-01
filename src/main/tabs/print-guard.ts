import { NEW_TAB_URL } from '@shared/internal-url'

/**
 * Printing (D-045). The browser prints a tab with `webContents.print()`, which opens the
 * system print dialog and returns at once; its callback runs when the dialog closes.
 */

/** Whether the browser offers to print a page: everything except the new-tab page. */
export function isPrintablePage(url: string): boolean {
  return url !== '' && url !== NEW_TAB_URL
}

/** After this long a print dialog's slot is taken back even without word that it closed. */
export const PRINT_SLOT_TIMEOUT_MS = 10 * 60_000

/**
 * At most one browser-started print dialog per window: a second Cmd/Ctrl+P (or menu click)
 * while one is open is ignored. The slot is released when the dialog closes, when the tab
 * that holds it navigates, crashes or closes, and after PRINT_SLOT_TIMEOUT_MS in any case.
 */
export class PrintGuard {
  private holder: { readonly tabId: number; readonly since: number } | null = null

  constructor(private readonly now: () => number = Date.now) {}

  /** Takes the window's print slot for `tabId`; false if a dialog is already open. */
  begin(tabId: number): boolean {
    const now = this.now()
    if (this.holder !== null && now - this.holder.since < PRINT_SLOT_TIMEOUT_MS) return false
    this.holder = { tabId, since: now }
    return true
  }

  /** The dialog of `tabId` closed (or never opened), or its page went away. */
  end(tabId: number): void {
    if (this.holder?.tabId === tabId) this.holder = null
  }

  get busy(): boolean {
    return this.holder !== null && this.now() - this.holder.since < PRINT_SLOT_TIMEOUT_MS
  }
}
