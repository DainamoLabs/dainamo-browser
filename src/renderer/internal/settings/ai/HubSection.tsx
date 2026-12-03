import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, Play, RefreshCw, RotateCw, Square } from 'lucide-react'
import type { HubStatusResult, ProviderView } from '@shared/ipc/contract'
import {
  hubConfirmText,
  hubControlProblem,
  hubStateLabel,
  isHubRunning,
  type HubAction,
  type HubConfigView,
} from '@shared/llm-hub'
import { Button } from '../../../ui/components/Button'
import { cx } from '../../../ui/cx'
import { useHubRefresh } from '../../../ui/hooks/use-hub-refresh'
import { bridge } from '../../bridge'
import { StatusLine } from '../SettingsControls'

type HubState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'done'; readonly result: HubStatusResult }

/**
 * A hub's configs and their states, read while this card is open (now, then every few
 * seconds while the page is visible and focused, for about 5 minutes or until Refresh) and
 * updated by main's events after a start, stop or restart. Unmounting (closing the card or
 * the page) stops the reads (D-131).
 */
function useHubStatus(providerId: string): {
  readonly state: HubState
  readonly refresh: () => void
  readonly apply: (config: HubConfigView) => void
  readonly expired: boolean
} {
  const [state, setState] = useState<HubState>({ kind: 'loading' })
  const reading = useRef(false)

  const refresh = useCallback(() => {
    if (bridge === undefined || reading.current) return
    reading.current = true
    bridge.ai
      .hubStatus(providerId)
      .then(
        (result) => {
          setState({ kind: 'done', result })
        },
        (reason: unknown) => {
          console.error('[settings] could not read LLM Hub', reason)
          setState({ kind: 'failed' })
        },
      )
      .finally(() => {
        reading.current = false
      })
  }, [providerId])

  const apply = useCallback((config: HubConfigView) => {
    setState((current) => {
      if (current.kind !== 'done' || current.result.outcome !== 'ok') return current
      const configs = current.result.configs.map((entry) =>
        entry.id === config.id ? config : entry,
      )
      return { kind: 'done', result: { outcome: 'ok', configs } }
    })
  }, [])

  const reread = useHubRefresh(bridge !== undefined, refresh)

  useEffect(() => {
    if (bridge === undefined) return
    refresh()
    const stop = bridge.ai.onHubChanged((change) => {
      if (change.providerId === providerId) apply(change.config)
    })
    return () => {
      stop()
    }
  }, [providerId, refresh, apply])

  const { restart } = reread
  const refreshNow = useCallback(() => {
    refresh()
    restart()
  }, [refresh, restart])

  return { state, refresh: refreshNow, apply, expired: reread.expired }
}

/** A confirmation main asked for (D-133), with its one-time token. */
interface Pending {
  readonly config: HubConfigView
  readonly action: HubAction
  readonly confirmation: string
  readonly streaming: boolean
}

/**
 * LLM Hub (P2-5): the hub's configs are its models. Each shows its state (ready, loading,
 * stopped, failed with a short reason, not responding) with Start, Stop and Restart; a start
 * or restart asks first (it loads a model into memory or the GPU), and a stop asks while an
 * answer streams from the model. Choosing one makes it the default model. Names and reasons
 * come from the hub: untrusted text, cleaned in main and rendered as text.
 */
