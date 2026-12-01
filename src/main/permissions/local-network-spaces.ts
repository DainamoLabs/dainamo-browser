import type { AddressSpace } from '@shared/security/local-network'

/**
 * Where the documents of origins with public names came from (D-079): one table per tab, and
 * one per session for requests no tab makes (service workers). Pure, so it can be tested.
 *
 * - **Sticky public:** once an origin is public it stays public for the table's lifetime, so
 *   a rebinding site cannot turn its earlier, still-running documents (other frames, a page
 *   restored from the back/forward cache, its service worker) into local pages.
 * - **Local is fragile:** `demote` makes a local origin public (a response from elsewhere, or
 *   a document no local response verified, may have put foreign code in its documents).
 * - **Bounded:** when full, a public record may replace a local one, a new local record is
 *   not kept, and public records are never dropped.
 */
export interface SpaceTable {
  get(origin: string): AddressSpace | undefined
  /** Records a document of `origin` from `space` (public wins, for good). */
  record(origin: string, space: AddressSpace): void
  /** A local origin becomes public, for good. */
  demote(origin: string): void
  /** Whether any origin is local or loopback (most tables: none; a fast path). */
  hasLocal(): boolean
}

const isLocal = (space: AddressSpace | undefined) => space === 'local' || space === 'loopback'

export function createSpaceTable(maxOrigins: number): SpaceTable {
  const spaces = new Map<string, AddressSpace>()
  let localCount = 0

  const set = (origin: string, space: AddressSpace) => {
    if (isLocal(spaces.get(origin))) localCount -= 1
    if (isLocal(space)) localCount += 1
    spaces.set(origin, space)
  }

  const remove = (origin: string) => {
    if (isLocal(spaces.get(origin))) localCount -= 1
    spaces.delete(origin)
  }

  return {
    get: (origin) => spaces.get(origin),

    record(origin, space) {
      const current = spaces.get(origin)
      if (current === 'public' || current === space) return
      if (current === undefined && spaces.size >= maxOrigins) {
        if (space !== 'public') return
        for (const [known, knownSpace] of spaces) {
          if (knownSpace !== 'public') {
            remove(known)
            break
          }
        }
        if (spaces.size >= maxOrigins) return
      }
      set(origin, space)
    },

    demote(origin) {
      if (isLocal(spaces.get(origin))) set(origin, 'public')
    },

    hasLocal: () => localCount > 0,
  }
}
