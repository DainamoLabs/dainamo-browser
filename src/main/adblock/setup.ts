import { join } from 'node:path'
import { adblockSiteOf, type AdblockTabStatus } from '@shared/adblock'
import type { AdblockListsState, AdblockTabState, TabId } from '@shared/ipc/contract'
import type { Logger } from '../logging'
import { registerAdblockHandlers } from '../ipc/handlers/adblock'
import type { IpcRouter } from '../ipc/router'
import type { SettingsService } from '../services/settings'
import { createFilterEngineStore, type FilterEngineStore } from './engine-store'
import { createPrivateAdblockExceptions, exceptionsFor, type AdblockExceptions } from './exceptions'
import { FILTER_LISTS, MIN_LIST_RULES, type FilterListSource } from './filter-lists'
import { createUpdateStateFile, downloadList, isHttpsUrl, type FetchLike } from './list-download'
import { createListUpdater, type ListUpdater } from './list-updater'
import { parseInProcess, type ParserProcess } from './parser-protocol'
import {
  createAdBlocker,
  type AdBlocker,
  type AdblockKind,
  type SessionBlocker,
} from './request-blocker'

/** A tab as the shield needs it. */
export interface ShieldTab {
  readonly contentsId: number | undefined
  /** The committed URL. */
  readonly url: string
  readonly isPrivate: boolean
  reload(): void
}

export interface AdblockSetupDeps {
  readonly router: IpcRouter
  readonly settings: Pick<SettingsService, 'get' | 'onChange'>
  /** The profile's exceptions. */
  readonly exceptions: AdblockExceptions
  readonly bundledEnginePath: string
  /** `<userData>/adblock`: the downloaded engine and the update state. */
  readonly profileDir: string
  /** Tab `tabId` of the window whose browser UI is `uiId`. */
  readonly tabIn: (uiId: number, tabId: TabId) => ShieldTab | undefined
  /** Where tab contents `contentsId` is: its tab id and its window's browser UI. */
  readonly locate: (
    contentsId: number,
  ) => { readonly tabId: TabId; readonly uiId: number } | undefined
  /** Whether the user asked tab contents `contentsId` to download `url` (Save Image). */
  readonly isUserDownload: (contentsId: number, url: string) => boolean
  /** Every open tab, by its window's browser UI. */
  readonly allTabs: () => Iterable<{ readonly uiId: number; readonly tabId: TabId }>
  /** Sends a shield update to the browser UI `uiId`. */
  readonly emit: (uiId: number, state: AdblockTabState) => void
  /** `fetch` of the session list updates use (its own, in memory: no cookies kept). */
  readonly updateFetch: () => FetchLike
  /** Starts the list parser's utility process. */
  readonly forkParser: () => ParserProcess
  /** e2e only (unpackaged builds): the engine's rules instead of the lists. */
  readonly testRules?: string
  /** e2e only (unpackaged builds): loopback http URLs to download each list from. */
  readonly testListUrls?: ReadonlyMap<string, string>
  readonly log: Logger
}

export interface AdblockFeature {
  /** The request gate's part for a browsing session. */
  sessionBlocker(kind: AdblockKind): SessionBlocker & { dispose(): void }
  readonly store: FilterEngineStore
  readonly updater: ListUpdater
  dispose(): void
}

/**
 * The in-memory partition list updates are downloaded in (D-096): never a tab's, nothing of it
 * reaches disk, no cookies from browsing are sent.
 */
export const FILTER_LISTS_PARTITION = 'dainamo-filter-lists'

/** Shortest a test list may be (e2e fixtures serve small lists). */
const TEST_MIN_RULES = 10

/**
 * Ad and tracker blocking (D15, D-095 to D-099): the engine, the per-tab blocker the request
 * gates call, element hiding, exceptions (the profile's, and the running private session's in
 * memory), list updates and the IPC of the shield and Settings.
 */
