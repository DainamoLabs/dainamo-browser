import type {
  ActiveShare,
  CapturedTab,
  ScreenSharePicker,
  ScreenShareState,
} from '@shared/ipc/contract'
import { SCREEN_SHARE_LIMITS, type ScreenAccess, type ShareSourceKind } from '@shared/screen-share'
import { originOf } from '@shared/url-origin'
import type { Logger } from '../logging'
import {
  desktopRows,
  tabRows,
  type DesktopSource,
  type OfferedSource,
  type SourceRows,
  type TabSource,
  type WindowExclusion,
} from './capture-sources'
import { checkGrant, evaluateShareRequest, type ShareDenyReason } from './share-policy'

/**
 * Screen sharing (D18, D-155 to D-159). A page's `getDisplayMedia()` reaches main twice:
 *
 * 1. as a `display-capture` permission request (`request`). Main checks who asks (D-156),
 *    shows the window's picker and holds the request until the user chooses or cancels. Cancel
 *    refuses the permission, so the page gets `NotAllowedError`, as in Chrome.
 * 2. after main grants the permission, Electron calls the session's display-media handler
 *    (`handleDisplayMedia`) synchronously, inside the grant. Main answers it at once with
 *    the source the user chose, armed just before granting.
 *
 * A legacy `getUserMedia({ chromeMediaSource: 'desktop' })` call makes the same permission
 * request but never reaches the display-media handler: Electron would capture what the page
 * named. Main sees that no handler call came during the grant and stops the page's renderer
 * at once, before a frame can reach it (D-156).
 *
 * That detection relies on Electron calling the display-media handler synchronously inside
 * `callback(true)` (Electron 45, probed). Should a later Electron call it asynchronously,
 * every grant would look legacy and its page would be stopped: safe, but sharing would break,
 * and the e2e tests would show it.
 *
 * Nothing is remembered: each call asks again (D-157). While a tab shares, its window shows
 * an indicator, and a shared tab shows whom it is shared with; Stop reloads the sharing page,
 * which ends every capture the page holds. A shared tab that leaves its site ends the share
 * the same way (D-158).
 */

/** A tab, as screen sharing needs it (structurally `Tab`). */
export interface SharingTab {
  readonly id: number
  /** Which document the tab shows: changes with each main-frame cross-document commit. */
  readonly document: number
  /** Its window shows it and no "Leave site?" dialog about it is up (D-081). */
  readonly mayGoFullscreen: boolean
  /** The page was granted capture: its tab may be in a call (D-066). */
  noteCaptureGranted(): void
}

/** Where a tab is: its window's browser UI, the window's kind and focus. */
export interface TabPlace {
  readonly uiId: number
  readonly isPrivate: boolean
  readonly focused: boolean
}

/** Electron's `getSources`, the OS permission and System Settings, as main uses them. */
export interface DesktopCapture {
  /**
   * Whether screens and windows can be listed: `granted`, `ask` (macOS has not asked yet:
   * listing makes it ask) or `needed` (macOS Screen Recording is off).
   */
  access(): 'granted' | 'ask' | 'needed'
  list(): Promise<readonly DesktopSource[]>
  /** Dainamo's windows never offered (its private windows), read after each listing. */
  excludedWindows(): WindowExclusion
  /** Opens the OS settings where screen recording is allowed (macOS), if there are any. */
  readonly openSystemSettings?: () => void
}

/** Electron's display-media request, the parts used. */
export interface DisplayMediaRequest<Frame> {
  readonly frame: Frame | null
  readonly securityOrigin: string
  readonly videoRequested: boolean
  readonly audioRequested: boolean
  readonly userGesture: boolean
}

/** What answers a display-media request (Electron's `Streams`). */
export interface ShareStreams<Frame> {
  readonly video: { readonly id: string; readonly name: string } | Frame
  readonly audio?: Frame
}

