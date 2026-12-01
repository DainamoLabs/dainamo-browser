import type { TabDragController } from '../../windows/tab-drag'
import type { IpcRouter } from '../router'

/**
 * Dragging tabs between windows (D-065): the browser UI reports its strip and the drag's
 * start and end; main follows the pointer and moves the tabs. Every call acts on the
 * sender's own window: `isBrowserUi` says whether the sender is a window's browser UI.
 */
export function registerTabDragHandlers(
  router: IpcRouter,
  controller: Pick<
    TabDragController,
    'setLayout' | 'detach' | 'drop' | 'cancel' | 'isOverOwnWindow'
  >,
  isBrowserUi: (contentsId: number) => boolean,
): void {
  const own = (senderId: number) => {
    if (!isBrowserUi(senderId)) throw new Error(`no window for webContents ${senderId}`)
    return senderId
  }
  router.handle('tabs:set-strip-layout', (layout, { senderId }) => {
    controller.setLayout(own(senderId), layout)
  })
  router.handle('tabs:drag-detach', ({ subject }, { senderId }) => {
    controller.detach(own(senderId), subject)
  })
  router.handle('tabs:drag-drop', (_request, { senderId }) => controller.drop(own(senderId)))
  router.handle('tabs:drag-cancel', (_request, { senderId }) => {
    controller.cancel(own(senderId))
  })
  router.handle('tabs:drag-over-own-window', (_request, { senderId }) =>
    controller.isOverOwnWindow(own(senderId)),
  )
}
