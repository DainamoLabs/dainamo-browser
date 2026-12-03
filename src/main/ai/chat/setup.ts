import { CHAT_SETTINGS_URL } from '@shared/chat'
import type { EventChannel, EventPayload } from '@shared/ipc/contract'
import { registerChatHandlers } from '../../ipc/handlers/chat'
import { registerNewTabAiHandlers, type TabPlace } from '../../ipc/handlers/new-tab-ai'
import type { EventTarget, IpcRouter } from '../../ipc/router'
import type { Logger } from '../../logging'
import type { ModelListing } from '../model-listing'
import type { ModelRegistry } from '../model-registry-types'
import { createPageActions, type PageActions, type WindowTab } from '../page/page-actions'
import type { PageConsentStore } from '../page/page-consent'
import type { ReadableTab } from '../page/page-reader'
import { isSamePage, type PageSource } from '../page/page-text'
import { registerConversationHandlers } from '../../ipc/handlers/conversations'
import type { AiConversationRepository } from '../../storage/ai-conversation-repository'
import { createChatService, type ChatService } from './chat-service'
import { createConversationStore } from './conversation-store'

/** What the chat needs of a window's tabs. */
export interface ChatWindowTabs {
  readonly isPrivate: boolean
  create(options: { readonly url: string; readonly active?: boolean }): number | null
  /** Whether tab `id` is in this window. */
  has(id: number): boolean
  /** Makes tab `id` the window's active tab (a research citation, P3-3). */
  activate(id: number): void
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
  /** Page awareness (P2-3, D-120 to D-123). */
  readonly page: ChatPageDeps
  /** A model's place changed (an LLM Hub config's host, D-130); absent with fake models. */
  readonly onModelPlacesChanged?: (listener: () => void) => () => void
  /** Saved conversations (P3-1, D-135 to D-139). */
  readonly conversations: ChatConversationDeps
  /**
   * Research's page text per request, replacing the budgets by location (P3-3): set only by
   * the e2e override of unpackaged builds (D-149).
   */
  readonly researchBudget?: number
  readonly log: Logger
}

export interface ChatConversationDeps {
  readonly repository: AiConversationRepository
  /** "Save AI conversations". */
  readonly saving: () => boolean
  /** Calls `listener` when that setting changes. Returns an unsubscribe. */
  readonly onSavingChanged: (listener: () => void) => () => void
}

export interface ChatPageDeps {
  /** A readable tab of window `uiId`: its active one, or the one with webContents `contentsId`. */
  readonly tab: (
    uiId: number,
    which: 'active' | { readonly contentsId: number },
  ) => ReadableTab | undefined
  /** What tab `tabId` of window `uiId` shows now (undefined if it is not in that window). */
  readonly current: (
    uiId: number,
    tabId: number,
  ) => Pick<PageSource, 'contentsId' | 'document' | 'url'> | undefined
  /** "Don't ask again" choices for page text (D-122). */
  readonly consent: Pick<PageConsentStore, 'has' | 'allow'>
  /** "Don't ask again" choices for tab lists (P3-2, D-143), a separate stored choice. */
  readonly tabListConsent: Pick<PageConsentStore, 'has' | 'allow'>
  /** A provider's endpoint origin, which a choice is bound to (null if unknown). */
  readonly providerOrigin: (providerId: string) => string | null
  /** The language "Translate to …" names. */
  readonly language: () => string
  /** Window `uiId`'s own tabs (the tab picker and "My open tabs", P3-2). */
  readonly windowTabs: (uiId: number) => readonly WindowTab[]
  /** Tab `tabId` of window `uiId` with a page, readable. */
  readonly tabById: (uiId: number, tabId: number) => ReadableTab | undefined
  /** Loads unloaded tab `tabId` of window `uiId` and waits for it (P3-2's "Load and attach"). */
  readonly loadTab: (uiId: number, tabId: number) => Promise<boolean>
}

export interface ChatFeature {
  readonly service: ChatService
  /** The page context menu's AI items (P2-3). */
  readonly pageActions: Pick<PageActions, 'fromMenu'>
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
  const { page } = deps
  // Only regular windows hear of the saved conversations (a private one never sees them).
  const listChanged = () => {
    for (const [uiId, tabs] of windows) {
      if (!tabs.isPrivate) emit(uiId, 'chat:conversations-changed', {})
    }
  }
  const store = createConversationStore({
    repository: deps.conversations.repository,
    openIds: () => service.openConversationIds(),
    onChange: listChanged,
    log,
  })
  const service: ChatService = createChatService({
    history: { store, saving: deps.conversations.saving },
    emitConversationsChanged: (uiId) => {
      emit(uiId, 'chat:conversations-changed', {})
    },
    ...(deps.onModelPlacesChanged !== undefined && {
      onModelPlacesChanged: deps.onModelPlacesChanged,
    }),
    page: {
      isCurrent: (uiId, source) => isSamePage(source, page.current(uiId, source.tabId)),
      originOf: (providerId) => page.providerOrigin(providerId),
      // Page text and tab lists are separate stored choices (D-143).
      consented: (providerId, origin, kind) =>
        (kind === 'tab-list' ? page.tabListConsent : page.consent).has(providerId, origin),
      remember: (providerId, origin, kind) => {
        // Only for the address the user confirmed, if the provider still has it.
        if (page.providerOrigin(providerId) !== origin) {
          log.warn('not remembering a choice: the provider moved meanwhile', { kind })
          return
        }
        const store = kind === 'tab-list' ? page.tabListConsent : page.consent
        store.allow(providerId, origin).catch((error: unknown) => {
          log.error('could not remember a choice', { kind, error })
        })
      },
    },
    registry: deps.registry,
    listing: deps.listing,
    ...(deps.researchBudget !== undefined && { researchBudget: deps.researchBudget }),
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
  const pageActions = createPageActions({
    session: (uiId) => service.session(uiId),
    activeTab: (uiId) => page.tab(uiId, 'active'),
    tabOf: (uiId, contentsId) => page.tab(uiId, { contentsId }),
    openSidebar: () => {
      // Like the sidebar's toolbar button, this changes the app-wide setting (D-128).
      deps.openSidebar().catch((error: unknown) => {
        log.error('could not open the AI sidebar', { error })
      })
    },
    focus: (uiId, input) => {
      deps.focusUi(uiId)
      if (input) emit(uiId, 'chat:focus-input', {})
    },
    notify: (uiId, result) => {
      emit(uiId, 'chat:notice', result)
    },
    language: page.language,
    windowTabs: page.windowTabs,
    tabById: page.tabById,
    loadTab: page.loadTab,
    log,
  })
  registerChatHandlers(router, {
    service,
    pageActions,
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
    // A citation switches to its source's tab: only one of the sender window's own (D-148).
    switchTab: (uiId, tabId) => {
      const tabs = windows.get(uiId)
      if (tabs?.has(tabId) !== true) return false
      tabs.activate(tabId)
      return true
    },
  })
  registerConversationHandlers(router, { service })
  const stopSaving = deps.conversations.onSavingChanged(() => {
    service.savingChanged()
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
    pageActions,
    dispose() {
      stopSaving()
      service.dispose()
    },
  }
}
