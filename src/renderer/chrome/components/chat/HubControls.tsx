import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { ChatModel } from '@shared/ipc/contract'
import { hubConfirmText, hubControlProblem, isHubRunning, type HubAction } from '@shared/llm-hub'
import { cx } from '../../../ui/cx'
import { cancelHubWait, controlHub, hubConfigOf, useHub } from '../../state/hub'

const SMALL_BUTTON =
  'inline-flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-[11px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-50'
const PRIMARY_BUTTON =
  'inline-flex h-6 shrink-0 items-center rounded-md bg-accent px-2 text-[11px] font-medium text-accent-contrast transition-colors duration-100 hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-50'

/** A confirmation main asked for before it asks LLM Hub (D-133). */
export interface HubPending {
  readonly model: ChatModel
  readonly action: HubAction
  /** Main's one-time token for this action (the confirmed call carries it). */
  readonly confirmation: string
  /** Main says an answer streams from the model (Stop and Restart say so). */
  readonly streaming: boolean
}

/**
 * Asks main to start, stop or restart `model`'s config without a confirmation: main answers
 * with a token to confirm (a start or restart, a stop while an answer streams), does it (a
 * stop otherwise), or says why not.
 */
export async function askHub(
  model: ChatModel,
  action: HubAction,
): Promise<
  | { readonly kind: 'confirm'; readonly pending: HubPending }
  | { readonly kind: 'done' }
  | { readonly kind: 'problem'; readonly text: string | null }
> {
  const result = await controlHub(model.providerId, model.modelId, action, null)
  if (result.outcome === 'needs-confirmation') {
    const { confirmation, streaming } = result
    return { kind: 'confirm', pending: { model, action, confirmation, streaming } }
  }
  if (result.outcome === 'done') return { kind: 'done' }
  return { kind: 'problem', text: hubControlProblem(result) }
}

const ACTION_LABELS: Readonly<Record<HubAction, string>> = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
}

/**
 * "Start <name>? This loads the model into memory or the GPU." with its button: the only way
 * a start or restart is sent (main refuses one without the token it issued). Cancel has the
 * focus, so a stray Enter does not load a model.
 */
export function HubConfirmPanel({
  pending,
  onDone,
}: {
  readonly pending: HubPending
  /** Called after a successful action, or on cancel. */
  readonly onDone: (started: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // Main issues a new token when this one has expired (a minute) or was used.
  const [confirmation, setConfirmation] = useState(pending.confirmation)
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancel.current?.focus()
  }, [])

  const confirm = () => {
    setBusy(true)
    setProblem(null)
    const { model, action } = pending
    void controlHub(model.providerId, model.modelId, action, confirmation).then((result) => {
      setBusy(false)
      if (result.outcome === 'done') {
        onDone(true)
      } else if (result.outcome === 'needs-confirmation') {
        setConfirmation(result.confirmation)
        setProblem('This question expired. Confirm again.')
      } else {
        setProblem(hubControlProblem(result))
      }
    })
  }

  return (
    <div
      data-testid="chat-hub-confirm"
      data-action={pending.action}
      role="group"
      aria-label={`${ACTION_LABELS[pending.action]} ${pending.model.modelName}`}
      className="flex flex-col gap-2 px-2 py-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onDone(false)
        }
      }}
    >
      <p className="text-[12px] text-text [overflow-wrap:anywhere]">
        {hubConfirmText(pending.model.modelName, pending.action, pending.streaming)}
      </p>
      {problem !== null && (
        <p data-testid="chat-hub-problem" role="alert" className="text-[11px] text-danger">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button
          ref={cancel}
          type="button"
          data-testid="chat-hub-confirm-cancel"
          className={SMALL_BUTTON}
          onClick={() => {
            onDone(false)
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          data-testid="chat-hub-confirm-yes"
          className={PRIMARY_BUTTON}
          disabled={busy}
          onKeyDown={(event) => {
            // A key held down (auto-repeat) never confirms, as in P2-3's card.
            if (event.repeat) event.preventDefault()
          }}
          onClick={confirm}
        >
          {ACTION_LABELS[pending.action]}
        </button>
      </div>
    </div>
  )
}

/**
 * The selected LLM Hub model's state under the input, when it is not ready (P2-5): loading
 * (with "Stop waiting" while main waits for it, D-132), not running (with "Start it…",
 * confirmed first), or not responding. States come from the picker's reads and main's
 * events only: nothing polls for this line.
 */
export function HubModelStatus({ model }: { readonly model: ChatModel }) {
  const config = useHub((state) => hubConfigOf(state.configs, model.providerId, model.modelId))
  const [pending, setPending] = useState<HubPending | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  if (config === undefined || config.state === 'ready') return null
  if (pending !== null) {
    return (
      <div className="mt-1.5 rounded-md border border-border bg-surface-2">
        <HubConfirmPanel
          pending={pending}
          onDone={() => {
            setPending(null)
          }}
        />
      </div>
    )
  }
  const loading = config.state === 'loading' || config.waiting
  const text = loading
    ? `Loading ${model.modelName} in LLM Hub…`
    : config.state === 'unreachable'
      ? `${model.modelName} isn't responding in LLM Hub.`
      : `${model.modelName} isn't running in LLM Hub.`
  return (
    <div
      data-testid="chat-hub-status"
      data-state={config.state}
      data-waiting={config.waiting}
      className="mt-1.5 flex min-w-0 items-center gap-2 text-[11px] text-text-muted"
    >
      {loading && (
        <Loader2 size={12} strokeWidth={2} aria-hidden="true" className="shrink-0 animate-spin" />
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]" role="status">
        {text}
        {config.reason !== null && <span className="text-text-subtle"> {config.reason}</span>}
      </span>
      {config.waiting && (
        <button
          type="button"
          data-testid="chat-hub-cancel-wait"
          className={SMALL_BUTTON}
          onClick={() => {
            cancelHubWait(model.providerId, model.modelId)
          }}
        >
          Stop waiting
        </button>
      )}
      {!isHubRunning(config.state) && (
        <button
          type="button"
          data-testid="chat-hub-start"
          className={cx(SMALL_BUTTON)}
          onClick={() => {
            setProblem(null)
            void askHub(model, 'start').then((answer) => {
              if (answer.kind === 'confirm') setPending(answer.pending)
              else if (answer.kind === 'problem') setProblem(answer.text)
            })
          }}
        >
          Start it…
        </button>
      )}
      {problem !== null && (
        <span data-testid="chat-hub-problem" role="alert" className="text-danger">
          {problem}
        </span>
      )}
    </div>
  )
}
