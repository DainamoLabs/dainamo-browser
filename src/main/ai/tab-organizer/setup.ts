import type { TabOrganizerState } from '@shared/ipc/contract'
import { registerTabOrganizerHandlers } from '../../ipc/handlers/tab-organizer'
import type { EventTarget, IpcRouter } from '../../ipc/router'
import type { Logger } from '../../logging'
import type { ModelRegistry } from '../model-registry-types'
import { createTabOrganizer, type TabListConsent, type TabOrganizer } from './tab-organizer'
import { organizerWindowOf, type OrganizerTabManager } from './window-tabs'

export interface TabOrganizerSetupDeps {
  readonly router: IpcRouter
  readonly registry: Pick<ModelRegistry, 'provider' | 'providers' | 'defaultModel'>
  /** Each browser window's tabs, by its browser UI's webContents id. */
  readonly windows: ReadonlyMap<number, OrganizerTabManager>
  /** A browser UI's webContents, to send it its panel. */
  readonly uiContents: (uiId: number) => EventTarget | undefined
  readonly isFocused: (uiId: number) => boolean
  readonly focusUi: (uiId: number) => void
  /** A provider's endpoint origin (the tab list choice is bound to it, D-152). */
  readonly originOf: (providerId: string) => string | null
  readonly consent: TabListConsent
  readonly log: Logger
}

export interface TabOrganizerFeature {
  readonly organizer: Pick<TabOrganizer, 'organize'>
  windowClosed(uiId: number): void
  dispose(): void
}

/**
 * AI tab organization (P3-4): the per-window organizer, its IPC, and events to the window's
 * own browser UI only.
 */
export function setupTabOrganizer(deps: TabOrganizerSetupDeps): TabOrganizerFeature {
  const { router, log } = deps
  const emit = (uiId: number, state: TabOrganizerState) => {
    const target = deps.uiContents(uiId)
    if (target === undefined || target.isDestroyed()) return
    try {
      router.emit(target, { kind: 'chrome' }, 'tab-organizer:state-changed', state)
    } catch (error) {
      log.warn('could not send the tab organizer state', { error })
    }
  }
  const organizer = createTabOrganizer({
    registry: deps.registry,
    window: (uiId) => {
      const manager = deps.windows.get(uiId)
      return manager === undefined ? undefined : organizerWindowOf(manager)
    },
    originOf: deps.originOf,
    consent: deps.consent,
    emit,
    focus: deps.focusUi,
    log,
  })
  registerTabOrganizerHandlers(router, {
    organizer,
    isWindow: (uiId) => deps.windows.has(uiId),
    isFocused: deps.isFocused,
  })
  return {
    organizer,
    windowClosed: (uiId) => {
      organizer.windowClosed(uiId)
    },
    dispose: () => {
      organizer.dispose()
    },
  }
}
