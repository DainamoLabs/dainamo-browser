import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Cloud, HardDrive } from 'lucide-react'
import type { ChatModel } from '@shared/ipc/contract'
import { hubStateLabel, isHubRunning, type HubAction, type HubConfigView } from '@shared/llm-hub'
import { cx } from '../../../ui/cx'
import { loadModels, selectModel, useChat } from '../../state/chat'
import { useHubRefresh } from '../../../ui/hooks/use-hub-refresh'
import { cancelHubWait, hubConfigOf, readHubStatus, useHub } from '../../state/hub'
import { askHub, HubConfirmPanel, type HubPending } from './HubControls'

const sameModel = (a: ChatModel | null, b: ChatModel) =>
  a !== null && a.providerId === b.providerId && a.modelId === b.modelId

/** "Local" or "Remote": where a model's requests go (D-118). */
export function LocationBadge({ location }: { readonly location: ChatModel['location'] }) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1 rounded border px-1 py-px text-[10px] font-medium tracking-wide',
        location === 'local' ? 'border-border text-text-subtle' : 'border-accent/40 text-accent',
      )}
    >
      {location === 'local' ? (
        <HardDrive size={10} strokeWidth={2} aria-hidden="true" />
      ) : (
        <Cloud size={10} strokeWidth={2} aria-hidden="true" />
      )}
      {location === 'local' ? 'Local' : 'Remote'}
    </span>
  )
}

const readHubs = () => {
  void readHubStatus()
}

/** A hub config's state as the picker's second line shows it. */
const hubStateText = (config: HubConfigView) =>
  config.waiting && config.state !== 'ready'
    ? 'Starting…'
    : config.state === 'failed' && config.reason !== null
      ? `Failed: ${config.reason}`
      : hubStateLabel(config.state)

const SMALL_BUTTON =
  'inline-flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-[11px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text'

/**
 * Chooses the model for this window's next messages (D-118). The providers are asked for
 * their models only when the picker opens. `model` is null when providers are set up but no
 * default model is chosen. LLM Hub models (P2-5) show their state, read while the picker is
 * open; choosing one that is not running offers to start it (confirmed first), and the
 * chosen one can be stopped or restarted here.
 */
