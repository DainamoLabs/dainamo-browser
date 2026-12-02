import {
  Request,
  type CosmeticFilter,
  type ElectronRequestType,
  type FiltersEngine,
} from '@ghostery/adblocker'
import { adblockSiteOf } from '@shared/adblock'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import type { Logger } from '../logging'
import { HIDING_DECLARATION, isSafeCosmeticFilter, isSafeSelector } from './engine-file'

/** Which browsing session a request or tab belongs to: private ones keep their own exceptions. */
export type AdblockKind = 'regular' | 'private'

/** The tab webContents events the blocker follows. */
type ContentsEvent =
  'did-navigate' | 'did-stop-loading' | 'dom-ready' | 'did-finish-load' | 'destroyed'

/**
 * The parts of a tab's webContents the blocker uses (structurally Electron's `WebContents`).
 */
export interface BlockerContents {
  readonly id: number
  /** The committed top-level URL. */
  getURL(): string
  isDestroyed(): boolean
  on(event: ContentsEvent, listener: () => void): unknown
  off(event: ContentsEvent, listener: () => void): unknown
  insertCSS(css: string, options: { cssOrigin: 'user' }): Promise<string>
  executeJavaScriptInIsolatedWorld(
    worldId: number,
    scripts: { code: string }[],
    userGesture?: boolean,
  ): Promise<unknown>
}

/** What the blocker reads of Electron's `onBeforeRequest` details. */
export interface BlockableRequest {
  readonly url: string
  readonly resourceType: string
  /** Absent for requests the browser started itself; `"null"` for opaque origins. */
  readonly initiatorOrigin?: string
  readonly webContents?: BlockerContents
}

/** Why a request was let through without asking the lists. */
export type SkipReason =
  | 'top-level'
  | 'not-web'
  | 'browser'
  | 'user-download'
  | 'internal'
  | 'disabled'
  | 'site-allowed'
  | 'no-engine'

export type BlockVerdict =
  | { readonly block: true; readonly filter: string }
  | { readonly block: false; readonly skipped?: SkipReason }

export interface DecisionContext {
  readonly engine: FiltersEngine | null
  readonly enabled: boolean
  readonly isAllowed: (site: string) => boolean
  /**
   * Whether the user asked the browser to download `url` from this tab (Save Image). Electron
   * gives that request the page's origin as its initiator and the type `other`.
   */
  readonly isUserDownload?: (url: string) => boolean
}

const WEB_REQUEST = /^(?:https?|wss?):\/\//i

const ELECTRON_TYPES: ReadonlySet<string> = new Set<ElectronRequestType>([
  'mainFrame',
  'subFrame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xhr',
  'ping',
  'cspReport',
  'media',
  'webSocket',
  'other',
])

/** Electron's resource type as the engine names it; `other` for anything unknown. */
const requestType = (resourceType: string): ElectronRequestType =>
  ELECTRON_TYPES.has(resourceType) ? (resourceType as ElectronRequestType) : 'other'

/** The browser's own PDF viewer (D-047) and other extension origins Electron uses. */
const EXTENSION_SCHEME = 'chrome-extension:'

/**
 * Whether a request is blocked (D-095). Never blocked, before the lists are asked:
 * - top-level navigations of a tab (`mainFrame`): the user sees where they go, and a page the
 *   lists name still opens (subframes and subresources are matched);
 * - requests the browser started (no initiator): typed addresses, bookmarks, favicons,
 *   downloads the user started from the context menu, list updates;
 * - `dainamo:` pages and anything they load, and the PDF viewer's requests;
 * - anything when blocking is off, or on a site the user allowed.
 *
 * The page the request is for, for exceptions and the lists' first-party rules, is the
 * initiator's origin (the frame that asked; the tab's page for opaque initiators); the site
 * whose exception applies is the tab's page (the initiator's without a tab: a service worker).
 */