/** Events of a tab's webContents that end a picker or a share. */
export interface ContentsWatch {
  /** A main-frame cross-document navigation started (the picker's page is leaving). */
  readonly navigating: () => void
  /** A main-frame cross-document navigation committed, to `url`. */
  readonly navigated: (url: string) => void
  /** The renderer went away (`false`) or the webContents was destroyed (`true`). */
  readonly gone: (destroyed: boolean) => void
}

export interface ScreenSharingDeps<Frame> {
  readonly tabOf: (contentsId: number) => SharingTab | undefined
  readonly placeOf: (contentsId: number) => TabPlace | undefined
  /** The tabs `contentsId`'s page may share: its session's other http(s) pages, its own window's first. */
  readonly shareableTabs: (contentsId: number) => readonly TabSource[]
  readonly desktop: DesktopCapture
  /** Whether the page's main frame has transient user activation now (D-156). */
  readonly hasUserActivation: (contentsId: number) => Promise<boolean>
  /** A tab's main frame, to capture it; undefined if it is gone. */
  readonly mainFrameOf: (contentsId: number) => Frame | undefined
  /** The webContents a frame belongs to; undefined if it is gone. */
  readonly contentsIdOfFrame: (frame: Frame) => number | undefined
  readonly frameUrl: (frame: Frame) => string
  /** The frame's origin (`"null"` when opaque, e.g. a sandboxed frame). */
  readonly frameOrigin: (frame: Frame) => string
  /**
   * Reloads a sharing tab's page as the user's "Leave" (Stop sharing, D-158): its
   * `beforeunload` cannot keep it, so the page and its captures end.
   */
  readonly reload: (contentsId: number) => void
  /** Ends a renderer that made a legacy desktop capture request (D-156). */
  readonly stopRenderer: (contentsId: number) => void
  readonly watch: (contentsId: number, watch: ContentsWatch) => () => void
  readonly emit: (uiId: number, state: ScreenShareState) => void
  /** Gives a window's browser UI the keyboard focus (the picker's Cancel takes it). */
  readonly focusUi?: (uiId: number) => void
  readonly log: Logger
  /** For private windows' requests and shares: no addresses (D-051). */
  readonly privateLog: Logger
  readonly now?: () => number
  readonly timers?: {
    setTimeout(callback: () => void, ms: number): unknown
    clearTimeout(handle: unknown): void
  }
}

/** A refused `choose` (a source the picker did not offer): the IPC handler rejects it. */
export class ShareRejection extends Error {}

interface PendingRequest {
  readonly id: number
  readonly uiId: number
  readonly contentsId: number
  readonly tabId: number
  readonly document: number
  readonly origin: string
  readonly audioRequested: boolean
  readonly log: Logger
  /** `checking`: the user gesture is being read; the picker is not shown yet. */
  status: 'checking' | 'shown'
  loading: boolean
  screenAccess: ScreenAccess
  tabs: SourceRows
  desktop: SourceRows
  readonly callback: (granted: boolean) => void
  timer: unknown
  unwatch: () => void
}

interface Armed {
  readonly contentsId: number
  readonly origin: string
  readonly source: OfferedSource
  readonly audio: boolean
  readonly log: Logger
  called: boolean
  granted: boolean
}

/** A shared tab: the site it showed when shared, followed until the share ends (D-158). */
interface CapturedTabState {
  readonly contentsId: number
  readonly origin: string | null
  unwatch: () => void
}

interface Share {
  readonly origin: string
  readonly kind: ShareSourceKind
  readonly name: string
  /** For a tab share: the tab captured, until it closes. */
  captured: CapturedTabState | null
}

interface SharingTabState {
  readonly document: number
  readonly log: Logger
  shares: Share[]
  unwatch: () => void
}

export type ChooseOutcome = 'shared' | 'gone'

