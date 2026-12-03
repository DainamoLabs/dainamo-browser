import type { ChatRequest, ModelProvider, ProviderLocation } from '@core/ai/types'
import {
  cleanChatLabel,
  MAX_ERROR_DETAIL_LENGTH,
  MAX_MODEL_NAME_LENGTH,
  MAX_PROVIDER_NAME_LENGTH,
} from '@shared/chat'
import type { TabOrganizerEdits, TabOrganizerModel, TabOrganizerState } from '@shared/ipc/contract'
import { cleanTabGroupName, type TabGroupColor } from '@shared/tab-groups'
import {
  TAB_ORGANIZER_LIMITS,
  TAB_ORGANIZER_TIMEOUTS,
  type TabOrganizerApplyOutcome,
  type TabOrganizerFailure,
  type TabOrganizerStartOutcome,
} from '@shared/tab-organizer'
import { privateLogger, type Logger } from '../../logging'
import { failureOfThrown } from '../chat/chat-session'
import { modelPlaceOf } from '../model-place'
import type { ModelRegistry, ModelSelection } from '../model-registry-types'
import { needsPageConfirmation } from '../page/page-consent'
import {
  buildOrganizeRequest,
  offeredTabs,
  organizerAddress,
  type OfferedTab,
  type OrganizerTab,
} from './organize-request'
import { parseProposal, type ProposedGroup } from './proposal-parser'

/** What the organizer needs of one browser window (main's own tab state). */
export interface OrganizerWindow {
  readonly isPrivate: boolean
  /** The window's tabs in strip order. */
  tabs(): readonly OrganizerTab[]
  /** Tab `tabId` as it is now, if it is in this window. */
  tab(tabId: number): OrganizerTab | undefined
  /** Puts tabs in a new group (the existing tab-group operation); its id, or null. */
  createGroup(
    tabIds: readonly number[],
    visual: { readonly name: string; readonly color: TabGroupColor },
  ): number | null
}

/** "Don't ask again" for tab lists (D-152), per provider and endpoint origin. */
export interface TabListConsent {
  has(providerId: string, origin: string | null): boolean
  allow(providerId: string, origin: string): Promise<boolean>
}

export interface TabOrganizerTimeouts {
  readonly firstEventMs: number
  readonly idleMs: number
  readonly totalMs: number
}

export interface TabOrganizerDeps {
  readonly registry: Pick<ModelRegistry, 'provider' | 'providers' | 'defaultModel'>
  /** The browser window whose browser UI is `uiId`. */
  readonly window: (uiId: number) => OrganizerWindow | undefined
  /** A provider's endpoint origin now (null when unknown, e.g. a test provider). */
  readonly originOf: (providerId: string) => string | null
  readonly consent: TabListConsent
  /** The window's panel changed: send it to that window's browser UI. */
  readonly emit: (uiId: number, state: TabOrganizerState) => void
  /** Gives the window's browser UI the keyboard focus (the panel opened from a native menu). */
  readonly focus: (uiId: number) => void
  readonly log: Logger
  readonly timeouts?: Partial<TabOrganizerTimeouts>
  /** Suggestions running at once, all windows together. */
  readonly maxRuns?: number
}

/** The renderer sent edits that are not a subset of the proposal (never from a real panel). */
export class OrganizerRejection extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrganizerRejection'
  }
}

export interface TabOrganizer {
  /** "Organize Tabs with AI" in the tab strip's menu: the user's action that may send. */
  organize(uiId: number): void
  /** The window's panel. */
  state(uiId: number): TabOrganizerState
  /** "Send to <provider>" on the remote confirmation; `remember`: "Don't ask again". */
  start(uiId: number, id: number, remember: boolean): TabOrganizerStartOutcome
  /** Closes the panel (stopping a running suggestion) if `id` is its current state. */
  cancel(uiId: number, id: number): void
  /** Applies the user's edits of proposal `id`. Throws `OrganizerRejection` for bad edits. */
  apply(uiId: number, id: number, edits: TabOrganizerEdits): TabOrganizerApplyOutcome
  windowClosed(uiId: number): void
  dispose(): void
}

/** At most this many suggestions run at once, across windows. */
export const MAX_ORGANIZER_RUNS = 2