export function setupAdblock(deps: AdblockSetupDeps): AdblockFeature {
  const { log } = deps
  const store = createFilterEngineStore({
    bundledPath: deps.bundledEnginePath,
    cachePath: join(deps.profileDir, 'engine.bin'),
    ...(deps.testRules !== undefined && { testRules: deps.testRules }),
    log,
  })
  let loading: Promise<void> | null = store.ready.then(() => {
    loading = null
  })

  /** The running private session's exceptions, while one runs (D-097). */
  let privateExceptions: (AdblockExceptions & { dispose(): void }) | null = null
  const exceptionsOf = (kind: AdblockKind | boolean): AdblockExceptions =>
    exceptionsFor(kind === 'private' || kind === true, privateExceptions, deps.exceptions)

  const statusOf = (
    url: string,
    isPrivate: boolean,
  ): { status: AdblockTabStatus; site: string | null } => {
    const site = /^https?:\/\//i.test(url) ? adblockSiteOf(url) : null
    if (site === null) return { status: 'unavailable', site: null }
    if (!deps.settings.get('adblock.enabled')) return { status: 'off', site }
    if (exceptionsOf(isPrivate).isAllowed(site)) return { status: 'allowed', site }
    return { status: 'on', site }
  }

  const tabState = (uiId: number, tabId: TabId): AdblockTabState | undefined => {
    const tab = deps.tabIn(uiId, tabId)
    if (tab === undefined) return undefined
    const { status, site } = statusOf(tab.url, tab.isPrivate)
    const blocked = tab.contentsId === undefined ? 0 : blocker.blockedCount(tab.contentsId)
    return { tabId, status, site, blocked: status === 'unavailable' ? 0 : blocked }
  }

  const send = (uiId: number, tabId: TabId) => {
    const state = tabState(uiId, tabId)
    if (state !== undefined) deps.emit(uiId, state)
  }

  const broadcast = () => {
    for (const { uiId, tabId } of deps.allTabs()) {
      try {
        send(uiId, tabId)
      } catch (error) {
        log.warn('could not update a shield', { error })
      }
    }
  }

  const blocker: AdBlocker = createAdBlocker({
    engine: () => store.current()?.engine ?? null,
    loading: () => loading,
    enabled: () => deps.settings.get('adblock.enabled'),
    isAllowed: (kind, site) => exceptionsOf(kind).isAllowed(site),
    isUserDownload: deps.isUserDownload,
    onCountChanged: (contentsId) => {
      const where = deps.locate(contentsId)
      if (where !== undefined) send(where.uiId, where.tabId)
    },
    log,
  })

  // List updates (D-096): the lists' canonical URLs, or the e2e fixture's.
  const sources: FilterListSource[] = FILTER_LISTS.map((source) => ({
    ...source,
    url: deps.testListUrls?.get(source.id) ?? source.url,
  }))
  const testUrls = new Set(deps.testListUrls?.values() ?? [])
  const updater = createListUpdater({
    sources,
    enabled: () => deps.settings.get('adblock.updateLists') && deps.testRules === undefined,
    download: (url, maxBytes, signal) =>
      downloadList(deps.updateFetch(), url, maxBytes, signal, (candidate) =>
        testUrls.size > 0 ? testUrls.has(candidate) : isHttpsUrl(candidate),
      ),
    parse: (lists, signal) => parseInProcess(lists, deps.forkParser, log, signal),
    store,
    state: createUpdateStateFile(join(deps.profileDir, 'update-state.json')),
    minRules: testUrls.size > 0 ? TEST_MIN_RULES : MIN_LIST_RULES,
    log,
  })
  updater.reschedule('startup')

  const stopSettings = deps.settings.onChange((key) => {
    if (key === 'adblock.enabled') broadcast()
    if (key === 'adblock.updateLists') updater.reschedule('setting')
  })
  const stopExceptions = deps.exceptions.onChange(() => {
    broadcast()
  })

  registerAdblockHandlers(deps.router, {
    tabState,
    async setTabAllowed(uiId, tabId, allowed) {
      const tab = deps.tabIn(uiId, tabId)
      if (tab === undefined) return undefined
      const { site } = statusOf(tab.url, tab.isPrivate)
      if (site === null) return undefined
      await exceptionsOf(tab.isPrivate).setAllowed(site, allowed)
      // The page loads again with (or without) its ads, as the user expects after the switch.
      tab.reload()
      return tabState(uiId, tabId)
    },
    exceptions: deps.exceptions,
    lists: (): AdblockListsState => {
      const meta = store.current()?.meta ?? null
      const state = updater.state()
      return {
        source: meta?.source ?? null,
        lists: meta?.lists.map(({ id, version }) => ({ id, version })) ?? [],
        listsFetchedAt: meta?.listsFetchedAt ?? null,
        lastCheckAt: state.lastCheckAt,
        lastOutcome: state.lastOutcome,
        checking: updater.running,
      }
    },
  })

  return {
    sessionBlocker(kind) {
      let stopPrivate: (() => void) | null = null
      if (kind === 'private') {
        privateExceptions?.dispose()
        const created = createPrivateAdblockExceptions(deps.exceptions)
        const stop = created.onChange(() => {
          broadcast()
        })
        privateExceptions = created
        stopPrivate = () => {
          stop()
          created.dispose()
          if (privateExceptions === created) privateExceptions = null
        }
      }
      const session = blocker.forSession(kind)
      return {
        check: (request, done) => {
          session.check(request, done)
        },
        responseStarted: (response) => {
          session.responseStarted(response)
        },
        dispose() {
          stopPrivate?.()
        },
      }
    },
    store,
    updater,
    dispose() {
      stopSettings()
      stopExceptions()
      updater.dispose()
      blocker.dispose()
      privateExceptions?.dispose()
      privateExceptions = null
    },
  }
}
