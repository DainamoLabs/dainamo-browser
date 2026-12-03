import type { ChatRequest, ModelProvider } from '@core/ai/types'
import { cleanChatLabel, MAX_ERROR_DETAIL_LENGTH, type ChatFailure } from '@shared/chat'
import { cutAt } from '@shared/page-context'
import type { Logger } from '../../logging'
import { failureOfThrown } from '../chat/chat-failures'

/**
 * The per-page steps of a research run (P3-3, D-147): each a separate request carrying one
 * page, at most `maxInFlight` at once, each with its own timeouts and its answer cut at
 * `maxChars`. Cancelling the run's signal aborts every request in flight and starts no more.
 * A step that fails is reported; the others go on. Electron-free.
 */

export interface StepTimeouts {
  readonly firstEventMs: number
  readonly idleMs: number
  readonly totalMs: number
}

export type StepOutcome =
  | { readonly kind: 'ok'; readonly text: string; readonly cut: boolean }
  | { readonly kind: 'failed'; readonly failure: ChatFailure; readonly detail: string }

/**
 * One request's answer collected as text (not streamed to the user): its own controller, tied
 * to `signal`, aborted when the answer ends any way but on its own, a timeout fires, or the
 * text reaches `maxChars` (it is then cut there).
 */
export async function collectAnswer(
  provider: ModelProvider,
  request: ChatRequest,
  options: {
    readonly signal: AbortSignal
    readonly timeouts: StepTimeouts
    readonly maxChars: number
    readonly log: Logger
  },
): Promise<StepOutcome> {
  const { signal, timeouts, maxChars, log } = options
  if (signal.aborted) return { kind: 'failed', failure: 'interrupted', detail: '' }
  const controller = new AbortController()
  // An object, as the closures below set it (TypeScript would narrow a plain `let`).
  const state: { ended: StepOutcome | null } = { ended: null }
  const timers: ReturnType<typeof setTimeout>[] = []
  let idle: ReturnType<typeof setTimeout> | null = null
  const end = (outcome: StepOutcome) => {
    if (state.ended !== null) return
    state.ended = outcome
    for (const timer of timers) clearTimeout(timer)
    if (idle !== null) clearTimeout(idle)
    signal.removeEventListener('abort', onAbort)
    controller.abort()
  }
  const onAbort = () => {
    end({ kind: 'failed', failure: 'interrupted', detail: '' })
  }
  const timeout = () => {
    end({ kind: 'failed', failure: 'timeout', detail: '' })
  }
  signal.addEventListener('abort', onAbort, { once: true })
  timers.push(setTimeout(timeout, timeouts.totalMs))
  idle = setTimeout(timeout, timeouts.firstEventMs)
  let text = ''
  try {
    for await (const event of provider.chat(request, { signal: controller.signal })) {
      if (state.ended !== null) break
      clearTimeout(idle)
      idle = setTimeout(timeout, timeouts.idleMs)
      if (event.kind === 'text-delta') {
        text += event.text
        if (text.length > maxChars) {
          end({ kind: 'ok', text: cutAt(text, maxChars), cut: true })
          break
        }
      } else if (event.kind === 'done') {
        end({ kind: 'ok', text, cut: event.reason === 'length' })
        break
      } else if (event.kind === 'error') {
        end({
          kind: 'failed',
          failure: event.code === 'cancelled' ? 'interrupted' : event.code,
          detail: cleanChatLabel(event.message, MAX_ERROR_DETAIL_LENGTH),
        })
        break
      }
    }
    // A stream that just ends keeps what it sent.
    end({ kind: 'ok', text, cut: false })
  } catch (error) {
    if (state.ended === null) log.warn('a research step failed', { provider: provider.id, error })
    end({ kind: 'failed', failure: failureOfThrown(error), detail: '' })
  }
  // `end` ran above, one way or another.
  return state.ended ?? { kind: 'failed', failure: 'unknown', detail: '' }
}

export interface ResearchStep {
  /** The source's number. */
  readonly number: number
  readonly request: ChatRequest
}

export interface RunStepsOptions {
  readonly provider: ModelProvider
  readonly steps: readonly ResearchStep[]
  /** The run's signal: aborting it aborts every step in flight. */
  readonly signal: AbortSignal
  readonly maxInFlight: number
  readonly timeouts: StepTimeouts
  /** A step's notes are cut to this. */
  readonly maxChars: number
  /**
   * Asked before each request starts: false stops the run from starting more (its
   * destination changed, D-148). The steps in flight are the caller's to abort.
   */
  readonly mayStart: () => boolean
  /** A step is about to send its request. */
  readonly onStart?: (number: number) => void
  /** A step ended (in the order they end). */
  readonly onSettled: (number: number, outcome: StepOutcome) => void
  readonly log: Logger
}

/**
 * Runs `steps` with at most `maxInFlight` requests at once, in order. Resolves when every
 * started step ended; steps never started (the signal aborted, or `mayStart` said no) have no
 * outcome.
 */
export async function runResearchSteps(
  options: RunStepsOptions,
): Promise<ReadonlyMap<number, StepOutcome>> {
  const outcomes = new Map<number, StepOutcome>()
  let next = 0
  const worker = async () => {
    for (;;) {
      if (options.signal.aborted || next >= options.steps.length) return
      if (!options.mayStart()) return
      const step = options.steps[next]
      next += 1
      if (step === undefined) return
      options.onStart?.(step.number)
      const outcome = await collectAnswer(options.provider, step.request, {
        signal: options.signal,
        timeouts: options.timeouts,
        maxChars: options.maxChars,
        log: options.log,
      })
      outcomes.set(step.number, outcome)
      options.onSettled(step.number, outcome)
    }
  }
  const workers = Math.max(1, Math.min(options.maxInFlight, options.steps.length))
  await Promise.all(Array.from({ length: workers }, worker))
  return outcomes
}