export function decideRequest(request: BlockableRequest, context: DecisionContext): BlockVerdict {
  if (request.resourceType === 'mainFrame') return { block: false, skipped: 'top-level' }
  if (!WEB_REQUEST.test(request.url)) return { block: false, skipped: 'not-web' }
  const initiator = request.initiatorOrigin
  if (initiator === undefined) return { block: false, skipped: 'browser' }
  if (request.resourceType === 'other' && context.isUserDownload?.(request.url) === true)
    return { block: false, skipped: 'user-download' }
  if (initiator.startsWith(`${INTERNAL_SCHEME}:`) || initiator.startsWith(EXTENSION_SCHEME))
    return { block: false, skipped: 'internal' }
  const pageUrl = request.webContents?.getURL()
  // A request with a web initiator comes from a web document even when the tab still shows a
  // `dainamo:` page: the next page's subresources can arrive before main hears of its commit
  // (D-093; CI saw a tracker let through on the first page after the new-tab page). Only an
  // opaque initiator is taken to belong to the internal page shown.
  if (initiator === 'null' && pageUrl?.startsWith(`${INTERNAL_SCHEME}:`) === true)
    return { block: false, skipped: 'internal' }
  if (!context.enabled) return { block: false, skipped: 'disabled' }
  const page = pageUrl !== undefined && pageUrl !== '' ? pageUrl : initiator
  const site = adblockSiteOf(page) ?? adblockSiteOf(initiator)
  if (site !== null && context.isAllowed(site)) return { block: false, skipped: 'site-allowed' }
  if (context.engine === null) return { block: false, skipped: 'no-engine' }
  const sourceUrl = initiator === 'null' ? page : initiator
  const result = context.engine.match(
    Request.fromRawDetails({
      url: request.url,
      sourceUrl,
      type: requestType(request.resourceType),
    }),
  )
  // A `$redirect` rule blocks too: no replacement resources are shipped (D-098).
  if (result.match || result.redirect !== undefined)
    return { block: true, filter: result.filter?.toString() ?? '' }
  return { block: false }
}

/** The isolated world of the read-only class and id collector (D-098; D-082 uses 1081). */
export const COSMETIC_WORLD_ID = 1095

/** Most class names, ids and link targets read from a page for generic hiding rules. */
export const MAX_DOM_TOKENS = 2000
const MAX_TOKEN_LENGTH = 200

/**
 * Collects the page's class names, ids and link targets (read-only, in an isolated world):
 * the keys of the lists' generic hiding rules. At most 20,000 elements are read.
 */
export const COLLECT_DOM_TOKENS = `(() => {
  const limit = ${String(MAX_DOM_TOKENS)}, longest = ${String(MAX_TOKEN_LENGTH)}
  const classes = new Set(), ids = new Set(), hrefs = new Set()
  const add = (set, value) => {
    if (typeof value === 'string' && value !== '' && value.length <= longest && set.size < limit) set.add(value)
  }
  const elements = document.querySelectorAll('[id],[class],a[href]')
  for (let i = 0; i < elements.length && i < 20000; i += 1) {
    const element = elements[i]
    add(ids, element.id)
    for (const name of element.classList) add(classes, name)
    if (element.localName === 'a') add(hrefs, element.getAttribute('href'))
  }
  return { classes: [...classes], ids: [...ids], hrefs: [...hrefs] }
})()`

export interface DomTokens {
  readonly classes: string[]
  readonly ids: string[]
  readonly hrefs: string[]
}

/** The collector's answer, checked (the page shares the DOM it reads). */
export function parseDomTokens(value: unknown): DomTokens | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const list = (key: string): string[] | null => {
    const items = record[key]
    if (!Array.isArray(items) || items.length > MAX_DOM_TOKENS) return null
    const strings = items.filter(
      (item): item is string => typeof item === 'string' && item.length <= MAX_TOKEN_LENGTH,
    )
    return strings.length === items.length ? strings : null
  }
  const classes = list('classes')
  const ids = list('ids')
  const hrefs = list('hrefs')
  if (classes === null || ids === null || hrefs === null) return null
  return { classes, ids, hrefs }
}

/** Selectors per CSS rule (Chromium handles very long selector lists badly). */
const SELECTORS_PER_RULE = 1024

/**
 * `selectors { display: none !important; }`, built here from selectors that pass
 * `isSafeSelector` (D-098): whatever a list or the engine holds, nothing else can come out.
 * Unsafe selectors are skipped.
 */
export function hidingCss(selectors: Iterable<string>): string {
  const safe = [...new Set(selectors)].filter(isSafeSelector)
  const rules: string[] = []
  for (let i = 0; i < safe.length; i += SELECTORS_PER_RULE) {
    rules.push(`${safe.slice(i, i + SELECTORS_PER_RULE).join(',\n')} ${HIDING_DECLARATION}`)
  }
  return rules.join('\n')
}

/** Plain element hiding (what `hidingCss` may use); anything else is ignored. */
const isPlainHiding = (filter: CosmeticFilter) => !filter.isUnhide() && isSafeCosmeticFilter(filter)

/** Per engine: the generic hiding rules no exception can undo (the lists' "base" rules). */
const baseSelectorsOf = new WeakMap<FiltersEngine, readonly string[]>()

/** The generic rules for every page, as the engine's own base stylesheet chooses them. */
function baseSelectors(engine: FiltersEngine): readonly string[] {
  const cached = baseSelectorsOf.get(engine)
  if (cached !== undefined) return cached
  const undoable = new Set(
    engine.cosmetics.unhideIndex.getFilters().map((filter) => filter.getSelector()),
  )
  const selectors = engine.cosmetics.genericRules
    .getFilters()
    .filter(
      (filter) =>
        isPlainHiding(filter) &&
        !filter.hasHostnameConstraint() &&
        !undoable.has(filter.getSelector()),
    )
    .map((filter) => filter.getSelector())
  baseSelectorsOf.set(engine, selectors)
  return selectors
}