/**
 * Where a suggestion goes (as D-122): the provider, its endpoint origin, the model's place and
 * the model. Another value of any of them is another destination, which a confirmation did
 * not name.
 */
interface Destination {
  readonly providerId: string
  readonly modelId: string
  readonly origin: string | null
  readonly location: ProviderLocation
  readonly upstream: string | null
  readonly key: string
}

interface Target {
  readonly provider: ModelProvider
  readonly selection: ModelSelection
  readonly destination: Destination
  readonly model: TabOrganizerModel
}

interface Run {
  readonly controller: AbortController
  readonly release: () => void
  readonly timers: ReturnType<typeof setTimeout>[]
  idle: ReturnType<typeof setTimeout> | null
  ended: boolean
}

interface Offer {
  readonly offered: readonly OfferedTab[]
  readonly leftOut: number
}

type Panel =
  | { readonly status: 'idle' }
  | { readonly status: 'no-model'; readonly id: number; readonly hasProviders: boolean }
  | { readonly status: 'too-few'; readonly id: number; readonly count: number }
  | {
      readonly status: 'confirm'
      readonly id: number
      readonly target: Target
      readonly offer: Offer
      /** "Don't ask again" is offered: not in a private window (D-152). */
      readonly canRemember: boolean
    }
  | {
      readonly status: 'working'
      readonly id: number
      readonly model: TabOrganizerModel
      readonly offer: Offer
      readonly run: Run
    }
  | {
      readonly status: 'proposal'
      readonly id: number
      readonly model: TabOrganizerModel
      readonly offered: ReadonlyMap<number, OfferedTab>
      readonly groups: readonly ProposedGroup[]
    }
  | {
      readonly status: 'error'
      readonly id: number
      readonly model: TabOrganizerModel | null
      readonly failure: TabOrganizerFailure
      readonly detail: string
    }
  | {
      readonly status: 'applied'
      readonly id: number
      readonly groups: number
      readonly tabs: number
      readonly skipped: number
    }

type Ending =
  | { readonly kind: 'answer'; readonly text: string }
  | { readonly kind: 'failed'; readonly failure: TabOrganizerFailure; readonly detail?: string }
  | { readonly kind: 'cancelled' }

const IDLE: Panel = { status: 'idle' }

/** Read through a call: the run may have ended while the stream was awaited. */
const hasEnded = (run: Run) => run.ended

/** Ids are unique across windows, so one window's id never matches another's state. */
let nextId = 1

/**
 * AI tab organization (P3-4, D-150 to D-154), one panel per browser window, keyed by its
 * browser UI's webContents id. Electron-free; `setup.ts` wires it to IPC and the windows.
 *
 * Only `organize` (the tab strip menu's item, main's own menu) starts anything. It numbers
 * the window's ungrouped, unpinned tabs, binding each number to the tab's id and webContents,
 * and asks the default model at once if it is local or the user chose "Don't ask again" for
 * its provider (never in a private window); otherwise the panel shows the confirmation and
 * `start` sends exactly what it named. The answer is parsed and validated into a proposal
 * that main keeps; `apply` takes only that proposal's id and a subset of it (the user's
 * edits), and groups only tabs that are still in the window, ungrouped and unpinned, with the
 * webContents they had. Every way a run ends goes through `finish`, once.
 */
