import type { SuggestionOverlayState, SuggestionPointer } from '../ipc/contract'

/**
 * The API the address-bar dropdown overlay's preload exposes as `window.dainamo` (D-040).
 * It can read the rows main gives it and report clicks; nothing else.
 */
export interface SuggestionsBridge {
  readonly overlay: {
    /** The rows to show now (null while the dropdown is closed). */
    getState(): Promise<SuggestionOverlayState | null>
    /** Main sent new rows. Returns an unsubscribe function. */
    onStateChanged(listener: (state: SuggestionOverlayState) => void): () => void
    /** The user clicked a row (open it) or its remove button. */
    pointer(requestId: number, index: number, action: SuggestionPointer['action']): Promise<void>
  }
}