/**
 * The element hiding CSS for a page (D-098): hiding rules only, never custom styles or
 * scriptlets, with Dainamo's own declaration. `tokens` adds the generic rules whose class,
 * id or link target the page has; without them, the site's own rules and the generic rules
 * that apply to every page.
 */
export function cosmeticCss(
  engine: FiltersEngine,
  pageUrl: string,
  tokens: DomTokens | null,
  includeSiteRules: boolean,
): string {
  const { hostname, domain } = Request.fromRawDetails({ url: pageUrl, type: 'main_frame' })
  const { matches, allowGenericHides } = engine.matchCosmeticFilters({
    url: pageUrl,
    hostname,
    domain,
    ...(tokens !== null && tokens),
    getInjectionRules: false,
    getExtendedRules: false,
    getRulesFromHostname: includeSiteRules,
    getRulesFromDOM: tokens !== null,
  })
  const selectors: string[] = []
  if (includeSiteRules && allowGenericHides) selectors.push(...baseSelectors(engine))
  for (const { filter, exception } of matches) {
    if (filter !== undefined && exception === undefined && isPlainHiding(filter)) {
      selectors.push(filter.getSelector())
    }
  }
  return hidingCss(selectors)
}

export interface AdBlockerDeps {
  readonly engine: () => FiltersEngine | null
  /** While the first engine load is running: requests wait for it. Null once loaded. */
  readonly loading: () => Promise<void> | null
  readonly enabled: () => boolean
  readonly isAllowed: (kind: AdblockKind, site: string) => boolean
  /** Whether the user asked tab contents `contentsId` to download `url` (Save Image). */
  readonly isUserDownload?: (contentsId: number, url: string) => boolean
  /** A tab's blocked count changed or was reset (sent at most every `notifyMs`). */
  readonly onCountChanged: (contentsId: number) => void
  readonly log: Logger
  readonly notifyMs?: number
}

/** One browsing session's part of the blocker, called by its request gate. */
export interface SessionBlocker {
  /** Decides a request; `done(true)` blocks it. May wait for the engine's first load. */
  check(request: BlockableRequest, done: (block: boolean) => void): void
  /**
   * A response's headers arrived (the request gate's `onHeadersReceived`). A tab's
   * top-level response that is not a redirect is the next page about to commit: blocks
   * from then on count for that page (D-099).
   */
  responseStarted(response: BlockedCountResponse): void
}

/** What the blocker reads of Electron's `onHeadersReceived` details. */
export interface BlockedCountResponse {
  readonly resourceType: string
  readonly statusCode: number
  readonly webContents?: BlockerContents
}

export interface AdBlocker {
  forSession(kind: AdblockKind): SessionBlocker
  /** Requests blocked on the tab's current page. */
  blockedCount(contentsId: number): number
  dispose(): void
}

interface Tracked {
  /** Blocked on the committed page. */
  blocked: number
  /**
   * Blocked since the next page's response arrived, before it commits (null: no page is
   * about to commit). Its subresources can be requested before main hears of the commit.
   */
  pending: number | null
  timer: ReturnType<typeof setTimeout> | null
  readonly stop: () => void
}

/**
 * Blocks what the lists name in tabs' sessions, counts it per tab (reset when the tab's page
 * changes) and hides the lists' elements on its pages with CSS (D-095, D-098).
 */