export interface ScreenSharing<Frame> {
  /** A `display-capture` permission request (the session's permission handler). */
  request(
    contentsId: number,
    details: {
      readonly requestingUrl?: string
      readonly securityOrigin?: string
      readonly mediaTypes?: readonly string[]
    },
    topUrl: string,
    callback: (granted: boolean) => void,
  ): void
  /** The session's display-media request handler. */
  handleDisplayMedia(
    request: DisplayMediaRequest<Frame>,
    callback: (streams: ShareStreams<Frame> | null) => void,
  ): void
  state(uiId: number): ScreenShareState
  /** The user chose row `sourceId` of request `requestId` in window `uiId`'s picker. */
  choose(uiId: number, requestId: number, sourceId: string, audio: boolean): ChooseOutcome
  cancel(uiId: number, requestId: number): void
  /**
   * Stop sharing, for tab `tabId` of window `uiId`: reloads its page if it shares, and the
   * pages that share it if it is shared.
   */
  stop(uiId: number, tabId: number): void
  openSystemSettings(uiId: number, requestId: number): void
  /** A window's tabs changed (moved, switched, closed, navigated): pickers and shares follow. */
  tabsChanged(): void
  windowClosed(uiId: number): void
  dispose(): void
}

const defaultTimers = {
  setTimeout: (callback: () => void, ms: number): unknown => setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => {
    clearTimeout(handle as NodeJS.Timeout)
  },
}

let nextRequestId = 1

