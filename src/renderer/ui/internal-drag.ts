/** The prefix of the per-drag `DataTransfer` type that marks a drag as one this page started. */
export const INTERNAL_DRAG_TYPE_PREFIX = 'application/x-dainamo-drag-'

/**
 * A drag this renderer started (D-075): what is being dragged lives in module state, never in
 * the `DataTransfer`, because a web page can start a drag with any type and data.
 */
export interface InternalDrags<T> {
  /**
   * Remembers `value` as the drag that is starting and marks `data` with a type made of a
   * fresh random token, so later events can tell this drag from any other.
   */
  start(value: T, data: Pick<DataTransfer, 'setData'>): void
  /**
   * The drag in progress, if the event's `types` carry its token. A drag without it is not
   * this one: the remembered drag is stale (its source went away before `dragend`, or it was
   * dropped elsewhere), so it is forgotten.
   */
  current(types: readonly string[]): T | null
  /** Forgets the drag (`dragend`, a drop). */
  end(): void
}

export function internalDrags<T>(
  randomToken: () => string = () => crypto.randomUUID(),
): InternalDrags<T> {
  let active: { readonly value: T; readonly type: string } | null = null
  return {
    start(value, data) {
      // DataTransfer types are lowercased; a UUID already is.
      const type = `${INTERNAL_DRAG_TYPE_PREFIX}${randomToken().toLowerCase()}`
      active = { value, type }
      data.setData(type, '1')
    },
    current(types) {
      if (active === null) return null
      if (!types.includes(active.type)) {
        active = null
        return null
      }
      return active.value
    },
    end() {
      active = null
    },
  }
}
