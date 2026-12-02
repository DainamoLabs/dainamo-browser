import { CHAT_SETTINGS_URL } from '@shared/chat'
import type { EventChannel, EventPayload } from '@shared/ipc/contract'
import { registerChatHandlers } from '../../ipc/handlers/chat'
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
  readonly log: Logger
}

export interface ChatFeature {
  readonly service: ChatService
  dispose(): void
}

/**
 * The AI sidebar's chat (P2-2): the per-window conversations and their IPC. Answers' links
 * open as new foreground tabs of the window they were clicked in; "Set up a model" opens
 * Settings → AI (from a private window, in a regular one, D-050).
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
  return {
    service,
    dispose() {
      service.dispose()
    },
  }
}