export function createScreenSharing<Frame>(deps: ScreenSharingDeps<Frame>): ScreenSharing<Frame> {
  const now = deps.now ?? Date.now
  const timers = deps.timers ?? defaultTimers
  /** At most one request per window, from the permission request until it is answered. */
  const pending = new Map<number, PendingRequest>()
  /** Tabs sharing something, by webContents id. */
  const sharing = new Map<number, SharingTabState>()
  /** Pages refused or cancelled a moment ago, by webContents id: until when. */
  const cooldowns = new Map<number, number>()
  /** Tabs whose page was stopped for a legacy capture request (by webContents id): its document. */
  const stopped = new Map<number, number>()
  /** The choice being granted: set only while main grants a permission (D-156). */
  let armed: Armed | null = null
  /** What each window was last sent, to send only changes. */
  const sent = new Map<number, string>()
  let disposed = false

  const logOf = (isPrivate: boolean) => (isPrivate ? deps.privateLog : deps.log)

  // ---------------------------------------------------------------------------------------
  // What each window shows

  const pickerOf = (request: PendingRequest): ScreenSharePicker => ({
    requestId: request.id,
    tabId: request.tabId,
    origin: request.origin,
    audioRequested: request.audioRequested,
    loading: request.loading,
    screenAccess: request.screenAccess,
    canOpenSystemSettings:
      request.screenAccess === 'needed' && deps.desktop.openSystemSettings !== undefined,
    sources: [...request.desktop.rows, ...request.tabs.rows],
  })

  const stateOf = (uiId: number): ScreenShareState => {
    const request = pending.get(uiId)
    const shares: ActiveShare[] = []
    for (const [contentsId, entry] of sharing) {
      const place = deps.placeOf(contentsId)
      const tab = deps.tabOf(contentsId)
      const latest = entry.shares.at(-1)
      if (place?.uiId !== uiId || tab === undefined || latest === undefined) continue
      shares.push({ tabId: tab.id, origin: latest.origin, kind: latest.kind, name: latest.name })
    }
    const captured: CapturedTab[] = []
    for (const entry of sharing.values()) {
      for (const share of entry.shares) {
        const target = share.captured
        if (target === null || deps.placeOf(target.contentsId)?.uiId !== uiId) continue
        const tab = deps.tabOf(target.contentsId)
        if (tab === undefined) continue
        const index = captured.findIndex((candidate) => candidate.tabId === tab.id)
        if (index !== -1) captured.splice(index, 1)
        captured.push({ tabId: tab.id, origin: share.origin })
      }
    }
    const stoppedTabs: number[] = []
    for (const contentsId of stopped.keys()) {
      const tab = deps.tabOf(contentsId)
      if (tab !== undefined && deps.placeOf(contentsId)?.uiId === uiId) stoppedTabs.push(tab.id)
    }
    return {
      picker: request?.status === 'shown' ? pickerOf(request) : null,
      shares,
      captured,
      stopped: stoppedTabs,
    }
  }

  /** Sends every window whose state changed its new state. */
  const publish = () => {
    if (disposed) return
    const windows = new Set<number>(sent.keys())
    for (const uiId of pending.keys()) windows.add(uiId)
    const placed = [
      ...sharing.keys(),
      ...[...sharing.values()].flatMap((entry) =>
        entry.shares.flatMap((share) => share.captured?.contentsId ?? []),
      ),
      ...stopped.keys(),
    ]
    for (const contentsId of placed) {
      const place = deps.placeOf(contentsId)
      if (place !== undefined) windows.add(place.uiId)
    }
    for (const uiId of windows) {
      const state = stateOf(uiId)
      const text = JSON.stringify(state)
      if (sent.get(uiId) === text) continue
      const empty =
        state.picker === null &&
        state.shares.length === 0 &&
        state.captured.length === 0 &&
        state.stopped.length === 0
      if (empty) sent.delete(uiId)
      else sent.set(uiId, text)
      deps.emit(uiId, state)
    }
  }

  // ---------------------------------------------------------------------------------------
  // Requests

  const settle = (request: PendingRequest, granted: false, why: string) => {
    if (pending.get(request.uiId) !== request) return
    pending.delete(request.uiId)
    timers.clearTimeout(request.timer)
    request.unwatch()
    request.log.info('screen sharing request ended', { outcome: why })
    if (why === 'cancelled' || why === 'timed-out') {
      for (const [contentsId, until] of cooldowns) {
        if (until <= now()) cooldowns.delete(contentsId)
      }
      cooldowns.set(request.contentsId, now() + SCREEN_SHARE_LIMITS.cancelCooldownMs)
    }
    try {
      request.callback(granted)
    } catch (error) {
      request.log.error('could not refuse a screen sharing request', { error })
    }
    publish()
  }

  const coolingDown = (contentsId: number) => {
    const until = cooldowns.get(contentsId)
    if (until === undefined) return false
    if (until > now()) return true
    cooldowns.delete(contentsId)
    return false
  }

  /** Whether the request's page is still the one the picker is for. */
  const stillCurrent = (request: PendingRequest): boolean => {
    const tab = deps.tabOf(request.contentsId)
    return (
      tab?.document === request.document &&
      tab.mayGoFullscreen &&
      deps.placeOf(request.contentsId)?.uiId === request.uiId
    )
  }

  const listDesktop = (request: PendingRequest) => {
    const access = deps.desktop.access()
    if (access === 'needed') {
      request.screenAccess = 'needed'
      return
    }
    request.screenAccess = access === 'granted' ? 'granted' : 'needed'
    request.loading = access === 'granted'
    deps.desktop.list().then(
      (sources) => {
        // macOS asks the user on the first listing; what it lists before then cannot be
        // captured, so nothing is offered until the app has the permission.
        if (access !== 'granted' || pending.get(request.uiId) !== request) return
        // Read now, not before listing: a private window opened meanwhile is left out too.
        request.desktop = desktopRows(sources, deps.desktop.excludedWindows())
        request.loading = false
        publish()
      },
      (error: unknown) => {
        request.log.warn('could not list screens and windows', { error })
        if (pending.get(request.uiId) !== request) return
        request.screenAccess = 'unavailable'
        request.loading = false
        publish()
      },
    )
  }

  const show = (request: PendingRequest) => {
    request.status = 'shown'
    request.tabs = tabRows(deps.shareableTabs(request.contentsId))
    listDesktop(request)
    request.timer = timers.setTimeout(() => {
      settle(request, false, 'timed-out')
    }, SCREEN_SHARE_LIMITS.pickerTimeoutMs)
    request.log.info('screen sharing picker shown', {
      tabs: request.tabs.rows.length,
      screenAccess: request.screenAccess,
    })
    publish()
    deps.focusUi?.(request.uiId)
  }

  const deny = (log: Logger, callback: (granted: boolean) => void, reason: ShareDenyReason) => {
    log.info('refused a screen sharing request', { reason })
    callback(false)
  }

  // ---------------------------------------------------------------------------------------
  // Shares

  const endShares = (contentsId: number, why: string) => {
    const entry = sharing.get(contentsId)
    if (entry === undefined) return
    sharing.delete(contentsId)
    entry.unwatch()
    for (const share of entry.shares) share.captured?.unwatch()
    entry.log.info('screen sharing ended', { reason: why, shares: entry.shares.length })
    publish()
  }

  const addShare = (contentsId: number, tab: SharingTab, share: Share, log: Logger) => {
    let entry = sharing.get(contentsId)
    if (entry !== undefined && entry.document !== tab.document) {
      endShares(contentsId, 'navigated')
      entry = undefined
    }
    if (entry === undefined) {
      const created: SharingTabState = {
        document: tab.document,
        log,
        shares: [],
        unwatch: () => undefined,
      }
      created.unwatch = deps.watch(contentsId, {
        navigating: () => undefined,
        navigated: () => {
          endShares(contentsId, 'navigated')
        },
        gone: () => {
          endShares(contentsId, 'tab-gone')
        },
      })
      sharing.set(contentsId, created)
      entry = created
    }
    const kept = [...entry.shares, share]
    for (const dropped of kept.splice(0, kept.length - SCREEN_SHARE_LIMITS.maxSharesPerTab)) {
      dropped.captured?.unwatch()
    }
    entry.shares = kept
    publish()
  }

  /** Stop sharing for a page that shares: reloaded as the user's Leave (D-158). */
  const stopSharer = (contentsId: number, why: string) => {
    const entry = sharing.get(contentsId)
    if (entry === undefined) return
    entry.log.info('stopping screen sharing: reloading the page', { reason: why })
    deps.reload(contentsId)
  }

  /**
   * Follows a shared tab (D-158). Electron captures the whole webContents, across its
   * navigations: if the shared tab leaves the site it showed when shared (a page the sharing
   * site opened could go to the user's mail), the share ends, as Stop does. Within the same
   * site it goes on, as when presenting a slide deck. A closed tab is no longer marked; a
   * crashed one is, since its reload would be captured again.
   */
  const followCaptured = (sharer: number, captured: number, log: Logger): CapturedTabState => {
    const frame = deps.mainFrameOf(captured)
    const state: CapturedTabState = {
      contentsId: captured,
      origin: frame === undefined ? null : originOf(deps.frameUrl(frame)),
      unwatch: () => undefined,
    }
    state.unwatch = deps.watch(captured, {
      navigating: () => undefined,
      navigated: (url) => {
        if (state.origin !== null && originOf(url) === state.origin) return
        log.info('the shared tab left its site')
        stopSharer(sharer, 'shared-tab-left-site')
      },
      gone: (destroyed) => {
        if (!destroyed) return
        state.unwatch()
        for (const share of sharing.get(sharer)?.shares ?? []) {
          if (share.captured === state) share.captured = null
        }
        publish()
      },
    })
    return state
  }

  const streamsFor = (source: OfferedSource, audio: boolean): ShareStreams<Frame> | null => {
    if (source.kind !== 'tab') return { video: { id: source.desktopId, name: source.name } }
    const frame = deps.mainFrameOf(source.contentsId)
    if (frame === undefined) return null
    return audio ? { video: frame, audio: frame } : { video: frame }
  }

  return {
    request(contentsId, details, topUrl, callback) {
      const tab = deps.tabOf(contentsId)
      const place = deps.placeOf(contentsId)
      const log = logOf(place?.isPrivate ?? false)
      if (disposed) {
        deny(log, callback, 'not-a-tab')
        return
      }
      const verdict = evaluateShareRequest({
        isTab: tab !== undefined && place !== undefined,
        topUrl,
        requestingUrl: details.requestingUrl ?? '',
        requestingOrigin: details.securityOrigin,
        tabShown: tab?.mayGoFullscreen ?? false,
        windowFocused: place?.focused ?? false,
        pickerOpen: place !== undefined && pending.has(place.uiId),
        coolingDown: coolingDown(contentsId),
      })
      if (verdict.kind === 'deny' || tab === undefined || place === undefined) {
        deny(log, callback, verdict.kind === 'deny' ? verdict.reason : 'not-a-tab')
        return
      }
      const empty: SourceRows = { rows: [], offered: new Map() }
      const request: PendingRequest = {
        id: nextRequestId++,
        uiId: place.uiId,
        contentsId,
        tabId: tab.id,
        document: tab.document,
        origin: verdict.origin,
        audioRequested: details.mediaTypes?.includes('audio') ?? false,
        log,
        status: 'checking',
        loading: false,
        screenAccess: 'granted',
        tabs: empty,
        desktop: empty,
        callback,
        timer: null,
        unwatch: () => undefined,
      }
      pending.set(place.uiId, request)
      request.unwatch = deps.watch(contentsId, {
        navigating: () => {
          settle(request, false, 'navigated')
        },
        navigated: () => {
          settle(request, false, 'navigated')
        },
        gone: () => {
          settle(request, false, 'tab-gone')
        },
      })
      // The picker appears only for a call the user just made: Electron reports the gesture
      // only on the display-media request, after the grant, so it is read from the page
      // first (an isolated world, which page code cannot change) and checked again then.
      deps.hasUserActivation(contentsId).then(
        (active) => {
          if (pending.get(request.uiId) !== request) return
          if (!active) {
            settle(request, false, 'no-user-gesture')
            return
          }
          if (!stillCurrent(request)) {
            settle(request, false, 'tab-changed')
            return
          }
          show(request)
        },
        (error: unknown) => {
          request.log.warn('could not read the page’s user activation', { error })
          settle(request, false, 'no-user-gesture')
        },
      )
    },

    handleDisplayMedia(request, callback) {
      const current = armed
      const contentsId = request.frame === null ? undefined : deps.contentsIdOfFrame(request.frame)
      const log = current?.log ?? deps.log
      if (current !== null) current.called = true
      const reason = checkGrant(
        {
          contentsId,
          frameUrl: request.frame === null ? '' : deps.frameUrl(request.frame),
          frameOrigin: request.frame === null ? '' : deps.frameOrigin(request.frame),
          securityOrigin: request.securityOrigin,
          videoRequested: request.videoRequested,
          userGesture: request.userGesture,
        },
        current,
      )
      const tab = contentsId === undefined ? undefined : deps.tabOf(contentsId)
      const streams =
        reason !== null || current === null
          ? null
          : streamsFor(current.source, current.audio && request.audioRequested)
      if (streams === null || tab === undefined || contentsId === undefined || current === null) {
        log.info('refused a display media request', { reason: reason ?? 'source-gone' })
        callback(null)
        return
      }
      try {
        callback(streams)
      } catch (error) {
        // Electron throws when the shared tab's frame was destroyed meanwhile.
        log.warn('could not hand over the chosen source', { error })
        try {
          callback(null)
        } catch (second) {
          log.error('could not refuse a display media request', { error: second })
        }
        return
      }
      current.granted = true
      tab.noteCaptureGranted()
      const source = current.source
      addShare(
        contentsId,
        tab,
        {
          origin: current.origin,
          kind: source.kind,
          name: source.name,
          captured:
            source.kind === 'tab' ? followCaptured(contentsId, source.contentsId, log) : null,
        },
        log,
      )
      log.info('screen sharing started', { kind: source.kind, audio: streams.audio !== undefined })
    },

    state: stateOf,

    choose(uiId, requestId, sourceId, audio) {
      const request = pending.get(uiId)
      if (request?.id !== requestId || request.status !== 'shown') return 'gone'
      const source = request.desktop.offered.get(sourceId) ?? request.tabs.offered.get(sourceId)
      if (source === undefined) throw new ShareRejection('not a source the picker offered')
      if (!stillCurrent(request)) {
        settle(request, false, 'tab-changed')
        return 'gone'
      }
      // A tab row stands for the page it showed when listed: once the tab shows another, the
      // user did not choose that page.
      if (source.kind === 'tab' && deps.tabOf(source.contentsId)?.document !== source.document) {
        settle(request, false, 'source-changed')
        return 'gone'
      }
      // The request is answered now, whatever happens next: it has one answer.
      pending.delete(uiId)
      timers.clearTimeout(request.timer)
      request.unwatch()
      const choice: Armed = {
        contentsId: request.contentsId,
        origin: request.origin,
        source,
        audio: audio && request.audioRequested && source.kind === 'tab',
        log: request.log,
        called: false,
        granted: false,
      }
      armed = choice
      try {
        request.callback(true)
      } catch (error) {
        request.log.error('could not grant a screen sharing request', { error })
      } finally {
        armed = null
      }
      if (!choice.called) {
        // A legacy desktop capture request: Electron captures what the page named, not what
        // the user chose. The renderer is stopped before the capture can reach it (D-156).
        // This relies on Electron calling the display-media handler synchronously inside
        // `callback(true)` above (Electron 45): an asynchronous call would land here too.
        request.log.warn('stopped a page that made a legacy desktop capture request')
        const stoppedTab = deps.tabOf(request.contentsId)
        if (stoppedTab !== undefined) stopped.set(request.contentsId, stoppedTab.document)
        deps.stopRenderer(request.contentsId)
      }
      publish()
      return choice.granted ? 'shared' : 'gone'
    },

    cancel(uiId, requestId) {
      const request = pending.get(uiId)
      if (request?.id !== requestId) return
      settle(request, false, 'cancelled')
    },

    stop(uiId, tabId) {
      const isTab = (contentsId: number) =>
        deps.placeOf(contentsId)?.uiId === uiId && deps.tabOf(contentsId)?.id === tabId
      for (const [contentsId, entry] of [...sharing]) {
        if (isTab(contentsId)) {
          stopSharer(contentsId, 'stop')
        } else if (
          entry.shares.some((share) => share.captured !== null && isTab(share.captured.contentsId))
        ) {
          stopSharer(contentsId, 'stop-from-shared-tab')
        }
      }
    },

    openSystemSettings(uiId, requestId) {
      const request = pending.get(uiId)
      if (request?.id !== requestId || request.screenAccess !== 'needed') return
      deps.desktop.openSystemSettings?.()
    },

    tabsChanged() {
      for (const request of [...pending.values()]) {
        if (!stillCurrent(request)) settle(request, false, 'tab-changed')
      }
      for (const [contentsId, entry] of [...sharing]) {
        const tab = deps.tabOf(contentsId)
        if (tab === undefined) endShares(contentsId, 'tab-gone')
        else if (tab.document !== entry.document) endShares(contentsId, 'navigated')
      }
      for (const [contentsId, document] of [...stopped]) {
        if (deps.tabOf(contentsId)?.document !== document) stopped.delete(contentsId)
      }
      for (const contentsId of [...cooldowns.keys()]) {
        if (deps.tabOf(contentsId) === undefined) cooldowns.delete(contentsId)
      }
      publish()
    },

    windowClosed(uiId) {
      const request = pending.get(uiId)
      if (request !== undefined) settle(request, false, 'window-closed')
      sent.delete(uiId)
    },

    dispose() {
      for (const request of [...pending.values()]) settle(request, false, 'shutdown')
      for (const contentsId of [...sharing.keys()]) endShares(contentsId, 'shutdown')
      stopped.clear()
      cooldowns.clear()
      disposed = true
    },
  }
}
