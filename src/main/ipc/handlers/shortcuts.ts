import {
  InvalidShortcutUrlError,
  ShortcutLimitError,
  ShortcutNotFoundError,
  type ShortcutService,
} from '../../services/shortcuts'
import type { Shortcut } from '../../storage/shortcut-repository'
import { IpcRejection, type IpcRouter } from '../router'

/** What the page gets: no storage details. */
const forPage = ({ id, url, title }: Shortcut) => ({ id, url, title })

/**
 * Shortcuts for dainamo://newtab (the contract restricts these channels to that page).
 * Service errors that describe a bad request become `invalid-request` rejections.
 */
export function registerShortcutHandlers(
  router: IpcRouter,
  shortcuts: Pick<ShortcutService, 'list' | 'add' | 'update' | 'remove' | 'move'>,
): void {
  const rejectBadRequests = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof InvalidShortcutUrlError) {
        throw new IpcRejection('invalid-request', 'shortcuts can only open web pages')
      }
      if (error instanceof ShortcutLimitError) {
        throw new IpcRejection('invalid-request', 'there are too many shortcuts')
      }
      if (error instanceof ShortcutNotFoundError) {
        throw new IpcRejection('invalid-request', 'no such shortcut')
      }
      throw error
    }
  }

  router.handle('shortcuts:list', async () => (await shortcuts.list()).map(forPage))

  router.handle('shortcuts:add', ({ url, title }) =>
    rejectBadRequests(async () => forPage(await shortcuts.add({ url, title }))),
  )

  router.handle('shortcuts:update', ({ id, url, title }) =>
    rejectBadRequests(async () =>
      forPage(
        await shortcuts.update(id, {
          ...(url !== undefined && { url }),
          ...(title !== undefined && { title }),
        }),
      ),
    ),
  )

  router.handle('shortcuts:remove', async ({ id }) => {
    await shortcuts.remove(id)
  })

  router.handle('shortcuts:move', ({ id, toIndex }) =>
    rejectBadRequests(async () => (await shortcuts.move(id, toIndex)).map(forPage)),
  )
}