export function HubSection({
  provider,
  defaultModelId,
  onChooseModel,
}: {
  readonly provider: ProviderView
  readonly defaultModelId: string | null
  readonly onChooseModel: (modelId: string) => void
}) {
  const { state, refresh, apply, expired } = useHubStatus(provider.id)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<{ readonly id: string; readonly text: string } | null>(
    null,
  )

  /**
   * Asks main; a start or restart (and a stop while an answer streams) first comes back as
   * `needs-confirmation` with a token, shown as the question; confirming sends that token.
   */
  const control = (config: HubConfigView, action: HubAction, confirmation: string | null) => {
    if (bridge === undefined) return
    setProblem(null)
    setBusy(config.id)
    bridge.ai
      .hubControl(provider.id, config.id, action, confirmation)
      .then(
        (result) => {
          if (result.outcome === 'done') {
            setPending(null)
            apply(result.config)
          } else if (result.outcome === 'needs-confirmation') {
            const { streaming } = result
            setPending({ config, action, confirmation: result.confirmation, streaming })
            if (confirmation !== null) {
              setProblem({ id: config.id, text: 'This question expired. Confirm again.' })
            }
          } else {
            setPending(null)
            const text = hubControlProblem(result)
            if (text !== null) setProblem({ id: config.id, text })
          }
        },
        (reason: unknown) => {
          console.error('[settings] could not ask LLM Hub', reason)
          setProblem({ id: config.id, text: hubControlProblem({ outcome: 'failed' }) ?? '' })
        },
      )
      .finally(() => {
        setBusy(null)
      })
  }

  const result = state.kind === 'done' ? state.result : null
  return (
    <div className="flex flex-col gap-2" data-testid="ai-hub">
      <div className="flex items-center gap-3">
        <span className="text-[12px] font-medium text-text-muted">Models in LLM Hub</span>
        <Button
          data-testid="ai-hub-refresh"
          className="h-7 px-2.5 text-[12px]"
          disabled={state.kind === 'loading'}
          onClick={refresh}
        >
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
          Refresh
        </Button>
      </div>
      {provider.network !== 'this-device' && (
        <p data-testid="ai-hub-network-warning" className="text-[12px] text-danger">
          LLM Hub has no sign-in: anyone who can reach it can start and stop its models. Keep it on
          this device unless you trust your network.
        </p>
      )}
      {state.kind === 'loading' && (
        <p role="status" className="text-[12px] text-text-subtle">
          Asking LLM Hub…
        </p>
      )}
      {state.kind === 'failed' && (
        <StatusLine kind="error" data-testid="ai-hub-error">
          LLM Hub could not be read.
        </StatusLine>
      )}
      {result?.outcome === 'error' && (
        <StatusLine kind="error" data-testid="ai-hub-error">
          {result.message}
        </StatusLine>
      )}
      {expired && (
        <p data-testid="ai-hub-paused" className="text-[12px] text-text-subtle">
          States are no longer updated. Click Refresh to see the latest.
        </p>
      )}
      {result?.outcome === 'ok' && result.configs.length === 0 && (
        <p data-testid="ai-hub-empty" className="text-[12px] text-text-muted">
          LLM Hub has no server configs yet. Add one in LLM Hub, then refresh.
        </p>
      )}
      {result?.outcome === 'ok' && result.configs.length > 0 && (
        <fieldset className="flex flex-col">
          <legend className="sr-only">Default model</legend>
          <div className="flex max-h-80 flex-col overflow-y-auto rounded-md border border-border">
            {result.configs.map((config) => (
              <HubConfigRow
                key={config.id}
                provider={provider}
                config={config}
                chosen={config.id === defaultModelId}
                busy={busy === config.id}
                pending={pending?.config.id === config.id ? pending : null}
                problem={problem?.id === config.id ? problem.text : null}
                onChoose={() => {
                  onChooseModel(config.id)
                }}
                onAction={(action) => {
                  control(config, action, null)
                }}
                onConfirm={(confirmed) => {
                  control(config, confirmed.action, confirmed.confirmation)
                }}
                onCancelPending={() => {
                  setPending(null)
                }}
                onCancelWait={() => {
                  bridge?.ai.hubCancelWait(provider.id, config.id).catch((reason: unknown) => {
                    console.error('[settings] could not stop waiting', reason)
                  })
                }}
              />
            ))}
          </div>
        </fieldset>
      )}
      <span className="text-[12px] text-text-subtle">
        Dainamo asks LLM Hub only while this is open. LLM Hub starts and stops the servers; Dainamo
        never runs them itself.
      </span>
    </div>
  )
}

