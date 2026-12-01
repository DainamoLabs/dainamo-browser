import type { AiSidebarState } from '@shared/ipc/contract'
import type { Settings } from '@shared/settings/schema'
import type { SettingsService } from '../../services/settings'
import type { IpcRouter } from '../router'

/** The AI sidebar's state as the browser UI sees it (from settings). */
export function aiSidebarStateOf(
  settings: Pick<Settings, 'aiSidebar.open' | 'aiSidebar.width'>,
): AiSidebarState {
  return { open: settings['aiSidebar.open'], width: settings['aiSidebar.width'] }
}

/**
 * The AI sidebar (D-033): open state and width live in settings, so every window shows the
 * same and they survive restarts; changes reach browser UIs as `sidebar:state-changed`
 * (settings-events). The new-tab page's Ask AI can only open it.
 */
export function registerSidebarHandlers(
  router: IpcRouter,
  settings: Pick<SettingsService, 'current' | 'set'>,
): void {
  router.handle('sidebar:get-state', () => aiSidebarStateOf(settings.current()))
  router.handle('sidebar:set-open', async ({ open }) => {
    await settings.set('aiSidebar.open', open)
  })
  router.handle('sidebar:set-width', async ({ width }) => {
    await settings.set('aiSidebar.width', width)
  })
  router.handle('newtab:open-ai-sidebar', async () => {
    await settings.set('aiSidebar.open', true)
  })
}
