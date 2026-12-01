import { contextBridge } from 'electron'
import type { ChromeBridge } from '@shared/bridge/chrome-bridge'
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
    move: (tabId: number, toIndex: number) => invoke('tabs:move', { tabId, toIndex }),
    zoom: (tabId: number, direction: Parameters<ChromeBridge['tabs']['zoom']>[1]) =>
      invoke('tabs:zoom', { tabId, direction }),
    showContextMenu: (tabId: number) => invoke('tabs:show-context-menu', { tabId }),
    setMuted: (tabId: number, muted: boolean) => invoke('tabs:set-muted', { tabId, muted }),
    onStateChanged: (listener: Parameters<ChromeBridge['tabs']['onStateChanged']>[0]) =>
      subscribe('tabs:state-changed', listener),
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
    showContextMenu: (id: number) => invoke('bookmarks:show-context-menu', { id }),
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
  sidebar: Object.freeze({
    getState: () => invoke('sidebar:get-state'),
    setOpen: (open: boolean) => invoke('sidebar:set-open', { open }),
    setWidth: (width: number) => invoke('sidebar:set-width', { width }),
    onStateChanged: (listener: Parameters<ChromeBridge['sidebar']['onStateChanged']>[0]) =>
      subscribe('sidebar:state-changed', listener),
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
  downloads: Object.freeze({
    getSummary: () => invoke('downloads:get-summary'),
    showPage: () => invoke('downloads:show-page'),
    onSummaryChanged: (listener: Parameters<ChromeBridge['downloads']['onSummaryChanged']>[0]) =>
      subscribe('downloads:summary-changed', listener),
  }),
})

contextBridge.exposeInMainWorld('dainamo', bridge)