function HubConfigRow({
  provider,
  config,
  chosen,
  busy,
  pending,
  problem,
  onChoose,
  onAction,
  onConfirm,
  onCancelPending,
  onCancelWait,
}: {
  readonly provider: ProviderView
  readonly config: HubConfigView
  readonly chosen: boolean
  readonly busy: boolean
  readonly pending: Pending | null
  readonly problem: string | null
  readonly onChoose: () => void
  readonly onAction: (action: HubAction) => void
  readonly onConfirm: (pending: Pending) => void
  readonly onCancelPending: () => void
  readonly onCancelWait: () => void
}) {
  const running = isHubRunning(config.state)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (pending !== null) cancel.current?.focus()
  }, [pending])
  const label =
    config.waiting && config.state !== 'ready' ? 'Starting…' : hubStateLabel(config.state)
  return (
    <div
      data-testid="ai-hub-config"
      data-config-id={config.id}
      data-state={config.state}
      data-waiting={config.waiting}
      data-location={config.location}
      className={cx(
        'flex flex-col gap-1.5 border-b border-border px-3 py-2 last:border-b-0',
        chosen && 'bg-accent/10',
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <input
          type="radio"
          name={`ai-default-model-${provider.id}`}
          data-testid="ai-hub-choose"
          aria-label={`Use ${config.name} as the default model`}
          checked={chosen}
          className="size-3.5 shrink-0 accent-accent"
          onChange={onChoose}
        />
        <span
          data-testid="ai-hub-config-name"
          className="min-w-0 flex-1 truncate text-[13px] text-text [unicode-bidi:plaintext]"
        >
          {config.name}
        </span>
        {config.location === 'remote' && (
          <span
            data-testid="ai-hub-remote"
            title="LLM Hub sends this model's chats to another machine"
            className="shrink-0 rounded border border-accent/40 px-1 py-px text-[10px] font-medium text-accent"
          >
            Remote
          </span>
        )}
        <span
          data-testid="ai-hub-state"
          className={cx(
            'flex shrink-0 items-center gap-1 text-[12px]',
            config.state === 'ready'
              ? 'text-success'
              : config.state === 'failed'
                ? 'text-danger'
                : 'text-text-muted',
          )}
        >
          {(config.state === 'loading' || config.waiting) && config.state !== 'ready' && (
            <Loader2 size={12} strokeWidth={2} aria-hidden="true" className="animate-spin" />
          )}
          {label}
        </span>
        {config.waiting && (
          <Button
            data-testid="ai-hub-cancel-wait"
            className="h-7 px-2 text-[12px]"
            onClick={onCancelWait}
          >
            Stop waiting
          </Button>
        )}
        {running ? (
          <>
            <Button
              data-testid="ai-hub-restart"
              className="h-7 px-2 text-[12px]"
              disabled={busy}
              aria-label={`Restart ${config.name}`}
              onClick={() => {
                onAction('restart')
              }}
            >
              <RotateCw size={13} strokeWidth={1.75} aria-hidden="true" />
              Restart
            </Button>
            <Button
              data-testid="ai-hub-stop"
              className="h-7 px-2 text-[12px]"
              disabled={busy}
              aria-label={`Stop ${config.name}`}
              onClick={() => {
                onAction('stop')
              }}
            >
              <Square size={12} strokeWidth={1.75} aria-hidden="true" />
              Stop
            </Button>
          </>
        ) : (
          <Button
            data-testid="ai-hub-start"
            className="h-7 px-2 text-[12px]"
            disabled={busy || config.waiting}
            aria-label={`Start ${config.name}`}
            onClick={() => {
              onAction('start')
            }}
          >
            <Play size={12} strokeWidth={1.75} aria-hidden="true" />
            Start
          </Button>
        )}
      </div>
      {config.reason !== null && (
        <p
          data-testid="ai-hub-reason"
          className="pl-6 text-[12px] text-text-subtle [overflow-wrap:anywhere]"
        >
          {config.reason}
        </p>
      )}
      {pending !== null && (
        <div
          data-testid="ai-hub-confirm"
          data-action={pending.action}
          className="ml-6 flex flex-wrap items-center gap-2"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              onCancelPending()
            }
          }}
        >
          <span className="text-[12px] text-text [overflow-wrap:anywhere]">
            {hubConfirmText(config.name, pending.action, pending.streaming)}
          </span>
          <Button
            variant="primary"
            data-testid="ai-hub-confirm-yes"
            className="h-7 px-2.5 text-[12px]"
            disabled={busy}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault()
            }}
            onClick={() => {
              onConfirm(pending)
            }}
          >
            {pending.action === 'start'
              ? 'Start'
              : pending.action === 'restart'
                ? 'Restart'
                : 'Stop'}
          </Button>
          <Button
            ref={cancel}
            data-testid="ai-hub-confirm-cancel"
            className="h-7 px-2.5 text-[12px]"
            onClick={onCancelPending}
          >
            Cancel
          </Button>
        </div>
      )}
      {problem !== null && (
        <p data-testid="ai-hub-problem" role="alert" className="pl-6 text-[12px] text-danger">
          {problem}
        </p>
      )}
    </div>
  )
}
