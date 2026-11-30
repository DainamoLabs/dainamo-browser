import type { HistoryService } from '../../services/history'
import type { IpcRouter } from '../router'

/** History for dainamo://history (the contract restricts these channels to that page). */
export function registerHistoryHandlers(
  router: IpcRouter,
  history: Pick<HistoryService, 'query' | 'deleteEntry' | 'clear'>,
): void {
  router.handle('history:query', async ({ text, after, limit }) => {
    // One extra row tells whether another page follows.
    const rows = await history.query({
      ...(text !== undefined && { text }),
      ...(after !== undefined && { after }),
      limit: limit + 1,
    })
    const entries = rows.slice(0, limit)
    const last = entries.at(-1)
    return {
      entries,
      next:
        rows.length > limit && last !== undefined
          ? { visitedAt: last.visitedAt, id: last.id }
          : null,
    }
  })

  router.handle('history:delete-entry', async ({ visitId, notBefore, text }) => {
    await history.deleteEntry({ visitId, notBefore, ...(text !== undefined && { text }) })
  })

  router.handle('history:clear', async ({ range }) => {
    await history.clear(range)
  })
}
