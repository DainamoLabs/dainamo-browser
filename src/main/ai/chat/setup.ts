import { CHAT_SETTINGS_URL } from '@shared/chat'
import type { EventChannel, EventPayload } from '@shared/ipc/contract'
import { registerChatHandlers } from '../../ipc/handlers/chat'
import { registerNewTabAiHandlers, type TabPlace } from '../../ipc/handlers/new-tab-ai'
import type { EventTarget, IpcRouter } from '../../ipc/router'
import type { Logger } from '../../logging'
import type { ModelListing } from '../model-listing'
import type { ModelRegistry } from '../model-registry-types'
import { createChatService, type ChatService } from './chat-service'

/** What the chat needs of a window's tabs. */
export interface ChatWindowTabs {
  readonly isPrivate: boolean
  create(options: { readonly url: string; readonly active?: boolean }): number | null
}

export interface ChatSetupDeps {
  readonly router: IpcRouter
  readonly registry: ModelRegistry
  readonly listing: Pick<ModelListing, 'available'>
  /** Each browser window's tabs, by its browser UI's webContents id. */
  readonly windows: ReadonlyMap<number, ChatWindowTabs>
  /** A browser UI's webContents, to send it its chat's events. */
  readonly uiContents: (uiId: number) => EventTarget | undefined
  readonly writeClipboard: (text: string) => Promise<void> | void
  /** Where the tab with webContents `contentsId` is (Ask AI on the new-tab page, D-125). */
  readonly placeOfTab: (contentsId: number) => TabPlace | undefined
  /** Opens the AI sidebar in every window and saves that (its open state is app-wide, D-033). */
  readonly openSidebar: () => Promise<void>
  /** Gives a window's browser UI the keyboard focus. */
  readonly focusUi: (uiId: number) => void
  readonly log: Logger
}

export interface ChatFeature {
  readonly service: ChatService
  dispose(): void
}

/**
 * The AI sidebar's chat (P2-2): the per-window conversations and their IPC, with Ask AI on
 * the new-tab page (P2-4). Answers' links open as new foreground tabs of the window they were
 * clicked in; "Set up a model" opens Settings → AI (from a private window, in a regular one,
 * D-050).
 */
export function setupChat(deps: ChatSetupDeps): ChatFeature {
  const { router, windows, log } = deps
  const emit = <C extends EventChannel>(uiId: number, channel: C, payload: EventPayload<C>) => {
    const target = deps.uiContents(uiId)
    if (target === undefined) return
    try {
      router.emit(target, { kind: 'chrome' }, channel, payload)
    } catch (error) {
      log.warn('could not send a chat event', { channel, error })
    }
  }
  const service = createChatService({
    registry: deps.registry,
    listing: deps.listing,
    isWindow: (uiId) => windows.has(uiId),
    isPrivate: (uiId) => windows.get(uiId)?.isPrivate === true,
    emitState: (uiId, snapshot) => {
      emit(uiId, 'chat:state-changed', snapshot)
    },
    emitDelta: (uiId, delta) => {
      emit(uiId, 'chat:delta', delta)
    },
    log,
  })
  registerChatHandlers(router, {
    service,
    openLink: (uiId, url) => {
      const tabs = windows.get(uiId)
      if (tabs === undefined) return false
      tabs.create({ url, active: true })
      return true
    },
    openSettings: (uiId) => {
      windows.get(uiId)?.create({ url: CHAT_SETTINGS_URL })
    },
    copyText: deps.writeClipboard,
  })
  // Ask AI on the new-tab page: the question goes to the window's chat, in the sidebar.
  registerNewTabAiHandlers(router, {
    service,
    placeOfTab: deps.placeOfTab,
    showChat: async (uiId, { draft, isPrivate }) => {
      // A private window opens its own sidebar only: nothing is written to the regular
      // profile from it (D-128).
      if (!isPrivate) await deps.openSidebar()
      deps.focusUi(uiId)
      emit(uiId, 'chat:focus-input', {
        ...(draft !== undefined && { draft }),
        ...(isPrivate && { open: true as const }),
      })
    },
    log,
  })
  return {
    service,
    dispose() {
      service.dispose()
    },
  }
}
