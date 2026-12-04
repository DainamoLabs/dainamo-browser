import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenShareState } from '@shared/ipc/contract'
import { SCREEN_SHARE_LIMITS } from '@shared/screen-share'
import { testLogger } from '../storage/testing'
import type { DesktopSource } from './capture-sources'
import {
  createScreenSharing,
  ShareRejection,
  type ContentsWatch,
  type DesktopCapture,
  type DisplayMediaRequest,
  type ScreenSharing,
  type ShareStreams,
  type SharingTab,
  type TabPlace,
} from './screen-sharing'

const SITE = 'https://meet.example'
const UI = 1
const OTHER_UI = 2
/** The meeting's webContents (tab 10) and the slides' (tab 11), both in window UI. */
const MEET = 100
const SLIDES = 101

interface Frame {
  readonly contentsId: number
  readonly url: string
  /** The frame's real origin when it differs from its URL's (a sandboxed frame: "null"). */
  readonly origin?: string
}

interface FakeTab extends SharingTab {
  id: number
  document: number
  mayGoFullscreen: boolean
  noteCaptureGranted: ReturnType<typeof vi.fn<() => void>>
}

let tabs: Map<number, FakeTab>
let places: Map<number, TabPlace>
let activation: boolean
let access: 'granted' | 'ask' | 'needed'
let desktopSources: DesktopSource[]
let listed: number
let watches: Map<number, ContentsWatch[]>
let emitted: Map<number, ScreenShareState>
let reloaded: number[]
let stopped: number[]
let focused: number[]
let clock: number
let timers: { at: number; run: () => void; cancelled: boolean }[]
let log: ReturnType<typeof testLogger>
let privateLog: ReturnType<typeof testLogger>
let sharing: ScreenSharing<Frame>
/** What the display-media handler does when the permission is granted (Electron's call). */
let onGrant: ((granted: boolean) => void) | null

