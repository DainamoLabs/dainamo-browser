import { BOOKMARK_DRAG_TOKEN_PATTERN } from '@shared/bookmarks'

/** The prefix of the per-drag `DataTransfer` type that marks a drag as one this page started. */
export const INTERNAL_DRAG_TYPE_PREFIX = 'application/x-dainamo-drag-'

/**
 * The fixed type of a bookmark drag (D-084). Its **data** is the drag's token, registered with
 * main, so the bookmarks bar or the bookmarks page in any window can name the drag in a drop.
 * The token is never in a type name: types are visible to every page the drag passes over,
 * while Chromium hides drag data until the drop.
 */
export const BOOKMARK_DRAG_TYPE = 'application/x-dainamo-bookmark-drag'

/** A drag this renderer started, as `onForget` sees it. */
export interface StartedDrag<T> {
  readonly value: T
  /** A bookmark drag's registry token (its data under `BOOKMARK_DRAG_TYPE`); null otherwise. */
  readonly token: string | null
}

/**
 * How a drag ended. `settled`: it can no longer be dropped anywhere else (it was dropped in
 * this renderer, replaced by a new drag, or cancelled), so main forgets its token at once.
 */
export interface DragEnd {
  readonly settled: boolean
}

/**
 * A drag this renderer started (D-075): what is being dragged lives in module state, never in
 * the `DataTransfer`, because a web page can start a drag with any type and data.
 */
export interface InternalDrags<T> {
  /**
   * Remembers `value` as the drag that is starting and marks `data` with a type made of a
   * fresh random nonce, so later events can tell this drag from any other. A bookmark drag
   * (`bookmark: true`) also gets a second, independent random token as the data of
   * `BOOKMARK_DRAG_TYPE`, for main's registry. Returns that token (null for other drags).
   */
  start(
    value: T,
    data: Pick<DataTransfer, 'setData'>,
    options?: { readonly bookmark?: boolean },
  ): string | null
  /**
   * The drag in progress, if the event's `types` carry its nonce. A drag without it is not
   * this one: the remembered drag is stale (its source went away before `dragend`, or it was
   * dropped elsewhere), so it is forgotten.
   */
  current(types: readonly string[]): T | null
  /** Forgets the drag (`dragend`, a drop). */
  end(how?: DragEnd): void
}

export interface InternalDragOptions<T> {
  readonly randomToken?: () => string
  /** Called once for every drag that is forgotten (ended, stale or replaced). */
  readonly onForget?: (drag: StartedDrag<T>, how: DragEnd) => void
}

export function internalDrags<T>(options: InternalDragOptions<T> = {}): InternalDrags<T> {
  const randomToken = options.randomToken ?? (() => crypto.randomUUID())
  let active: (StartedDrag<T> & { readonly type: string }) | null = null
  const forget = (how: DragEnd) => {
    const ended = active
    active = null
    if (ended === null) return
    options.onForget?.({ value: ended.value, token: ended.token }, how)
  }
  return {
    start(value, data, { bookmark = false } = {}) {
      // Only one drag at a time: the previous one is over for good.
      forget({ settled: true })
      // DataTransfer types are lowercased; a UUID already is.
      const type = `${INTERNAL_DRAG_TYPE_PREFIX}${randomToken().toLowerCase()}`
      const token = bookmark ? randomToken().toLowerCase() : null
      active = { value, token, type }
      data.setData(type, '1')
      if (token !== null) data.setData(BOOKMARK_DRAG_TYPE, token)
      return token
    },
    current(types) {
      if (active === null) return null
      if (!types.includes(active.type)) {
        // Stale: it may still be on its way to a drop elsewhere.
        forget({ settled: false })
        return null
      }
      return active.value
    },
    end(how = { settled: false }) {
      forget(how)
    },
  }
}

/** How a `dragend` ended the drag: no drop effect means it was cancelled (or refused). */
export function dragEndOf(data: Pick<DataTransfer, 'dropEffect'> | null): DragEnd {
  return { settled: data?.dropEffect === 'none' }
}

/**
 * Whether a drag is a bookmark drag of the bar or a bookmarks page (D-084), from its types
 * alone: enough to accept it during `dragover`. A web page can name the type too; what
 * counts is the token read on `drop`.
 */
export function isBookmarkDrag(types: readonly string[]): boolean {
  return types.includes(BOOKMARK_DRAG_TYPE)
}

/**
 * The registry token of a bookmark drag, read from its data. Call it on `drop` only: during
 * `dragover` Chromium returns no data. Null when there is none or it is malformed (main moves
 * nothing for a token it does not know either).
 */
export function bookmarkDragToken(data: Pick<DataTransfer, 'getData'>): string | null {
  const token = data.getData(BOOKMARK_DRAG_TYPE)
  return BOOKMARK_DRAG_TOKEN_PATTERN.test(token) ? token : null
}
