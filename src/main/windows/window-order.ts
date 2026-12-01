/**
 * Browser windows by how recently each was focused (or opened), by BrowserWindow id. Commands
 * without a window fall back to the most recent one, links from other apps open in the most
 * recent regular window, and a private window's settings page opens there too (D-048).
 */
export interface WindowOrder {
  /** Window `id` opened or got the focus: it becomes the most recent. */
  touch(id: number): void
  remove(id: number): void
  /** Most recent first. */
  list(): readonly number[]
  /** The most recent window for which `accept` holds. */
  mostRecent(accept?: (id: number) => boolean): number | undefined
}

export function createWindowOrder(): WindowOrder {
  let order: readonly number[] = []
  return {
    touch(id) {
      order = [id, ...order.filter((other) => other !== id)]
    },
    remove(id) {
      order = order.filter((other) => other !== id)
    },
    list: () => order,
    mostRecent: (accept = () => true) => order.find(accept),
  }
}
