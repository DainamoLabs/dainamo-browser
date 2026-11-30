import type { ClearBrowsingDataRequest } from '@shared/ipc/contract'
import type { SettingKey, Settings } from '@shared/settings/schema'
import type { SettingsService } from '../../services/settings'
import { InvalidSettingError } from '../../storage/settings-repository'
import { IpcRejection, type IpcRouter } from '../router'
import { withDialog } from './dialogs'

export interface SettingsHandlerDeps {
  readonly settings: Pick<SettingsService, 'current' | 'set' | 'reset'>
  /**
   * Shows a native folder dialog attached to the window of the tab whose webContents is
   * `tabContentsId`. Resolves to the chosen path, null if the user cancelled, or undefined
   * if the tab has no window. Throws DialogAlreadyOpenError if that window shows a dialog.
   */
  readonly chooseDirectory: (tabContentsId: number) => Promise<string | null | undefined>
  readonly clearBrowsingData: (request: ClearBrowsingDataRequest) => Promise<void>
}

/**
 * dainamo://settings (the contract restricts every channel here to that page). Values are
 * validated by each key's schema in the settings repository; a rejected value stores nothing.
 */
export function registerSettingsHandlers(router: IpcRouter, deps: SettingsHandlerDeps): void {
  const { settings } = deps

  const write = async (key: SettingKey, value: unknown) => {
    try {
      // The repository validates `value` against the key's schema at runtime.
      await settings.set(key, value as Settings[typeof key])
    } catch (error) {
      if (error instanceof InvalidSettingError) {
        throw new IpcRejection('invalid-request', `invalid value for ${key}`)
      }
      throw error
    }
  }

  router.handle('settings:get-all', () => settings.current())

  router.handle('settings:set', async ({ key, value }) => {
    // Only the dark theme exists in Phase 1; the light option is shown as WIP.
    if (key === 'appearance.theme' && value !== 'dark') {
      throw new IpcRejection('invalid-request', 'only the dark theme is available')
    }
    await write(key, value)
    return settings.current()
  })

  router.handle('settings:reset', async ({ key }) => {
    await settings.reset(key)
    return settings.current()
  })

  router.handle('settings:choose-download-directory', async (_request, { senderId }) => {
    const path = await withDialog(() => deps.chooseDirectory(senderId))
    if (path === undefined) throw new IpcRejection('forbidden', 'the calling page is not a tab')
    if (path === null) return { outcome: 'cancelled' as const, settings: settings.current() }
    await write('downloads.directory', path)
    return { outcome: 'chosen' as const, settings: settings.current() }
  })

  router.handle('settings:clear-browsing-data', (request) => deps.clearBrowsingData(request))
}