export function createTabOrganizer(deps: TabOrganizerDeps): TabOrganizer {
  const timeouts: TabOrganizerTimeouts = { ...TAB_ORGANIZER_TIMEOUTS, ...deps.timeouts }
  const maxRuns = deps.maxRuns ?? MAX_ORGANIZER_RUNS
  const panels = new Map<number, Panel>()
  let runs = 0

  const logFor = (win: OrganizerWindow | undefined) =>
    win?.isPrivate === true ? privateLogger(deps.log) : deps.log

  const acquire = (): (() => void) | null => {
    if (runs >= maxRuns) return null
    runs += 1
    let released = false
    return () => {
      if (released) return
      released = true
      runs -= 1
    }
  }

  const view = (panel: Panel): TabOrganizerState => {
    switch (panel.status) {
      case 'idle':
        return { status: 'idle' }
      case 'no-model':
      case 'too-few':
      case 'applied':
        return panel
      case 'confirm':
        return {
          status: 'confirm',
          id: panel.id,
          model: panel.target.model,
          tabCount: panel.offer.offered.length,
          leftOut: panel.offer.leftOut,
          canRemember: panel.canRemember,
        }
      case 'working':
        return {
          status: 'working',
          id: panel.id,
          model: panel.model,
          tabCount: panel.offer.offered.length,
          leftOut: panel.offer.leftOut,
        }
      case 'proposal': {
        const grouped = panel.groups.reduce((sum, group) => sum + group.numbers.length, 0)
        return {
          status: 'proposal',
          id: panel.id,
          model: panel.model,
          groups: panel.groups.map((group, index) => ({
            index,
            name: group.name,
            color: group.color,
            tabs: group.numbers.flatMap((number) => {
              const tab = panel.offered.get(number)
              return tab === undefined ? [] : [{ number, title: tab.title, address: tab.address }]
            }),
          })),
          ungrouped: Math.max(panel.offered.size - grouped, 0),
        }
      }
      case 'error':
        return {
          status: 'error',
          id: panel.id,
          model: panel.model,
          failure: panel.failure,
          detail: panel.detail,
        }
    }
  }

  const set = (uiId: number, panel: Panel) => {
    if (panel.status === 'idle') panels.delete(uiId)
    else panels.set(uiId, panel)
    deps.emit(uiId, view(panel))
  }

  /** The default model now, with where it goes; null when none is usable. */
  const target = (): Target | null => {
    const selection = deps.registry.defaultModel()
    if (selection === null) return null
    const provider = deps.registry.provider(selection.providerId)
    if (provider === null) return null
    const place = modelPlaceOf(provider, provider.location, selection.modelId)
    const origin = deps.originOf(provider.id)
    return {
      provider,
      selection,
      destination: {
        providerId: provider.id,
        modelId: selection.modelId,
        origin,
        location: place.location,
        upstream: place.upstream,
        key: JSON.stringify([
          provider.id,
          selection.modelId,
          origin,
          place.location,
          place.upstream,
        ]),
      },
      model: {
        providerName:
          cleanChatLabel(provider.displayName, MAX_PROVIDER_NAME_LENGTH) ||
          provider.id.slice(0, 40),
        modelName: cleanChatLabel(selection.modelId, MAX_MODEL_NAME_LENGTH),
        location: place.location,
      },
    }
  }

  /** Ends a run once: timers cleared, its slot released, the provider told to stop. */
  const finish = (uiId: number, run: Run, ending: Ending, offer: Offer) => {
    if (run.ended) return
    run.ended = true
    for (const timer of run.timers) clearTimeout(timer)
    if (run.idle !== null) clearTimeout(run.idle)
    run.release()
    if (ending.kind !== 'answer') run.controller.abort()
    const panel = panels.get(uiId)
    // Cancelled, replaced or closed meanwhile: the panel already shows something else.
    if (panel?.status !== 'working' || panel.run !== run) return
    const log = logFor(deps.window(uiId))
    if (ending.kind === 'cancelled') {
      set(uiId, IDLE)
      return
    }
    if (ending.kind === 'failed') {
      log.warn('a tab suggestion failed', { failure: ending.failure })
      set(uiId, {
        status: 'error',
        id: nextId++,
        model: panel.model,
        failure: ending.failure,
        detail: cleanChatLabel(ending.detail ?? '', MAX_ERROR_DETAIL_LENGTH),
      })
      return
    }
    const numbers = new Set(offer.offered.map((tab) => tab.number))
    const parsed = parseProposal(ending.text, numbers)
    if (!parsed.ok) {
      log.warn('a tab suggestion was not usable', { reason: parsed.reason })
      set(uiId, {
        status: 'error',
        id: nextId++,
        model: panel.model,
        failure: parsed.reason === 'empty' ? 'no-groups' : 'invalid-output',
        detail: '',
      })
      return
    }
    log.info('tab groups suggested', { groups: parsed.groups.length })
    set(uiId, {
      status: 'proposal',
      id: nextId++,
      model: panel.model,
      offered: new Map(offer.offered.map((tab) => [tab.number, tab])),
      groups: parsed.groups,
    })
  }

  const stream = async (
    uiId: number,
    run: Run,
    provider: ModelProvider,
    request: ChatRequest,
    offer: Offer,
  ) => {
    const end = (ending: Ending) => {
      finish(uiId, run, ending, offer)
    }
    const timedOut = () => {
      end({ kind: 'failed', failure: 'timeout' })
    }
    const arm = (ms: number) => {
      if (run.idle !== null) clearTimeout(run.idle)
      run.idle = setTimeout(timedOut, ms)
    }
    run.timers.push(setTimeout(timedOut, timeouts.totalMs))
    // Until the first event the longer first-event timeout applies, then the idle one.
    arm(timeouts.firstEventMs)
    let text = ''
    try {
      for await (const event of provider.chat(request, { signal: run.controller.signal })) {
        if (hasEnded(run)) break
        arm(timeouts.idleMs)
        switch (event.kind) {
          case 'text-delta':
            // Checked before appending, so the text never grows past the cap.
            if (text.length + event.text.length > TAB_ORGANIZER_LIMITS.maxAnswerLength) {
              end({ kind: 'failed', failure: 'too-long' })
            } else {
              text += event.text
            }
            break
          case 'done':
            end({ kind: 'answer', text })
            break
          case 'error':
            end({
              kind: 'failed',
              // A cancellation not asked for here is the provider ending early (D-116).
              failure: event.code === 'cancelled' ? 'interrupted' : event.code,
              detail: event.message,
            })
            break
          case 'tool-call':
          case 'usage':
            break
        }
        if (hasEnded(run)) break
      }
      // A stream that just ends (no done or error) is judged by what it sent.
      end({ kind: 'answer', text })
    } catch (error) {
      if (hasEnded(run)) return
      logFor(deps.window(uiId)).warn('a tab suggestion failed', { error })
      end({ kind: 'failed', failure: failureOfThrown(error) })
    }
  }

  /** Sends the offered tabs to the target: the one place a request starts. */
  const begin = (uiId: number, chosen: Target, offer: Offer): boolean => {
    const release = acquire()
    if (release === null) {
      set(uiId, { status: 'error', id: nextId++, model: chosen.model, failure: 'busy', detail: '' })
      return false
    }
    const run: Run = {
      controller: new AbortController(),
      release,
      timers: [],
      idle: null,
      ended: false,
    }
    set(uiId, { status: 'working', id: nextId++, model: chosen.model, offer, run })
    logFor(deps.window(uiId)).info('asked a model for tab groups', {
      tabs: offer.offered.length,
      location: chosen.destination.location,
    })
    const request = buildOrganizeRequest(chosen.selection.modelId, offer.offered)
    void stream(uiId, run, chosen.provider, request, offer)
    return true
  }

  /** Asks first (remote, D-152) or sends at once (local, or "Don't ask again"). */
  const prepare = (uiId: number, win: OrganizerWindow, chosen: Target, offer: Offer) => {
    const { destination } = chosen
    const ask = needsPageConfirmation({
      location: destination.location,
      isPrivate: win.isPrivate,
      consented: deps.consent.has(destination.providerId, destination.origin),
    })
    if (ask) {
      set(uiId, {
        status: 'confirm',
        id: nextId++,
        target: chosen,
        offer,
        canRemember: !win.isPrivate,
      })
    } else {
      begin(uiId, chosen, offer)
    }
  }

  /** Stops whatever the window's panel was doing (a new suggestion or a closed window). */
  const stop = (uiId: number) => {
    const panel = panels.get(uiId)
    if (panel?.status === 'working') {
      finish(uiId, panel.run, { kind: 'cancelled' }, panel.offer)
    }
  }

  return {
    organize(uiId) {
      const win = deps.window(uiId)
      if (win === undefined) return
      stop(uiId)
      deps.focus(uiId)
      const offer = offeredTabs(win.tabs())
      if (offer.offered.length < TAB_ORGANIZER_LIMITS.minTabs) {
        set(uiId, { status: 'too-few', id: nextId++, count: offer.offered.length })
        return
      }
      const chosen = target()
      if (chosen === null) {
        set(uiId, {
          status: 'no-model',
          id: nextId++,
          hasProviders: deps.registry.providers().length > 0,
        })
        return
      }
      prepare(uiId, win, chosen, offer)
    },

    state: (uiId) => view(panels.get(uiId) ?? IDLE),

    start(uiId, id, remember) {
      const panel = panels.get(uiId)
      const win = deps.window(uiId)
      if (panel?.status !== 'confirm' || panel.id !== id || win === undefined) return 'stale'
      const chosen = target()
      if (chosen === null) {
        set(uiId, {
          status: 'no-model',
          id: nextId++,
          hasProviders: deps.registry.providers().length > 0,
        })
        return 'changed'
      }
      // The model or its address changed since the card named it: nothing goes there
      // without its own confirmation (a local model needs none).
      if (chosen.destination.key !== panel.target.destination.key) {
        prepare(uiId, win, chosen, panel.offer)
        return 'changed'
      }
      if (!begin(uiId, chosen, panel.offer)) return 'busy'
      const { providerId, origin } = chosen.destination
      // Stored only once the send goes ahead, for the origin the card named; never private.
      if (remember && !win.isPrivate && origin !== null) {
        deps.consent.allow(providerId, origin).then(
          (stored) => {
            if (!stored) deps.log.warn('could not store a tab list choice')
          },
          (error: unknown) => {
            deps.log.error('could not store a tab list choice', { error })
          },
        )
      }
      return 'started'
    },

    cancel(uiId, id) {
      const panel = panels.get(uiId)
      if (panel === undefined || panel.status === 'idle' || panel.id !== id) return
      if (panel.status === 'working') finish(uiId, panel.run, { kind: 'cancelled' }, panel.offer)
      else set(uiId, IDLE)
    },

    apply(uiId, id, edits) {
      const panel = panels.get(uiId)
      const win = deps.window(uiId)
      if (panel?.status !== 'proposal' || panel.id !== id || win === undefined) return 'stale'
      // The edits may only narrow the proposal: its groups, each with some of its own tabs.
      const seenGroups = new Set<number>()
      for (const edit of edits) {
        const group = panel.groups[edit.index]
        if (group === undefined || seenGroups.has(edit.index)) {
          throw new OrganizerRejection('a group the proposal does not have')
        }
        seenGroups.add(edit.index)
        if (new Set(edit.tabs).size !== edit.tabs.length) {
          throw new OrganizerRejection('a tab twice')
        }
        for (const number of edit.tabs) {
          if (!group.numbers.includes(number)) {
            throw new OrganizerRejection('a tab the proposal did not put in that group')
          }
        }
      }
      let groups = 0
      let tabs = 0
      let skipped = 0
      for (const edit of [...edits].sort((a, b) => a.index - b.index)) {
        const group = panel.groups[edit.index]
        if (group === undefined) continue
        const ids: number[] = []
        for (const number of edit.tabs) {
          const bound = panel.offered.get(number)
          const live = bound === undefined ? undefined : win.tab(bound.tabId)
          // Closed, moved to another window, pinned or grouped meanwhile, another page
          // process in the same tab, or navigated elsewhere (its sent address changed):
          // skipped, never another tab or page in its place.
          const usable =
            bound !== undefined &&
            live !== undefined &&
            !live.pinned &&
            !live.grouped &&
            (bound.contentsId === null ||
              live.contentsId === null ||
              live.contentsId === bound.contentsId) &&
            organizerAddress(live.url) === bound.address
          if (usable) ids.push(bound.tabId)
          else skipped += 1
        }
        if (ids.length === 0) continue
        const made = win.createGroup(ids, {
          name: cleanTabGroupName(edit.name),
          color: group.color,
        })
        if (made !== null) {
          groups += 1
          tabs += ids.length
        } else {
          skipped += ids.length
        }
      }
      logFor(win).info('applied suggested tab groups', { groups, tabs, skipped })
      set(uiId, skipped === 0 ? IDLE : { status: 'applied', id: nextId++, groups, tabs, skipped })
      return 'applied'
    },

    windowClosed(uiId) {
      stop(uiId)
      panels.delete(uiId)
    },

    dispose() {
      for (const uiId of [...panels.keys()]) stop(uiId)
      panels.clear()
    },
  }
}