export function ModelPicker({ model }: { readonly model: ChatModel | null }) {
  const listing = useChat((state) => state.models)
  const hubConfigs = useHub((state) => state.configs)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [pending, setPending] = useState<HubPending | null>(null)
  const [hubProblem, setHubProblem] = useState<string | null>(null)
  const hasHubs = hubConfigs.size > 0
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()
  const models = listing.status === 'ready' ? listing.models : []
  const unreachable = listing.status === 'ready' ? listing.failed : []

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || root.current?.contains(event.target) !== true) {
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  useEffect(() => {
    if (open && pending === null) list.current?.focus()
  }, [open, listing.status, pending])

  // LLM Hub states are read when the picker opens, and again every few seconds while it
  // stays open, its window is focused and a hub is set up, for about 5 minutes; never
  // otherwise (D-131).
  const refresh = useHubRefresh(open && hasHubs, readHubs)

  const show = () => {
    loadModels()
    readHubs()
    refresh.restart()
    setPending(null)
    setHubProblem(null)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    setPending(null)
    button.current?.focus()
  }
  const choose = (choice: ChatModel) => {
    selectModel(choice)
    const config = hubConfigOf(hubConfigs, choice.providerId, choice.modelId)
    // A model whose server is not running: offer to start it (D-132), never silently.
    if (config !== undefined && !isHubRunning(config.state) && !config.waiting) {
      setHubProblem(null)
      void askHub(choice, 'start').then((answer) => {
        if (answer.kind === 'confirm') setPending(answer.pending)
        else if (answer.kind === 'problem') setHubProblem(answer.text)
      })
      return
    }
    close()
  }
  const selectedHub =
    model === null ? undefined : hubConfigOf(hubConfigs, model.providerId, model.modelId)
  // Main asks for a confirmation (a start or restart, a stop while an answer streams) or does
  // it (a stop otherwise).
  const control = (action: HubAction) => {
    if (model === null) return
    setHubProblem(null)
    void askHub(model, action).then((answer) => {
      if (answer.kind === 'confirm') setPending(answer.pending)
      else if (answer.kind === 'problem') setHubProblem(answer.text)
    })
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (models.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (current + step + models.length) % models.length)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const choice = models[active]
      if (choice !== undefined) choose(choice)
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        data-testid="chat-model-picker"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={
          model === null
            ? 'Choose a model'
            : `Model: ${model.modelName} (${model.location === 'local' ? 'local' : 'remote'}). Choose another`
        }
        className={cx(
          'flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-text-muted',
          'transition-colors duration-100 hover:bg-surface-3 hover:text-text',
          open && 'bg-surface-3 text-text',
        )}
        onClick={() => {
          if (open) close()
          else show()
        }}
      >
        <span className="truncate">{model?.modelName ?? 'Choose a model'}</span>
        {model !== null && <LocationBadge location={model.location} />}
        <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-1.5 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border-strong bg-surface-2 p-1 shadow-overlay">
          {pending !== null ? (
            <HubConfirmPanel
              key={`${pending.model.providerId}/${pending.model.modelId}/${pending.action}`}
              pending={pending}
              onDone={(done) => {
                setPending(null)
                if (done) close()
              }}
            />
          ) : listing.status === 'idle' ? (
            <p className="px-2.5 py-2 text-[12px] text-text-subtle">
              Your models changed. Open the list again to see them.
            </p>
          ) : listing.status === 'loading' ? (
            <p className="px-2.5 py-2 text-[12px] text-text-subtle">Asking your providers…</p>
          ) : listing.status === 'failed' ? (
            <p className="px-2.5 py-2 text-[12px] text-text-subtle">Could not list the models.</p>
          ) : (
            <>
              <ul
                ref={list}
                id={listId}
                role="listbox"
                tabIndex={-1}
                aria-label="Models"
                aria-activedescendant={
                  models.length > 0 ? `${listId}-${String(active)}` : undefined
                }
                data-testid="chat-model-list"
                className="max-h-64 overflow-y-auto outline-none"
                onKeyDown={onListKeyDown}
              >
                {models.map((choice, index) => {
                  const hub = hubConfigOf(hubConfigs, choice.providerId, choice.modelId)
                  return (
                    <li
                      key={`${choice.providerId}\u0000${choice.modelId}`}
                      id={`${listId}-${String(index)}`}
                      role="option"
                      aria-selected={sameModel(model, choice)}
                      data-testid="chat-model-option"
                      data-hub-state={hub?.state}
                      className={cx(
                        'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-[12px]',
                        index === active ? 'bg-surface-3 text-text' : 'text-text-muted',
                      )}
                      onPointerMove={() => {
                        setActive(index)
                      }}
                      onClick={() => {
                        choose(choice)
                      }}
                    >
                      <Check
                        size={12}
                        strokeWidth={2}
                        aria-hidden="true"
                        className={cx('shrink-0', !sameModel(model, choice) && 'invisible')}
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-text">{choice.modelName}</span>
                        <span className="truncate text-[11px] text-text-subtle">
                          {choice.providerName}
                          {hub !== undefined && (
                            <span
                              data-testid="chat-model-hub-state"
                              className={cx(
                                hub.state === 'ready' && 'text-success',
                                hub.state === 'failed' && 'text-danger',
                              )}
                            >
                              {' · '}
                              {hubStateText(hub)}
                            </span>
                          )}
                        </span>
                      </span>
                      <LocationBadge location={choice.location} />
                    </li>
                  )
                })}
              </ul>
              {models.length === 0 && unreachable.length === 0 && (
                <p className="px-2.5 py-2 text-[12px] text-text-subtle">No models found.</p>
              )}
              {unreachable.map((name) => (
                <p key={name} className="px-2.5 py-1 text-[11px] text-text-subtle">
                  Couldn&apos;t reach {name}.
                </p>
              ))}
              {model !== null && selectedHub !== undefined && (
                <div
                  data-testid="chat-hub-controls"
                  data-state={selectedHub.state}
                  className="mt-1 flex flex-col gap-1.5 border-t border-border px-2 pt-2 pb-1"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[11px] text-text-muted">
                      {model.modelName} · {hubStateText(selectedHub)}
                    </span>
                    {selectedHub.waiting && (
                      <button
                        type="button"
                        data-testid="chat-hub-picker-cancel-wait"
                        className={SMALL_BUTTON}
                        onClick={() => {
                          cancelHubWait(model.providerId, model.modelId)
                        }}
                      >
                        Stop waiting
                      </button>
                    )}
                    {isHubRunning(selectedHub.state) ? (
                      <>
                        <button
                          type="button"
                          data-testid="chat-hub-restart"
                          className={SMALL_BUTTON}
                          onClick={() => {
                            control('restart')
                          }}
                        >
                          Restart
                        </button>
                        <button
                          type="button"
                          data-testid="chat-hub-stop"
                          className={SMALL_BUTTON}
                          onClick={() => {
                            control('stop')
                          }}
                        >
                          Stop
                        </button>
                      </>
                    ) : (
                      !selectedHub.waiting && (
                        <button
                          type="button"
                          data-testid="chat-hub-picker-start"
                          className={SMALL_BUTTON}
                          onClick={() => {
                            control('start')
                          }}
                        >
                          Start…
                        </button>
                      )
                    )}
                  </div>
                  {hubProblem !== null && (
                    <p role="alert" className="text-[11px] text-danger">
                      {hubProblem}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
