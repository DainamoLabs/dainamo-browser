/** A file dialog is already open on that window. */
export class DialogAlreadyOpenError extends Error {
  constructor() {
    super('a file dialog is already open')
    this.name = 'DialogAlreadyOpenError'
  }
}

/**
 * At most one main-process file dialog per window, whichever page or channel asks (the
 * new-tab wallpaper, the settings downloads folder, …): a page must not stack dialogs on
 * the user.
 */
export function createDialogGuard() {
  const open = new Set<number>()
  return {
    /** Runs `show` unless `windowId` already has a dialog; throws DialogAlreadyOpenError. */
    async run<T>(windowId: number, show: () => Promise<T>): Promise<T> {
      if (open.has(windowId)) throw new DialogAlreadyOpenError()
      open.add(windowId)
      try {
        return await show()
      } finally {
        open.delete(windowId)
      }
    },
  }
}
