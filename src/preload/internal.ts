import { contextBridge } from 'electron'
import type { ProviderKind } from '@shared/ai-providers'
import type { BookmarkPageDropSource, InternalBridge } from '@shared/bridge/internal-bridge'
import type { HistoryClearRange } from '@shared/history'
import type { HubAction } from '@shared/llm-hub'
import type { ImportSource } from '@shared/import'
import type {
  ClearBrowsingDataRequest,
  DownloadEvent,
  HistoryCursor,
  ImportFinished,
  ImportProgress,
  NewTabPreferenceKey,
  ProvidersState,
  OpenDisposition,
  PageSettableSettingKey,
} from '@shared/ipc/contract'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import type { SitePermission } from '@shared/permissions'
import type { SettingKey, Settings } from '@shared/settings/schema'
import { invoke, subscribe } from './ipc-client'

/**
 * Preload for tab webContents. Web content gets nothing. On dainamo:// pages it exposes the
 * internal-page API; the main process still verifies the sender of every call
 * (docs/security.md, "IPC"), so this check only narrows what pages can see.
 */
if (window.location.protocol === `${INTERNAL_SCHEME}:`) {
  const bridge: InternalBridge = Object.freeze({
    app: Object.freeze({
      getInfo: () => invoke('app:get-info'),
    }),
    history: Object.freeze({
      query: (options: {
        readonly text?: string
        readonly after?: HistoryCursor
        readonly limit: number
      }) =>
        invoke('history:query', {
          limit: options.limit,
          ...(options.text !== undefined && { text: options.text }),
          ...(options.after !== undefined && {
            after: { visitedAt: options.after.visitedAt, id: options.after.id },
          }),
        }),
      deleteEntry: (entry: {
        readonly visitId: number
        readonly notBefore: number
        readonly text?: string
      }) =>
        invoke('history:delete-entry', {
          visitId: entry.visitId,
          notBefore: entry.notBefore,
          ...(entry.text !== undefined && { text: entry.text }),
        }),
      clear: (range: HistoryClearRange) => invoke('history:clear', { range }),
    }),
    bookmarks: Object.freeze({
      list: () => invoke('bookmarks:list'),
      update: (id: number, changes: { readonly title?: string; readonly url?: string }) =>
        invoke('bookmarks:update', {
          id,
          ...(changes.title !== undefined && { title: changes.title }),
          ...(changes.url !== undefined && { url: changes.url }),
        }),
      remove: (id: number) => invoke('bookmarks:remove', { id }),
      getFolders: () => invoke('bookmarks:get-folders'),
      listFolder: (folderId: number, offset?: number) =>
        invoke('bookmarks:list-folder', {
          folderId,
          ...(offset !== undefined && { offset }),
        }),
      getContents: (id: number) => invoke('bookmarks:get-contents', { id }),
      createFolder: (parentId: number, title: string, index?: number) =>
        invoke('bookmarks:create-folder', {
          parentId,
          title,
          ...(index !== undefined && { index }),
        }),
      add: (parentId: number, url: string, title: string, index?: number) =>
        invoke('bookmarks:add', { parentId, url, title, ...(index !== undefined && { index }) }),
      move: (id: number, parentId: number, index: number) =>
        invoke('bookmarks:move', { id, parentId, index }),
      drop: (source: BookmarkPageDropSource, parentId: number, slot: number) =>
        invoke('bookmarks:drop', {
          // Copied field by field: only the declared shape crosses.
          source:
            source.kind === 'registered'
              ? { kind: 'registered', token: source.token }
              : { kind: 'bookmark', id: source.id },
          parentId,
          slot,
        }),
      dragStart: (id: number, token: string) => invoke('bookmarks:drag-start', { id, token }),
      dragEnd: (token: string, settled: boolean) =>
        invoke('bookmarks:drag-end', { token, settled }),
      listSubfolders: (parentId?: number, after?: number) =>
        invoke('bookmarks:list-subfolders', {
          ...(parentId !== undefined && { parentId }),
          ...(after !== undefined && { after }),
        }),
      exportHtml: () => invoke('bookmarks:export-html'),
    }),
    pages: Object.freeze({
      openUrl: (url: string, disposition: OpenDisposition) =>
        invoke('pages:open-url', { url, disposition }),
      getWindowKind: () => invoke('pages:get-window-kind'),
    }),
    search: Object.freeze({
      getEngine: () => invoke('search:get-engine'),
    }),
    newTab: Object.freeze({
      navigate: (input: string) => invoke('newtab:navigate', { input }),
      getPreferences: () => invoke('newtab:get-preferences'),
      setPreference: (key: NewTabPreferenceKey, value: boolean) =>
        invoke('newtab:set-preference', { key, value }),
      chooseWallpaper: () => invoke('newtab:choose-wallpaper'),
      removeWallpaper: () => invoke('newtab:remove-wallpaper'),
      askAi: (
        text: string,
        expected: { readonly providerId: string; readonly modelId: string } | null,
      ) =>
        invoke('newtab:ask-ai', {
          text,
          expected:
            expected === null
              ? null
              : { providerId: expected.providerId, modelId: expected.modelId },
        }),
      getAiStatus: () => invoke('newtab:get-ai-status'),
    }),
    shortcuts: Object.freeze({
      list: () => invoke('shortcuts:list'),
      add: (shortcut: { readonly url: string; readonly title: string }) =>
        invoke('shortcuts:add', { url: shortcut.url, title: shortcut.title }),
      update: (id: number, changes: { readonly url?: string; readonly title?: string }) =>
        invoke('shortcuts:update', {
          id,
          ...(changes.url !== undefined && { url: changes.url }),
          ...(changes.title !== undefined && { title: changes.title }),
        }),
      remove: (id: number) => invoke('shortcuts:remove', { id }),
      move: (id: number, toIndex: number) => invoke('shortcuts:move', { id, toIndex }),
    }),
    settings: Object.freeze({
      getAll: () => invoke('settings:get-all'),
      set: <K extends PageSettableSettingKey>(key: K, value: Settings[K]) =>
        invoke('settings:set', { key, value }),
      reset: (key: SettingKey) => invoke('settings:reset', { key }),
      chooseDownloadDirectory: () => invoke('settings:choose-download-directory'),
      clearBrowsingData: (request: ClearBrowsingDataRequest) =>
        invoke('settings:clear-browsing-data', {
          range: request.range,
          history: request.history,
          siteData: request.siteData,
          cache: request.cache,
          ...(request.aiConversations !== undefined && {
            aiConversations: request.aiConversations,
          }),
        }),
      onChanged: (listener: (settings: Settings) => void) =>
        subscribe('settings:changed', listener),
      getDefaultBrowser: () => invoke('default-browser:get-status'),
      makeDefaultBrowser: () => invoke('default-browser:make-default'),
    }),
    import: Object.freeze({
      listBrowsers: () => invoke('import:list-browsers'),
      start: (request: {
        readonly source: ImportSource
        readonly profile?: string
        readonly bookmarks: boolean
        readonly history: boolean
      }) =>
        invoke('import:start', {
          source: request.source,
          bookmarks: request.bookmarks,
          history: request.history,
          ...(request.profile !== undefined && { profile: request.profile }),
        }),
      cancel: () => invoke('import:cancel'),
      state: () => invoke('import:state'),
      onProgress: (listener: (progress: ImportProgress) => void) =>
        subscribe('import:progress', listener),
      onFinished: (listener: (finished: ImportFinished) => void) =>
        subscribe('import:finished', listener),
    }),
    permissions: Object.freeze({
      list: () => invoke('permissions:list'),
      revoke: (origin: string, permission: SitePermission) =>
        invoke('permissions:revoke', { origin, permission }),
    }),
    mutedSites: Object.freeze({
      list: () => invoke('muted-sites:list'),
      remove: (origin: string) => invoke('muted-sites:remove', { origin }),
    }),
    adblock: Object.freeze({
      listExceptions: () => invoke('adblock:list-exceptions'),
      removeException: (site: string) => invoke('adblock:remove-exception', { site }),
      getLists: () => invoke('adblock:get-lists'),
    }),
    passwords: Object.freeze({
      status: () => invoke('passwords:status'),
      list: () => invoke('passwords:list'),
      reveal: (id: number) => invoke('passwords:reveal', { id }),
      copy: (id: number) => invoke('passwords:copy', { id }),
      edit: (id: number, changes: { readonly username?: string; readonly password?: string }) =>
        invoke('passwords:edit', {
          id,
          ...(changes.username !== undefined && { username: changes.username }),
          ...(changes.password !== undefined && { password: changes.password }),
        }),
      remove: (id: number) => invoke('passwords:remove', { id }),
      listNeverSaved: () => invoke('passwords:list-never-saved'),
      removeNeverSaved: (origin: string) => invoke('passwords:remove-never-saved', { origin }),
      exportCsv: () => invoke('passwords:export'),
      importCsv: () => invoke('passwords:import'),
      onChanged: (listener: () => void) =>
        subscribe('passwords:changed', () => {
          listener()
        }),
    }),
    ai: Object.freeze({
      getProviders: () => invoke('ai:get-providers'),
      addProvider: (input: {
        readonly kind: ProviderKind
        readonly name?: string
        readonly baseUrl?: string
        readonly allowPrivateHttp: boolean
      }) =>
        invoke('ai:add-provider', {
          kind: input.kind,
          allowPrivateHttp: input.allowPrivateHttp,
          ...(input.name !== undefined && { name: input.name }),
          ...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
        }),
      updateProvider: (
        id: string,
        changes: {
          readonly name?: string
          readonly baseUrl?: string
          readonly enabled?: boolean
          readonly allowPrivateHttp?: boolean
        },
      ) =>
        invoke('ai:update-provider', {
          id,
          ...(changes.name !== undefined && { name: changes.name }),
          ...(changes.baseUrl !== undefined && { baseUrl: changes.baseUrl }),
          ...(changes.enabled !== undefined && { enabled: changes.enabled }),
          ...(changes.allowPrivateHttp !== undefined && {
            allowPrivateHttp: changes.allowPrivateHttp,
          }),
        }),
      removeProvider: (id: string) => invoke('ai:remove-provider', { id }),
      setKey: (id: string, key: string) => invoke('ai:set-key', { id, key }),
      clearKey: (id: string) => invoke('ai:clear-key', { id }),
      askBeforePageText: (id: string) => invoke('ai:ask-before-page-text', { id }),
      countConversations: () => invoke('ai:count-conversations'),
      deleteAllConversations: () => invoke('ai:delete-all-conversations'),
      askBeforeTabLists: (id: string) => invoke('ai:ask-before-tab-lists', { id }),
      listModels: (id: string) => invoke('ai:list-models', { id }),
      setDefaultModel: (
        selection: { readonly providerId: string; readonly modelId: string } | null,
      ) =>
        invoke('ai:set-default-model', {
          selection:
            selection === null
              ? null
              : { providerId: selection.providerId, modelId: selection.modelId },
        }),
      onChanged: (listener: (state: ProvidersState) => void) =>
        subscribe('ai:providers-changed', listener),
      hubStatus: (id: string) => invoke('ai:hub-status', { id }),
      hubControl: (id: string, configId: string, action: HubAction, confirmation: string | null) =>
        invoke('ai:hub-control', { id, configId, action, confirmation }),
      hubCancelWait: (id: string, configId: string) =>
        invoke('ai:hub-cancel-wait', { id, configId }),
      onHubChanged: (listener: Parameters<InternalBridge['ai']['onHubChanged']>[0]) =>
        subscribe('ai:hub-changed', listener),
    }),
    downloads: Object.freeze({
      list: () => invoke('downloads:list'),
      cancel: (id: number) => invoke('downloads:cancel', { id }),
      pause: (id: number) => invoke('downloads:pause', { id }),
      resume: (id: number) => invoke('downloads:resume', { id }),
      showInFolder: (id: number) => invoke('downloads:show-in-folder', { id }),
      remove: (id: number) => invoke('downloads:remove', { id }),
      clear: () => invoke('downloads:clear'),
      onChanged: (listener: (event: DownloadEvent) => void) =>
        subscribe('downloads:changed', listener),
    }),
  })
  contextBridge.exposeInMainWorld('dainamo', bridge)
}
