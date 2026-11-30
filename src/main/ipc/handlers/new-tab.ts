import type { NewTabPreferences } from '@shared/ipc/contract'
import type { SettingsService } from '../../services/settings'
import { WallpaperRejectedError, type WallpaperStore } from '../../services/wallpaper'
import { NavigationRefused } from '../../tabs/errors'
import { IpcRejection, type IpcRouter } from '../router'

export interface NewTabHandlerDeps {
  /**
   * Navigates the tab whose webContents is `tabContentsId` to Web input, classified as
   * address-bar input. False if there is no such tab; throws NavigationRefused for input
   * that must not load.
   */
  readonly navigateFromTab: (tabContentsId: number, input: string) => boolean
  readonly settings: Pick<SettingsService, 'get' | 'set'>
  readonly wallpaper: Pick<WallpaperStore, 'current' | 'replace' | 'remove'>
  /**
   * Shows a native open-file dialog for images, attached to the window of the tab whose
   * webContents is `tabContentsId`. Resolves to the chosen path, null if the user cancelled,
   * or undefined if the tab has no window.
   */
  readonly pickImage: (tabContentsId: number) => Promise<string | null | undefined>
}

/**
 * dainamo://newtab: its Web input, its customization panel (three settings and the
 * wallpaper). The contract restricts every channel here to that page.
 */
export function registerNewTabHandlers(router: IpcRouter, deps: NewTabHandlerDeps): void {
  const { settings, wallpaper } = deps

  /**
   * Settings are read after the wallpaper check, right before the answer is sent: answers to
   * quick successive toggles then never carry older settings than an answer sent before them.
   */
  const preferences = async (): Promise<NewTabPreferences> => {
    const current = await wallpaper.current()
    return {
      showShortcuts: settings.get('newTab.showShortcuts'),
      showAiElements: settings.get('newTab.showAiElements'),
      showWallpaper: settings.get('newTab.showWallpaper'),
      wallpaper: current,
    }
  }

  router.handle('newtab:navigate', ({ input }, { senderId }) => {
    let navigated: boolean
    try {
      navigated = deps.navigateFromTab(senderId, input)
    } catch (error) {
      if (error instanceof NavigationRefused) {
        throw new IpcRejection('invalid-request', 'this address cannot be opened')
      }
      throw error
    }
    if (!navigated) throw new IpcRejection('forbidden', 'the calling page is not a tab')
  })

  router.handle('newtab:get-preferences', () => preferences())

  router.handle('newtab:set-preference', async ({ key, value }) => {
    await settings.set(key, value)
    return preferences()
  })

  // One file dialog per tab at a time: a page must not stack dialogs on the user.
  const picking = new Set<number>()
  router.handle('newtab:choose-wallpaper', async (_request, { senderId }) => {
    if (picking.has(senderId)) {
      throw new IpcRejection('invalid-request', 'a file dialog is already open')
    }
    picking.add(senderId)
    try {
      const path = await deps.pickImage(senderId)
      if (path === undefined) throw new IpcRejection('forbidden', 'the calling page is not a tab')
      if (path === null) return { outcome: 'cancelled' as const, preferences: await preferences() }
      try {
        await wallpaper.replace(path)
      } catch (error) {
        if (error instanceof WallpaperRejectedError) {
          return { outcome: error.reason, preferences: await preferences() }
        }
        throw error
      }
      // Choosing an image is asking to see it.
      await settings.set('newTab.showWallpaper', true)
      return { outcome: 'chosen' as const, preferences: await preferences() }
    } finally {
      picking.delete(senderId)
    }
  })

  router.handle('newtab:remove-wallpaper', async () => {
    await wallpaper.remove()
    return preferences()
  })
}