const tab = (id: number): FakeTab => ({
  id,
  document: 1,
  mayGoFullscreen: true,
  noteCaptureGranted: vi.fn<() => void>(),
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const advance = (ms: number) => {
  clock += ms
  for (const timer of timers) {
    if (!timer.cancelled && timer.at <= clock) {
      timer.cancelled = true
      timer.run()
    }
  }
}

beforeEach(() => {
  tabs = new Map([
    [MEET, tab(10)],
    [SLIDES, { ...tab(11), mayGoFullscreen: false }],
  ])
  places = new Map([
    [MEET, { uiId: UI, isPrivate: false, focused: true }],
    [SLIDES, { uiId: UI, isPrivate: false, focused: true }],
  ])
  activation = true
  access = 'granted'
  desktopSources = [
    { id: 'screen:1:0', name: 'Entire Screen', thumbnail: null },
    { id: 'window:9:0', name: 'Notes', thumbnail: null },
  ]
  listed = 0
  watches = new Map()
  emitted = new Map()
  reloaded = []
  stopped = []
  focused = []
  clock = 1_000
  timers = []
  log = testLogger()
  privateLog = testLogger()
  onGrant = null
  const desktop: DesktopCapture = {
    access: () => access,
    list: () => {
      listed += 1
      return Promise.resolve(desktopSources)
    },
    excludedWindows: () => ({ ids: new Set(['13']), unmatched: false }),
    openSystemSettings: vi.fn(),
  }
  sharing = createScreenSharing<Frame>({
    tabOf: (id) => tabs.get(id),
    placeOf: (id) => places.get(id),
    shareableTabs: (id) =>
      id === MEET
        ? [{ contentsId: SLIDES, document: 1, title: 'Slides', url: 'https://docs.example/s' }]
        : [],
    desktop,
    hasUserActivation: () => Promise.resolve(activation),
    mainFrameOf: (id) =>
      tabs.has(id) ? { contentsId: id, url: 'https://docs.example/s' } : undefined,
    contentsIdOfFrame: (frame) => frame.contentsId,
    frameUrl: (frame) => frame.url,
    frameOrigin: (frame) => frame.origin ?? new URL(frame.url).origin,
    reload: (id) => {
      reloaded.push(id)
    },
    stopRenderer: (id) => {
      stopped.push(id)
    },
    watch: (id, watch) => {
      watches.set(id, [...(watches.get(id) ?? []), watch])
      return () => {
        watches.set(
          id,
          (watches.get(id) ?? []).filter((candidate) => candidate !== watch),
        )
      }
    },
    emit: (uiId, state) => {
      emitted.set(uiId, state)
    },
    focusUi: (uiId) => {
      focused.push(uiId)
    },
    log,
    privateLog,
    now: () => clock,
    timers: {
      setTimeout: (run, ms) => {
        const timer = { at: clock + ms, run, cancelled: false }
        timers.push(timer)
        return timer
      },
      clearTimeout: (handle) => {
        if (handle !== null) (handle as { cancelled: boolean }).cancelled = true
      },
    },
  })
})

/** The display-media request Electron makes during the grant, from the meeting's frame. */
const displayRequest = (
  change: Partial<DisplayMediaRequest<Frame>> = {},
): DisplayMediaRequest<Frame> => ({
  frame: { contentsId: MEET, url: `${SITE}/room` },
  securityOrigin: `${SITE}/`,
  videoRequested: true,
  audioRequested: false,
  userGesture: true,
  ...change,
})

/** A getDisplayMedia() call: the permission request, with Electron's follow-up on a grant. */
const ask = (
  options: {
    contentsId?: number
    requestingUrl?: string
    securityOrigin?: string
    mediaTypes?: string[]
    display?: Partial<DisplayMediaRequest<Frame>> | 'legacy'
  } = {},
) => {
  const answers: boolean[] = []
  const streams: (ShareStreams<Frame> | null)[] = []
  sharing.request(
    options.contentsId ?? MEET,
    {
      requestingUrl: options.requestingUrl ?? `${SITE}/room`,
      securityOrigin: options.securityOrigin ?? `${SITE}/`,
      mediaTypes: options.mediaTypes ?? ['video'],
    },
    `${SITE}/room`,
    (granted) => {
      answers.push(granted)
      // Electron calls the display-media handler synchronously inside the grant; a legacy
      // getUserMedia({ chromeMediaSource: 'desktop' }) request never does.
      if (granted && options.display !== 'legacy') {
        sharing.handleDisplayMedia(displayRequest(options.display ?? {}), (answer) => {
          streams.push(answer)
        })
      }
      onGrant?.(granted)
    },
  )
  return { answers, streams }
}

const picker = (uiId = UI) => emitted.get(uiId)?.picker ?? null

const shown = async (options: Parameters<typeof ask>[0] = {}) => {
  const call = ask(options)
  await flush()
  const current = picker()
  if (current === null) throw new Error('no picker')
  return { ...call, picker: current }
}

describe('screen sharing requests', () => {
  it('shows the picker naming the origin, with screens, windows and other tabs', async () => {
    const { picker: shownPicker, answers } = await shown()
    expect(shownPicker).toMatchObject({
      tabId: 10,
      origin: SITE,
      audioRequested: false,
      loading: false,
    })
    expect(shownPicker.sources.map((source) => [source.id, source.name])).toEqual([
      ['screen-1', 'Entire Screen'],
      ['window-1', 'Notes'],
      ['tab-1', 'Slides'],
    ])
    expect(answers).toEqual([])
    expect(focused).toEqual([UI])
    // Only the asking window sees it.
    expect(emitted.get(OTHER_UI)).toBeUndefined()
  })

  it('grants exactly the chosen screen, once, and counts the share', async () => {
    const call = await shown()
    expect(sharing.choose(UI, call.picker.requestId, 'screen-1', true)).toBe('shared')
    expect(call.answers).toEqual([true])
    expect(call.streams).toEqual([{ video: { id: 'screen:1:0', name: 'Entire Screen' } }])
    expect(tabs.get(MEET)?.noteCaptureGranted).toHaveBeenCalledTimes(1)
    expect(emitted.get(UI)).toEqual({
      picker: null,
      shares: [{ tabId: 10, origin: SITE, kind: 'screen', name: 'Entire Screen' }],
      captured: [],
      stopped: [],
    })
    // A request has one answer: a second choice or a cancel changes nothing.
    expect(sharing.choose(UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
    sharing.cancel(UI, call.picker.requestId)
    expect(call.answers).toEqual([true])
  })

  it('shares a tab, with its audio only when the page asked and the user kept it', async () => {
    const withAudio = await shown({ mediaTypes: ['audio', 'video'] })
    expect(withAudio.picker.audioRequested).toBe(true)
    sharing.choose(UI, withAudio.picker.requestId, 'tab-1', true)
    const slides = { contentsId: SLIDES, url: 'https://docs.example/s' }
    // Electron's own audioRequested is false in displayRequest(): no audio is handed over.
    expect(withAudio.streams).toEqual([{ video: slides }])

    const asked = ask({ mediaTypes: ['audio', 'video'], display: { audioRequested: true } })
    await flush()
    const request = picker()
    if (request === null) throw new Error('no picker')
    sharing.choose(UI, request.requestId, 'tab-1', true)
    expect(asked.streams).toEqual([{ video: slides, audio: slides }])

    const unticked = ask({ mediaTypes: ['audio', 'video'], display: { audioRequested: true } })
    await flush()
    const third = picker()
    if (third === null) throw new Error('no picker')
    sharing.choose(UI, third.requestId, 'tab-1', false)
    expect(unticked.streams).toEqual([{ video: slides }])
  })

  it('never shares audio with a screen or a window', async () => {
    const call = await shown({ mediaTypes: ['audio', 'video'], display: { audioRequested: true } })
    sharing.choose(UI, call.picker.requestId, 'window-1', true)
    expect(call.streams).toEqual([{ video: { id: 'window:9:0', name: 'Notes' } }])
  })

  it('refuses a source id the picker did not offer, and keeps the request open', async () => {
    const call = await shown()
    expect(() => sharing.choose(UI, call.picker.requestId, 'screen-9', false)).toThrow(
      ShareRejection,
    )
    expect(() => sharing.choose(UI, call.picker.requestId, 'window:9:0', false)).toThrow(
      ShareRejection,
    )
    expect(call.answers).toEqual([])
    expect(picker()).not.toBeNull()
  })

  it('answers only the window that asked, and only the current request', async () => {
    const call = await shown()
    expect(sharing.choose(OTHER_UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
    expect(sharing.choose(UI, call.picker.requestId + 1, 'screen-1', false)).toBe('gone')
    sharing.cancel(OTHER_UI, call.picker.requestId)
    expect(call.answers).toEqual([])
  })

  it('Cancel refuses (NotAllowedError) and the page waits a moment before asking again', async () => {
    const call = await shown()
    sharing.cancel(UI, call.picker.requestId)
    expect(call.answers).toEqual([false])
    expect(picker()).toBeNull()
    const again = ask()
    await flush()
    expect(again.answers).toEqual([false])
    advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
    const later = ask()
    await flush()
    expect(later.answers).toEqual([])
    expect(picker()).not.toBeNull()
  })

  it('times out', async () => {
    const call = await shown()
    advance(SCREEN_SHARE_LIMITS.pickerTimeoutMs - 1)
    expect(call.answers).toEqual([])
    advance(1)
    expect(call.answers).toEqual([false])
    expect(picker()).toBeNull()
  })

  it('ends when the window closes, the page navigates or goes, or the tab is switched away', async () => {
    const closed = await shown()
    sharing.windowClosed(UI)
    expect(closed.answers).toEqual([false])

    const navigated = await shown()
    for (const watch of watches.get(MEET) ?? []) watch.navigating()
    expect(navigated.answers).toEqual([false])

    const gone = await shown()
    for (const watch of watches.get(MEET) ?? []) watch.gone(false)
    expect(gone.answers).toEqual([false])

    const switched = await shown()
    const meet = tabs.get(MEET)
    if (meet === undefined) throw new Error('no tab')
    meet.mayGoFullscreen = false
    sharing.tabsChanged()
    expect(switched.answers).toEqual([false])
    meet.mayGoFullscreen = true

    // Moved to another window while asking.
    const moved = await shown()
    places.set(MEET, { uiId: OTHER_UI, isPrivate: false, focused: true })
    sharing.tabsChanged()
    expect(moved.answers).toEqual([false])
  })

  it('refuses a choice once the page changed underneath', async () => {
    const call = await shown()
    const meet = tabs.get(MEET)
    if (meet === undefined) throw new Error('no tab')
    meet.document = 2
    expect(sharing.choose(UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
    expect(call.answers).toEqual([false])
    expect(call.streams).toEqual([])
  })

  it('refuses without the picker: no gesture, background tab, unfocused window, busy window', async () => {
    activation = false
    const noGesture = ask()
    await flush()
    expect(noGesture.answers).toEqual([false])
    expect(picker()).toBeNull()
    activation = true

    const background = ask({ contentsId: SLIDES })
    expect(background.answers).toEqual([false])

    places.set(MEET, { uiId: UI, isPrivate: false, focused: false })
    const unfocused = ask()
    expect(unfocused.answers).toEqual([false])
    places.set(MEET, { uiId: UI, isPrivate: false, focused: true })

    const crossOrigin = ask({ requestingUrl: 'https://embed.example/' })
    expect(crossOrigin.answers).toEqual([false])

    const notATab = ask({ contentsId: 999 })
    expect(notATab.answers).toEqual([false])

    const first = await shown()
    const second = ask()
    expect(second.answers).toEqual([false])
    expect(first.answers).toEqual([])
    expect(log.info).toHaveBeenCalledWith('refused a screen sharing request', { reason: 'busy' })
  })

  it('refuses at grant time when Electron reports no gesture, another frame or no video', async () => {
    for (const display of [
      { userGesture: false },
      { frame: { contentsId: SLIDES, url: `${SITE}/x` } },
      { frame: { contentsId: MEET, url: 'https://embed.example/' } },
      { frame: null },
      { videoRequested: false },
    ]) {
      advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
      const call = await shown({ display })
      expect(sharing.choose(UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
      expect(call.answers).toEqual([true])
      expect(call.streams).toEqual([null])
    }
    expect(tabs.get(MEET)?.noteCaptureGranted).not.toHaveBeenCalled()
    expect(emitted.get(UI)?.shares).toEqual([])
    expect(stopped).toEqual([])
  })

  it('refuses a display-media request nobody chose in the picker', () => {
    const streams: unknown[] = []
    sharing.handleDisplayMedia(displayRequest(), (answer) => streams.push(answer))
    expect(streams).toEqual([null])
  })

  it('stops the renderer of a legacy desktop capture request (no display-media call)', async () => {
    const call = await shown({ display: 'legacy' })
    expect(sharing.choose(UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
    expect(call.answers).toEqual([true])
    expect(stopped).toEqual([MEET])
    expect(log.warn).toHaveBeenCalledWith(
      'stopped a page that made a legacy desktop capture request',
    )
    expect(emitted.get(UI)?.shares ?? []).toEqual([])
  })

  it('refuses when the chosen tab closed meanwhile', async () => {
    const call = await shown()
    tabs.delete(SLIDES)
    expect(sharing.choose(UI, call.picker.requestId, 'tab-1', false)).toBe('gone')
    // Refused before granting: the row no longer stands for a page.
    expect(call.answers).toEqual([false])
    expect(call.streams).toEqual([])
  })

  it('explains the missing OS permission and lists nothing; macOS asks on a first listing', async () => {
    access = 'needed'
    const needed = await shown()
    expect(needed.picker).toMatchObject({ screenAccess: 'needed', canOpenSystemSettings: true })
    expect(needed.picker.sources.map((source) => source.kind)).toEqual(['tab'])
    expect(listed).toBe(0)
    sharing.openSystemSettings(UI, needed.picker.requestId)
    sharing.cancel(UI, needed.picker.requestId)

    advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
    access = 'ask'
    const asking = await shown()
    // Listed (so macOS asks), but nothing it lists is offered before the permission.
    expect(listed).toBe(1)
    expect(picker()?.sources.map((source) => source.kind)).toEqual(['tab'])
    expect(asking.picker.screenAccess).toBe('needed')
  })

  it('refuses a sandboxed frame at a same-origin URL (an opaque origin), in both phases', async () => {
    const sandboxed = ask({ securityOrigin: 'null' })
    expect(sandboxed.answers).toEqual([false])
    const missing = ask({ securityOrigin: '' })
    expect(missing.answers).toEqual([false])
    for (const display of [
      { frame: { contentsId: MEET, url: `${SITE}/room`, origin: 'null' } },
      { securityOrigin: 'https://embed.example/' },
    ]) {
      advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
      const call = await shown({ display })
      expect(sharing.choose(UI, call.picker.requestId, 'screen-1', false)).toBe('gone')
      expect(call.streams).toEqual([null])
    }
  })

  it('refuses a tab row whose tab shows another page than when listed', async () => {
    const call = await shown()
    const slides = tabs.get(SLIDES)
    if (slides === undefined) throw new Error('no tab')
    slides.document = 2
    expect(sharing.choose(UI, call.picker.requestId, 'tab-1', false)).toBe('gone')
    expect(call.answers).toEqual([false])
    expect(call.streams).toEqual([])
  })

  it('names a page stopped for a legacy request until the tab shows another page', async () => {
    const call = await shown({ display: 'legacy' })
    sharing.choose(UI, call.picker.requestId, 'screen-1', false)
    expect(emitted.get(UI)?.stopped).toEqual([10])
    const meet = tabs.get(MEET)
    if (meet === undefined) throw new Error('no tab')
    meet.document = 2
    sharing.tabsChanged()
    expect(emitted.get(UI)?.stopped).toEqual([])
  })

  it('forgets the cooldown of a tab that closed', async () => {
    const call = await shown()
    sharing.cancel(UI, call.picker.requestId)
    tabs.delete(MEET)
    sharing.tabsChanged()
    tabs.set(MEET, tab(10))
    const again = await shown()
    expect(again.answers).toEqual([])
  })

  it('logs a private window’s requests through the private logger', async () => {
    places.set(MEET, { uiId: UI, isPrivate: true, focused: true })
    const call = await shown()
    sharing.choose(UI, call.picker.requestId, 'screen-1', false)
    expect(privateLog.info).toHaveBeenCalledWith('screen sharing started', {
      kind: 'screen',
      audio: false,
    })
    expect(log.info).not.toHaveBeenCalledWith('screen sharing started', expect.anything())
  })
})

describe('active shares', () => {
  const startShare = async () => {
    advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
    const call = await shown()
    sharing.choose(UI, call.picker.requestId, 'window-1', false)
    return call
  }

  it('shows the indicator until the page navigates', async () => {
    await startShare()
    expect(emitted.get(UI)?.shares).toHaveLength(1)
    for (const watch of watches.get(MEET) ?? []) watch.navigated(`${SITE}/next`)
    expect(emitted.get(UI)?.shares).toEqual([])
  })

  it('ends when the tab closes or its page changes', async () => {
    await startShare()
    tabs.delete(MEET)
    sharing.tabsChanged()
    expect(emitted.get(UI)).toEqual({ picker: null, shares: [], captured: [], stopped: [] })

    tabs.set(MEET, tab(10))
    await startShare()
    const meet = tabs.get(MEET)
    if (meet === undefined) throw new Error('no tab')
    meet.document = 5
    sharing.tabsChanged()
    expect(emitted.get(UI)?.shares).toEqual([])
  })

  it('Stop reloads the sharing tab of the asking window only', async () => {
    await startShare()
    sharing.stop(OTHER_UI, 10)
    sharing.stop(UI, 11)
    expect(reloaded).toEqual([])
    sharing.stop(UI, 10)
    expect(reloaded).toEqual([MEET])
    // The share ends when the reload commits, not before: the capture lasts until then.
    expect(emitted.get(UI)?.shares).toHaveLength(1)
  })

  const shareSlides = async () => {
    advance(SCREEN_SHARE_LIMITS.cancelCooldownMs)
    const call = await shown()
    expect(sharing.choose(UI, call.picker.requestId, 'tab-1', false)).toBe('shared')
  }
  const slidesWatch = () => watches.get(SLIDES) ?? []

  it('marks the shared tab with the origin that sees it, and Stop there stops the sharer', async () => {
    await shareSlides()
    expect(emitted.get(UI)?.captured).toEqual([{ tabId: 11, origin: SITE }])
    sharing.stop(OTHER_UI, 11)
    expect(reloaded).toEqual([])
    sharing.stop(UI, 11)
    expect(reloaded).toEqual([MEET])
  })

  it('ends the share when the shared tab leaves its site, not within it', async () => {
    await shareSlides()
    for (const watch of slidesWatch()) watch.navigated('https://docs.example/page-2')
    expect(reloaded).toEqual([])
    // A crash keeps the mark: a reload of that tab would be captured again.
    for (const watch of slidesWatch()) watch.gone(false)
    expect(emitted.get(UI)?.captured).toEqual([{ tabId: 11, origin: SITE }])
    for (const watch of slidesWatch()) watch.navigated('https://mail.example/inbox')
    expect(reloaded).toEqual([MEET])
    expect(log.info).toHaveBeenCalledWith('the shared tab left its site')
    // The capture lasts until the sharing page's reload commits: both stay marked till then.
    expect(emitted.get(UI)?.captured).toEqual([{ tabId: 11, origin: SITE }])
    for (const watch of watches.get(MEET) ?? []) watch.navigated(`${SITE}/room`)
    expect(emitted.get(UI)).toMatchObject({ shares: [], captured: [] })
    expect(slidesWatch()).toEqual([])
  })

  it('unmarks a shared tab that closes', async () => {
    await shareSlides()
    tabs.delete(SLIDES)
    for (const watch of slidesWatch()) watch.gone(true)
    expect(emitted.get(UI)?.captured).toEqual([])
    expect(emitted.get(UI)?.shares).toHaveLength(1)
  })

  it('follows a sharing tab moved to another window', async () => {
    await startShare()
    places.set(MEET, { uiId: OTHER_UI, isPrivate: false, focused: true })
    sharing.tabsChanged()
    expect(emitted.get(UI)?.shares).toEqual([])
    expect(emitted.get(OTHER_UI)?.shares).toEqual([
      { tabId: 10, origin: SITE, kind: 'window', name: 'Notes' },
    ])
  })

  it('stops listening and refuses everything after dispose', async () => {
    const call = await shown()
    await startShareAfterDispose(call.picker.requestId)
  })

  const startShareAfterDispose = async (requestId: number) => {
    sharing.dispose()
    expect([...watches.values()].flat()).toEqual([])
    expect(sharing.choose(UI, requestId, 'screen-1', false)).toBe('gone')
    const late = ask()
    await flush()
    expect(late.answers).toEqual([false])
  }
})
