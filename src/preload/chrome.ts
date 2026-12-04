import { contextBridge } from 'electron'
import type { ChromeBridge } from '@shared/bridge/chrome-bridge'
import type { HubAction } from '@shared/llm-hub'
import { parsePlatform } from '@shared/platform'
import { invoke, subscribe } from './ipc-client'

const bridge: ChromeBridge = Object.freeze({
  platform: parsePlatform(process.platform),
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  }),
  app: Object.freeze({
    getInfo: () => invoke('app:get-info'),
  }),
  window: Object.freeze({
    getState: () => invoke('window:get-state'),
    showAppMenu: (anchor: { readonly x: number; readonly y: number }) =>
      invoke('window:show-app-menu', { anchor: { x: anchor.x, y: anchor.y } }),
    onStateChanged: (listener: Parameters<ChromeBridge['window']['onStateChanged']>[0]) =>
      subscribe('window:state-changed', listener),
  }),
  tabs: Object.freeze({
    getState: () => invoke('tabs:get-state'),
    create: (options?: { readonly url?: string; readonly active?: boolean }) =>
      invoke('tabs:create', options === undefined ? undefined : { ...options }),
    activate: (tabId: number) => invoke('tabs:activate', { tabId }),
    close: (tabId: number) => invoke('tabs:close', { tabId }),
    reload: (tabId: number, options?: { readonly bypassCache?: boolean }) =>
      invoke('tabs:reload', { tabId, ...(options?.bypassCache === true && { bypassCache: true }) }),
    navigate: (tabId: number, input: string) => invoke('tabs:navigate', { tabId, input }),
    goBack: (tabId: number) => invoke('tabs:go-back', { tabId }),
    goForward: (tabId: number) => invoke('tabs:go-forward', { tabId }),
    stop: (tabId: number) => invoke('tabs:stop', { tabId }),
    resolveExternalRequest: (tabId: number, requestId: number, allow: boolean) =>
      invoke('tabs:resolve-external-request', { tabId, requestId, allow }),
    move: (tabId: number, toIndex: number, groupId?: number | null) =>
      invoke('tabs:move', { tabId, toIndex, ...(groupId !== undefined && { groupId }) }),
    zoom: (tabId: number, direction: Parameters<ChromeBridge['tabs']['zoom']>[1]) =>
      invoke('tabs:zoom', { tabId, direction }),
    showContextMenu: (tabId: number) => invoke('tabs:show-context-menu', { tabId }),
    setMuted: (tabId: number, muted: boolean) => invoke('tabs:set-muted', { tabId, muted }),
    onStateChanged: (listener: Parameters<ChromeBridge['tabs']['onStateChanged']>[0]) =>
      subscribe('tabs:state-changed', listener),
    setStripLayout: (layout: Parameters<ChromeBridge['tabs']['setStripLayout']>[0]) =>
      invoke('tabs:set-strip-layout', {
        left: layout.left,
        top: layout.top,
        right: layout.right,
        bottom: layout.bottom,
        items: layout.items.map(({ kind, id, left, width }) => ({ kind, id, left, width })),
      }),
    dragDetach: (subject: Parameters<ChromeBridge['tabs']['dragDetach']>[0]) =>
      invoke('tabs:drag-detach', {
        subject:
          subject.kind === 'tab'
            ? { kind: 'tab', tabId: subject.tabId }
            : { kind: 'group', groupId: subject.groupId },
      }),
    dragDrop: () => invoke('tabs:drag-drop'),
    dragCancel: () => invoke('tabs:drag-cancel'),
    dragIsOverOwnWindow: () => invoke('tabs:drag-over-own-window'),
    onDragMarker: (listener: (x: number | null) => void) =>
      subscribe('tabs:drag-marker', ({ x }) => {
        listener(x)
      }),
    onDragEnded: (listener: () => void) =>
      subscribe('tabs:drag-ended', () => {
        listener()
      }),
    onDragOverOwnWindow: (listener: (over: boolean) => void) =>
      subscribe('tabs:drag-over-own-window-changed', ({ over }) => {
        listener(over)
      }),
  }),
  tabGroups: Object.freeze({
    update: (groupId: number, changes: Parameters<ChromeBridge['tabGroups']['update']>[1]) =>
      invoke('tab-groups:update', {
        groupId,
        ...(changes.name !== undefined && { name: changes.name }),
        ...(changes.color !== undefined && { color: changes.color }),
        ...(changes.collapsed !== undefined && { collapsed: changes.collapsed }),
      }),
    move: (groupId: number, toIndex: number) => invoke('tab-groups:move', { groupId, toIndex }),
    showContextMenu: (groupId: number) => invoke('tab-groups:show-context-menu', { groupId }),
    onEdit: (listener: (groupId: number) => void) =>
      subscribe('tab-groups:edit', ({ groupId }) => {
        listener(groupId)
      }),
  }),
  search: Object.freeze({
    getEngine: () => invoke('search:get-engine'),
    onEngineChanged: (listener: Parameters<ChromeBridge['search']['onEngineChanged']>[0]) =>
      subscribe('search:engine-changed', listener),
  }),
  browser: Object.freeze({
    onFocusAddressBar: (listener: () => void) =>
      subscribe('browser:focus-address-bar', () => {
        listener()
      }),
    onEditBookmark: (listener: (tabId: number) => void) =>
      subscribe('browser:edit-bookmark', ({ tabId }) => {
        listener(tabId)
      }),
    onFocusFindBar: (listener: (tabId: number) => void) =>
      subscribe('browser:focus-find-bar', ({ tabId }) => {
        listener(tabId)
      }),
    onFocusBookmarksBar: (listener: () => void) =>
      subscribe('browser:focus-bookmarks-bar', () => {
        listener()
      }),
  }),
  find: Object.freeze({
    setQuery: (tabId: number, query: string) => invoke('find:set-query', { tabId, query }),
    step: (tabId: number, direction: Parameters<ChromeBridge['find']['step']>[1]) =>
      invoke('find:step', { tabId, direction }),
    close: (tabId: number) => invoke('find:close', { tabId }),
  }),
  bookmarks: Object.freeze({
    bookmarkTab: (tabId: number, url: string) => invoke('bookmarks:bookmark-tab', { tabId, url }),
    rename: (id: number, title: string) => invoke('bookmarks:update', { id, title }),
    update: (id: number, changes: { readonly title?: string; readonly url?: string }) =>
      invoke('bookmarks:update', {
        id,
        ...(changes.title !== undefined && { title: changes.title }),
        ...(changes.url !== undefined && { url: changes.url }),
      }),
    remove: (id: number) => invoke('bookmarks:remove', { id }),
    getFolders: () => invoke('bookmarks:get-folders'),
    move: (id: number, parentId: number, index: number) =>
      invoke('bookmarks:move', { id, parentId, index }),
    getBar: () => invoke('bookmarks:get-bar'),
    open: (id: number, disposition: Parameters<ChromeBridge['bookmarks']['open']>[1]) =>
      invoke('bookmarks:open', { id, disposition }),
    showFolderMenu: (id: number, anchor: { readonly x: number; readonly y: number }) =>
      invoke('bookmarks:show-folder-menu', { id, anchor: { x: anchor.x, y: anchor.y } }),
    showOverflow: (fromIndex: number, anchor: { readonly x: number; readonly y: number }) =>
      invoke('bookmarks:show-bar-overflow', { fromIndex, anchor: { x: anchor.x, y: anchor.y } }),
    showContextMenu: (id: number, anchor?: { readonly x: number; readonly y: number }) =>
      invoke('bookmarks:show-context-menu', {
        id,
        ...(anchor !== undefined && { anchor: { x: anchor.x, y: anchor.y } }),
      }),
    drop: (
      source: Parameters<ChromeBridge['bookmarks']['drop']>[0],
      parentId: number,
      slot: number,
    ) =>
      invoke('bookmarks:drop', {
        // Copied field by field: only the declared shape crosses.
        source:
          source.kind === 'bookmark'
            ? { kind: 'bookmark', id: source.id }
            : source.kind === 'registered'
              ? { kind: 'registered', token: source.token }
              : source.kind === 'tab'
                ? { kind: 'tab', tabId: source.tabId }
                : { kind: 'link', url: source.url, title: source.title },
        parentId,
        slot,
      }),
    dragStart: (id: number, token: string) => invoke('bookmarks:drag-start', { id, token }),
    dragEnd: (token: string, settled: boolean) => invoke('bookmarks:drag-end', { token, settled }),
    onBarChanged: (listener: Parameters<ChromeBridge['bookmarks']['onBarChanged']>[0]) =>
      subscribe('bookmarks:bar-changed', listener),
    onEditRequest: (listener: Parameters<ChromeBridge['bookmarks']['onEditRequest']>[0]) =>
      subscribe('bookmarks:edit-request', listener),
  }),
  permissions: Object.freeze({
    resolveRequest: (tabId: number, requestId: number, allow: boolean) =>
      invoke('permissions:resolve-request', { tabId, requestId, allow }),
  }),
  auth: Object.freeze({
    resolveRequest: (
      tabId: number,
      requestId: number,
      credentials: Parameters<ChromeBridge['auth']['resolveRequest']>[2],
    ) =>
      invoke('auth:resolve-request', {
        tabId,
        requestId,
        credentials:
          credentials === null
            ? null
            : { username: credentials.username, password: credentials.password },
      }),
  }),
  ai: Object.freeze({
    listAvailableModels: (options?: { readonly refresh?: boolean }) =>
      invoke('ai:list-available-models', { refresh: options?.refresh === true }),
    onModelsChanged: (listener: () => void) =>
      subscribe('ai:models-changed', () => {
        listener()
      }),
    hubStatus: () => invoke('ai:hub-status-all'),
    hubControl: (
      providerId: string,
      configId: string,
      action: HubAction,
      confirmation: string | null,
    ) => invoke('ai:hub-control', { id: providerId, configId, action, confirmation }),
    hubCancelWait: (providerId: string, configId: string) =>
      invoke('ai:hub-cancel-wait', { id: providerId, configId }),
    onHubChanged: (listener: Parameters<ChromeBridge['ai']['onHubChanged']>[0]) =>
      subscribe('ai:hub-changed', listener),
  }),
  sidebar: Object.freeze({
    getState: () => invoke('sidebar:get-state'),
    setOpen: (open: boolean) => invoke('sidebar:set-open', { open }),
    setWidth: (width: number) => invoke('sidebar:set-width', { width }),
    onStateChanged: (listener: Parameters<ChromeBridge['sidebar']['onStateChanged']>[0]) =>
      subscribe('sidebar:state-changed', listener),
  }),
  chat: Object.freeze({
    getState: () => invoke('chat:get-state'),
    send: (conversationId: string, text: string, attachmentIds?: readonly number[]) =>
      invoke(
        'chat:send',
        attachmentIds === undefined
          ? { conversationId, text }
          : { conversationId, text, attachmentIds: [...attachmentIds] },
      ),
    research: (conversationId: string, text: string, attachmentIds: readonly number[]) =>
      invoke('chat:research', { conversationId, text, attachmentIds: [...attachmentIds] }),
    openCitation: (conversationId: string, messageId: number, source: number) =>
      invoke('chat:open-citation', { conversationId, messageId, source }),
    openSource: (conversationId: string, messageId: number, source: number) =>
      invoke('chat:open-source', { conversationId, messageId, source }),
    attachPage: (conversationId: string) => invoke('chat:attach-page', { conversationId }),
    listTabs: (conversationId: string) => invoke('chat:list-tabs', { conversationId }),
    attachTabs: (conversationId: string, tabIds: readonly number[], load: boolean) =>
      invoke('chat:attach-tabs', { conversationId, tabIds: [...tabIds], load }),
    attachTabList: (conversationId: string) => invoke('chat:attach-tab-list', { conversationId }),
    summarizePage: (conversationId: string) => invoke('chat:summarize-page', { conversationId }),
    removeAttachment: (conversationId: string, attachmentId: number) =>
      invoke('chat:remove-attachment', { conversationId, attachmentId }),
    confirmSend: (conversationId: string, confirmationId: number, remember: boolean) =>
      invoke('chat:confirm-send', { conversationId, confirmationId, remember }),
    cancelSend: (conversationId: string, confirmationId: number) =>
      invoke('chat:cancel-send', { conversationId, confirmationId }),
    stop: (conversationId: string) => invoke('chat:stop', { conversationId }),
    regenerate: (conversationId: string) => invoke('chat:regenerate', { conversationId }),
    newChat: () => invoke('chat:new'),
    listModels: () => invoke('chat:list-models'),
    selectModel: (conversationId: string, providerId: string, modelId: string) =>
      invoke('chat:select-model', { conversationId, providerId, modelId }),
    openLink: (url: string) => invoke('chat:open-link', { url }),
    openSettings: () => invoke('chat:open-settings'),
    copyText: (text: string) => invoke('chat:copy-text', { text }),
    onStateChanged: (listener: Parameters<ChromeBridge['chat']['onStateChanged']>[0]) =>
      subscribe('chat:state-changed', listener),
    onDelta: (listener: Parameters<ChromeBridge['chat']['onDelta']>[0]) =>
      subscribe('chat:delta', listener),
    onFocusInput: (
      listener: (request: { readonly draft?: string; readonly open?: true }) => void,
    ) =>
      subscribe('chat:focus-input', ({ draft, open }) => {
        listener({
          ...(draft !== undefined && { draft }),
          ...(open === true && { open }),
        })
      }),
    onNotice: (listener: Parameters<ChromeBridge['chat']['onNotice']>[0]) =>
      subscribe('chat:notice', listener),
    // Saved conversations (P3-1).
    listConversations: (query?: string, after?: { updatedAt: number; id: string }) =>
      invoke('chat:list-conversations', {
        ...(query !== undefined && { query }),
        ...(after !== undefined && { after: { updatedAt: after.updatedAt, id: after.id } }),
      }),
    openConversation: (conversationId: string) =>
      invoke('chat:open-conversation', { conversationId }),
    renameConversation: (conversationId: string, title: string) =>
      invoke('chat:rename-conversation', { conversationId, title }),
    deleteConversation: (conversationId: string) =>
      invoke('chat:delete-conversation', { conversationId }),
    onConversationsChanged: (listener: () => void) =>
      subscribe('chat:conversations-changed', () => {
        listener()
      }),
  }),
  tabOrganizer: Object.freeze({
    getState: () => invoke('tab-organizer:get-state'),
    start: (id: number, remember: boolean) => invoke('tab-organizer:start', { id, remember }),
    cancel: (id: number) => invoke('tab-organizer:cancel', { id }),
    apply: (id: number, groups: Parameters<ChromeBridge['tabOrganizer']['apply']>[1]) =>
      invoke('tab-organizer:apply', {
        id,
        groups: groups.map((group) => ({
          index: group.index,
          name: group.name,
          tabs: [...group.tabs],
        })),
      }),
    onStateChanged: (listener: Parameters<ChromeBridge['tabOrganizer']['onStateChanged']>[0]) =>
      subscribe('tab-organizer:state-changed', listener),
  }),
  screenShare: Object.freeze({
    getState: () => invoke('screen-share:get-state'),
    choose: (requestId: number, sourceId: string, audio: boolean) =>
      invoke('screen-share:choose', { requestId, sourceId, audio }),
    cancel: (requestId: number) => invoke('screen-share:cancel', { requestId }),
    stop: (tabId: number) => invoke('screen-share:stop', { tabId }),
    openSystemSettings: (requestId: number) =>
      invoke('screen-share:open-system-settings', { requestId }),
    onStateChanged: (listener: Parameters<ChromeBridge['screenShare']['onStateChanged']>[0]) =>
      subscribe('screen-share:state-changed', listener),
  }),
  layout: Object.freeze({
    setContentInsets: (insets: Parameters<ChromeBridge['layout']['setContentInsets']>[0]) =>
      invoke('layout:set-content-insets', { ...insets }),
  }),
  suggestions: Object.freeze({
    query: (requestId: number, tabId: number, text: string, allowInline: boolean) =>
      invoke('suggestions:query', { requestId, tabId, text, allowInline }),
    open: (requestId: number, tabId: number, index: number) =>
      invoke('suggestions:open', { requestId, tabId, index }),
    remove: (requestId: number, index: number) =>
      invoke('suggestions:remove', { requestId, index }),
    showOverlay: (
      requestId: number,
      selected: number,
      anchor: Parameters<ChromeBridge['suggestions']['showOverlay']>[2],
    ) => invoke('suggestions:show-overlay', { requestId, selected, anchor: { ...anchor } }),
    hideOverlay: () => invoke('suggestions:hide-overlay'),
    onPointer: (listener: Parameters<ChromeBridge['suggestions']['onPointer']>[0]) =>
      subscribe('suggestions:pointer', listener),
    onDismissed: (listener: () => void) =>
      subscribe('suggestions:dismissed', () => {
        listener()
      }),
  }),
  adblock: Object.freeze({
    getTabState: (tabId: number) => invoke('adblock:get-tab-state', { tabId }),
    setSiteAllowed: (tabId: number, allowed: boolean) =>
      invoke('adblock:set-site-allowed', { tabId, allowed }),
    onTabStateChanged: (listener: Parameters<ChromeBridge['adblock']['onTabStateChanged']>[0]) =>
      subscribe('adblock:tab-state-changed', listener),
  }),
  passwords: Object.freeze({
    getTabState: (tabId: number) => invoke('passwords:get-tab-state', { tabId }),
    resolveOffer: (tabId: number, offerId: number, action: 'save' | 'never' | 'dismiss') =>
      invoke('passwords:resolve-offer', { tabId, offerId, action }),
    accounts: (tabId: number) => invoke('passwords:accounts', { tabId }),
    fill: (tabId: number, loginId: number) => invoke('passwords:fill', { tabId, loginId }),
    authSaved: (tabId: number, requestId: number) =>
      invoke('passwords:auth-saved', { tabId, requestId }),
    authSignIn: (tabId: number, requestId: number, loginId: number) =>
      invoke('passwords:auth-sign-in', { tabId, requestId, loginId }),
    onTabStateChanged: (listener: Parameters<ChromeBridge['passwords']['onTabStateChanged']>[0]) =>
      subscribe('passwords:tab-state-changed', listener),
  }),
  downloads: Object.freeze({
    getSummary: () => invoke('downloads:get-summary'),
    showPage: () => invoke('downloads:show-page'),
    onSummaryChanged: (listener: Parameters<ChromeBridge['downloads']['onSummaryChanged']>[0]) =>
      subscribe('downloads:summary-changed', listener),
  }),
})

contextBridge.exposeInMainWorld('dainamo', bridge)
