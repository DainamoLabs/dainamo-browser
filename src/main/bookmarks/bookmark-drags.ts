/**
 * Bookmark drags between windows and surfaces (D-084). A bookmark or folder dragged from the
 * bookmarks bar or the bookmarks page carries a random token as the data (never the type
 * name) of `application/x-dainamo-bookmark-drag`; the renderer that started the drag
 * registers that token here with the bookmark's id. A drop in another renderer (another
 * window's bar, the bookmarks page in any window) names the token, and main moves the
 * bookmark the token stands for.
 *
 * A token is only ever registered by the browser UI or the bookmarks page (the IPC contract),
 * so it never names anything those surfaces did not start dragging. It is:
 * - single use: taking it for a drop forgets it;
 * - short-lived: it expires `ttlMs` after the drag started; at once when the source reports
 *   the drag settled (dropped in the source's own renderer, or cancelled); otherwise
 *   `endedGraceMs` after the source's `dragend` (a drop in another renderer can reach main a
 *   moment after that `dragend`: the two renderers race);
 * - one per sender: a sender's next drag replaces its previous one, and only the sender that
 *   registered a token can end it;
 * - dropped with its sender: a renderer that goes away, or starts loading another document,
 *   takes its drag with it.
 */

export interface BookmarkDragRegistryDeps {
  readonly now?: () => number
  /** How long a drag's token lives at most. */
  readonly ttlMs?: number
  /** How long a token lives after its drag ended (for a drop still on its way). */
  readonly endedGraceMs?: number
  /**
   * Watches the renderer `senderId`: `navigated` when its main frame starts loading another
   * document, `destroyed` when it goes. Returns a function that stops watching, or undefined
   * when the sender is already gone (then nothing is registered).
   */
  readonly watchSender: (senderId: number, events: SenderEvents) => (() => void) | undefined
}

export interface SenderEvents {
  readonly navigated: () => void
  readonly destroyed: () => void
}

export interface BookmarkDragRegistry {
  /**
   * `senderId` started dragging bookmark `id` under `token`. Replaces the sender's previous
   * drag. Throws `DragTokenTakenError` if another live drag already has the token.
   */
  start(senderId: number, token: string, id: number): void
  /**
   * The sender's drag `token` ended. Settled (dropped in the sender itself, or cancelled):
   * forgotten at once; otherwise it expires after the grace period.
   */
  end(senderId: number, token: string, settled: boolean): void
  /** The bookmark a live token stands for, which forgets the token; null when there is none. */
  take(token: string): number | null
  /** How many drags are remembered (tests). */
  readonly size: number
  dispose(): void
}

/** The token is already registered (by any sender): it is never reassigned. */
export class DragTokenTakenError extends Error {
  constructor() {
    super('that drag token is in use')
  }
}

/** The sender went away before it could register (a destroyed webContents). */
export class DragSenderGoneError extends Error {
  constructor() {
    super('the sender is gone')
  }
}

export const BOOKMARK_DRAG_TTL_MS = 60_000
export const BOOKMARK_DRAG_ENDED_GRACE_MS = 2_000

interface Entry {
  readonly senderId: number
  readonly id: number
  expiresAt: number
}

export function createBookmarkDragRegistry(deps: BookmarkDragRegistryDeps): BookmarkDragRegistry {
  const now = deps.now ?? Date.now
  const ttlMs = deps.ttlMs ?? BOOKMARK_DRAG_TTL_MS
  const graceMs = deps.endedGraceMs ?? BOOKMARK_DRAG_ENDED_GRACE_MS
  const byToken = new Map<string, Entry>()
  /** Each sender's current drag token. */
  const bySender = new Map<number, string>()
  /** Stops watching each sender that has registered a drag. */
  const watchers = new Map<number, () => void>()

  const forget = (token: string) => {
    const entry = byToken.get(token)
    if (entry === undefined) return
    byToken.delete(token)
    if (bySender.get(entry.senderId) === token) bySender.delete(entry.senderId)
  }

  const forgetSender = (senderId: number) => {
    const token = bySender.get(senderId)
    if (token !== undefined) forget(token)
  }

  return {
    start(senderId, token, id) {
      const existing = byToken.get(token)
      if (existing !== undefined && existing.expiresAt > now()) throw new DragTokenTakenError()
      if (existing !== undefined) forget(token)
      if (!watchers.has(senderId)) {
        const stop = deps.watchSender(senderId, {
          navigated: () => {
            forgetSender(senderId)
          },
          destroyed: () => {
            forgetSender(senderId)
            watchers.delete(senderId)
          },
        })
        if (stop === undefined) throw new DragSenderGoneError()
        watchers.set(senderId, stop)
      }
      const previous = bySender.get(senderId)
      if (previous !== undefined) forget(previous)
      byToken.set(token, { senderId, id, expiresAt: now() + ttlMs })
      bySender.set(senderId, token)
    },

    end(senderId, token, settled) {
      const entry = byToken.get(token)
      // Only the sender's own drag (another renderer cannot cut a drag short).
      if (entry?.senderId !== senderId) return
      if (settled) forget(token)
      else entry.expiresAt = Math.min(entry.expiresAt, now() + graceMs)
    },

    take(token) {
      const entry = byToken.get(token)
      if (entry === undefined) return null
      forget(token)
      return entry.expiresAt > now() ? entry.id : null
    },

    get size() {
      return byToken.size
    },

    dispose() {
      for (const stop of watchers.values()) stop()
      watchers.clear()
      byToken.clear()
      bySender.clear()
    },
  }
}