export function createAdBlocker(deps: AdBlockerDeps): AdBlocker {
  const { log } = deps
  const notifyMs = deps.notifyMs ?? 150
  const tracked = new Map<number, Tracked>()
  const loggedFailures = new Set<string>()
  let disposed = false

  const logOnce = (what: string, context: Record<string, unknown>) => {
    if (loggedFailures.has(what)) return
    loggedFailures.add(what)
    log.error(what, context)
  }

  const notifyNow = (contentsId: number) => {
    try {
      deps.onCountChanged(contentsId)
    } catch (error) {
      logOnce('could not report a blocked count', { error })
    }
  }

  const hideElements = (contents: BlockerContents, kind: AdblockKind, pass: 'ready' | 'loaded') => {
    if (contents.isDestroyed()) return
    const pageUrl = contents.getURL()
    const engine = deps.engine()
    if (engine === null || !/^https?:\/\//i.test(pageUrl) || !deps.enabled()) return
    const site = adblockSiteOf(pageUrl)
    if (site === null || deps.isAllowed(kind, site)) return
    const insert = (css: string) => {
      if (css === '' || contents.isDestroyed() || contents.getURL() !== pageUrl) return
      contents.insertCSS(css, { cssOrigin: 'user' }).catch((error: unknown) => {
        // The page went away while its styles were sent.
        log.debug('could not add element hiding styles', { error })
      })
    }
    try {
      if (pass === 'ready') insert(cosmeticCss(engine, pageUrl, null, true))
    } catch (error) {
      logOnce('element hiding failed', { error })
      return
    }
    contents
      .executeJavaScriptInIsolatedWorld(COSMETIC_WORLD_ID, [{ code: COLLECT_DOM_TOKENS }])
      .then((answer) => {
        const tokens = parseDomTokens(answer)
        if (tokens === null) return
        const current = deps.engine()
        if (current === null || contents.isDestroyed() || contents.getURL() !== pageUrl) return
        insert(cosmeticCss(current, pageUrl, tokens, false))
      })
      .catch((error: unknown) => {
        // The page navigated or closed meanwhile, or blocks nothing we can read.
        log.debug('could not read the page for generic hiding rules', { error })
      })
  }

  const track = (contents: BlockerContents, kind: AdblockKind): Tracked => {
    const existing = tracked.get(contents.id)
    if (existing !== undefined) return existing
    // A new page committed: its count is what was blocked since its response arrived.
    const committed = () => {
      const state = tracked.get(contents.id)
      if (state === undefined) return
      if (state.timer !== null) clearTimeout(state.timer)
      state.timer = null
      state.blocked = state.pending ?? 0
      state.pending = null
      notifyNow(contents.id)
    }
    // Loading stopped without that commit (a download, 204, an error, a stop): the blocks
    // came from the page still shown.
    const stopped = () => {
      const state = tracked.get(contents.id)
      if (state?.pending == null) return
      state.blocked += state.pending
      state.pending = null
      notifyNow(contents.id)
    }
    const ready = () => {
      hideElements(contents, kind, 'ready')
    }
    const loaded = () => {
      hideElements(contents, kind, 'loaded')
    }
    const destroyed = () => {
      tracked.get(contents.id)?.stop()
    }
    contents.on('did-navigate', committed)
    contents.on('did-stop-loading', stopped)
    contents.on('dom-ready', ready)
    contents.on('did-finish-load', loaded)
    contents.on('destroyed', destroyed)
    const state: Tracked = {
      blocked: 0,
      pending: null,
      timer: null,
      stop: () => {
        if (state.timer !== null) clearTimeout(state.timer)
        tracked.delete(contents.id)
        contents.off('did-navigate', committed)
        contents.off('did-stop-loading', stopped)
        contents.off('dom-ready', ready)
        contents.off('did-finish-load', loaded)
        contents.off('destroyed', destroyed)
      },
    }
    tracked.set(contents.id, state)
    return state
  }

  const counted = (contents: BlockerContents) => {
    const state = tracked.get(contents.id)
    if (state === undefined) return
    if (state.pending !== null) {
      state.pending += 1
      return
    }
    state.blocked += 1
    if (state.timer !== null) return
    state.timer = setTimeout(() => {
      state.timer = null
      notifyNow(contents.id)
    }, notifyMs)
  }

  const forSession = (kind: AdblockKind): SessionBlocker => ({
    check(request, done) {
      const contents = request.webContents
      if (!disposed && contents !== undefined && !contents.isDestroyed()) track(contents, kind)
      const decide = () => {
        let verdict: BlockVerdict
        try {
          verdict = decideRequest(request, {
            engine: deps.engine(),
            enabled: deps.enabled(),
            isAllowed: (site) => deps.isAllowed(kind, site),
            isUserDownload: (url) =>
              contents !== undefined && deps.isUserDownload?.(contents.id, url) === true,
          })
        } catch (error) {
          // Blocking is not a security boundary: a failure lets the request through.
          logOnce('ad blocking failed; requests are let through', { error })
          verdict = { block: false }
        }
        if (verdict.block && contents !== undefined && !contents.isDestroyed()) counted(contents)
        done(verdict.block)
      }
      const loading = deps.loading()
      if (loading === null || request.resourceType === 'mainFrame') decide()
      else void loading.then(decide)
    },
    responseStarted({ resourceType, statusCode, webContents: contents }) {
      if (resourceType !== 'mainFrame' || (statusCode >= 300 && statusCode < 400)) return
      if (disposed || contents === undefined || contents.isDestroyed()) return
      const state = track(contents, kind)
      // A second response before a commit (the first page never committed): start again.
      if (state.pending !== null) state.blocked += state.pending
      state.pending = 0
    },
  })

  return {
    forSession,
    blockedCount: (contentsId) => tracked.get(contentsId)?.blocked ?? 0,
    dispose() {
      disposed = true
      for (const state of [...tracked.values()]) state.stop()
    },
  }
}
