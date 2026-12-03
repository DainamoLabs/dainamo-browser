import { useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { Cloud, CornerDownLeft, HardDrive, Search, Settings2, Sparkles } from 'lucide-react'
import { CHAT_LIMITS, CHAT_SETTINGS_URL, destinationOf } from '@shared/chat'
import type { NewTabAskOutcome } from '@shared/ipc/contract'
import { ADDRESS_ERROR_MESSAGE, addressHint } from '@shared/url/address-text'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { useAiStatus, type AiStatusView } from './use-ai-status'
import { useSearchEngine } from './use-search-engine'

export type InputMode = 'web' | 'ai'

/** What the rest of the page may ask of the input. */
export interface NewTabSearchHandle {
  /** The Ask AI card: switches to Ask AI (if offered) and focuses the input. */
  focusAskAi(): void
}

interface NewTabSearchProps {
  /** Ask AI is offered only while AI elements are shown. */
  readonly aiAvailable: boolean
  readonly ref?: Ref<NewTabSearchHandle>
}

/** What Ask AI did with the last question. */
type AskResult = NewTabAskOutcome | 'failed'

/** The line under the hint after Enter in Ask AI mode (D-125, D-129). */
function askNote(result: AskResult): string {
  switch (result) {
    case 'sent':
      return 'Asked in the AI sidebar.'
    case 'needs-confirmation':
      return 'Confirm in the AI sidebar: this chat holds page text, so it asks before sending.'
    case 'no-model':
      return 'Your question is waiting in the AI sidebar. Set up a model to send it.'
    case 'busy':
      return 'Your question is waiting in the AI sidebar until the current answer ends.'
    case 'full':
      return 'This chat is full. Your question is waiting in the AI sidebar: start a new chat to send it.'
    case 'model-changed':
      return 'The model changed, so nothing was sent. Check where your question goes, then press Enter again.'
    case 'too-soon':
      return 'Nothing was sent. Wait a moment, then press Enter again.'
    case 'nothing':
    case 'failed':
      return 'Could not ask. Nothing was sent; try again.'
  }
}

/** Outcomes that leave the question on the page (nothing was sent or queued). */
const KEPT_ON_PAGE: ReadonlySet<AskResult> = new Set(['model-changed', 'too-soon', 'failed'])

/**
 * The page's input, with an explicit mode: Web (a URL or a search, classified by main like
 * the address bar, with the same hint) or Ask AI, where Enter sends the question to this
 * window's chat in the AI sidebar (D-125). Nothing leaves the page while the user types: only
 * Enter (or the form's submission) sends. The hint names the model and where the question
 * goes before it is sent (D-126), and stays shown; nothing is sent while that is unknown, and
 * main refuses a question whose shown model is no longer the window's (D-129).
 */
export function NewTabSearch({ aiAvailable, ref }: NewTabSearchProps) {
  const [chosenMode, setMode] = useState<InputMode>('web')
  const mode: InputMode = aiAvailable ? chosenMode : 'web'
  const [text, setText] = useState('')
  const [asked, setAsked] = useState<AskResult | null>(null)
  const [asking, setAsking] = useState(false)
  const [refused, setRefused] = useState(false)
  const engine = useSearchEngine()
  const ai = useAiStatus(aiAvailable)
  const hintId = useId()
  const input = useRef<HTMLInputElement>(null)
  const { refresh: refreshAi, replace: replaceAi } = ai

  useImperativeHandle(
    ref,
    () => ({
      focusAskAi() {
        if (!aiAvailable) return
        setMode('ai')
        setAsked(null)
        setRefused(false)
        refreshAi()
        input.current?.focus()
      },
    }),
    [aiAvailable, refreshAi],
  )

  const hint =
    mode === 'ai'
      ? null
      : text.trim() === ''
        ? engine === null
          ? null
          : `Search ${engine.name} or go to an address`
        : addressHint(text, engine)

  const submit = () => {
    if (mode === 'ai') {
      submitToAi()
      return
    }
    if (text.trim() === '') return
    if (bridge === undefined) return
    bridge.newTab.navigate(text).catch((error: unknown) => {
      console.error('[newtab] navigation refused', error)
      setRefused(true)
    })
  }

  // The user pressed Enter: main sends the question to this window's chat, or puts it in the
  // sidebar's input when it cannot be sent; either way it has left this page. Only once the
  // page shows where it goes, and only to that model (main checks, D-129).
  const submitToAi = () => {
    const question = text
    if (question.trim() === '' || asking || bridge === undefined) return
    if (ai.view?.kind !== 'known') return
    const { model } = ai.view.status
    const expected =
      model === null ? null : { providerId: model.providerId, modelId: model.modelId }
    setAsking(true)
    bridge.newTab
      .askAi(question, expected)
      .then(
        ({ outcome, status }) => {
          replaceAi(status)
          setAsked(outcome)
          if (!KEPT_ON_PAGE.has(outcome)) {
            setText((current) => (current === question ? '' : current))
          }
        },
        (error: unknown) => {
          console.error('[newtab] could not ask AI', error)
          setAsked('failed')
          refreshAi()
        },
      )
      .finally(() => {
        setAsking(false)
      })
  }

  const openAiSettings = () => {
    if (bridge === undefined) return
    bridge.newTab.navigate(CHAT_SETTINGS_URL).catch((error: unknown) => {
      console.error('[newtab] could not open Settings → AI', error)
    })
  }

  const switchMode = (next: InputMode) => {
    setMode(next)
    setAsked(null)
    setRefused(false)
    if (next === 'ai') refreshAi()
  }

  return (
    <div className="w-full">
      <form
        data-testid="newtab-search"
        data-mode={mode}
        className={cx(
          'flex h-14 w-full items-center gap-3 rounded-full border bg-surface-1/90 pr-2 pl-5',
          'border-accent/60 shadow-[0_0_0_1px_color-mix(in_oklab,var(--accent)_18%,transparent)]',
          'focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_22%,transparent)]',
        )}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {mode === 'ai' ? (
          <Sparkles size={18} strokeWidth={2} aria-hidden="true" className="shrink-0 text-accent" />
        ) : (
          <Search size={18} strokeWidth={2} aria-hidden="true" className="shrink-0 text-accent" />
        )}
        <input
          ref={input}
          data-testid="newtab-input"
          aria-label={mode === 'ai' ? 'Ask Dainamo' : 'Search the web or enter an address'}
          aria-describedby={hintId}
          placeholder={
            mode === 'ai' ? 'Ask Dainamo anything…' : 'Search the web or enter an address'
          }
          value={text}
          maxLength={mode === 'ai' ? CHAT_LIMITS.maxInputLength : 8192}
          spellCheck={false}
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-text outline-none placeholder:text-text-subtle"
          onFocus={() => {
            if (mode === 'ai') refreshAi()
          }}
          onChange={(event) => {
            setText(event.target.value)
            setAsked(null)
            setRefused(false)
          }}
        />
        {aiAvailable && (
          <div
            role="radiogroup"
            aria-label="Input mode"
            className="flex shrink-0 items-center rounded-full border border-border bg-surface-2 p-0.5"
          >
            <ModeButton
              mode="web"
              current={mode}
              onSelect={switchMode}
              icon={<Search size={13} strokeWidth={2} aria-hidden="true" />}
              label="Web"
            />
            <ModeButton
              mode="ai"
              current={mode}
              onSelect={switchMode}
              icon={<Sparkles size={13} strokeWidth={2} aria-hidden="true" />}
              label="Ask AI"
            />
          </div>
        )}
      </form>
      {mode === 'ai' ? (
        <div className="mt-2.5 flex min-h-5 flex-col items-center gap-1 px-4 text-center text-[12px]">
          {/* The destination stays in view beside any note (D-129). */}
          <AiHint id={hintId} view={ai.view} onOpenSettings={openAiSettings} onRetry={refreshAi} />
          {asked !== null && (
            <p
              role={KEPT_ON_PAGE.has(asked) ? 'alert' : 'status'}
              data-testid="newtab-ai-note"
              data-outcome={asked}
              className={asked === 'failed' ? 'text-danger' : 'text-text-muted'}
            >
              {askNote(asked)}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-2.5 flex min-h-5 items-center justify-center gap-2 px-4 text-[12px]">
          {refused ? (
            <p role="alert" data-testid="newtab-error" className="text-danger">
              {ADDRESS_ERROR_MESSAGE}
            </p>
          ) : (
            hint !== null && (
              <p
                id={hintId}
                data-testid="newtab-hint"
                className="flex items-center gap-1.5 text-text-subtle"
              >
                <EnterKey />
                <span data-testid="newtab-hint-text">{hint}</span>
              </p>
            )
          )}
        </div>
      )}
    </div>
  )
}

/** Opens Settings → AI in this tab: where a model is connected or the default chosen. */
function SetupLink({
  hasProviders,
  onClick,
}: {
  readonly hasProviders: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      data-testid="newtab-ai-setup"
      className="inline-flex items-center gap-1 rounded font-medium text-accent hover:underline"
      onClick={onClick}
    >
      <Settings2 size={12} strokeWidth={2} aria-hidden="true" />
      {hasProviders ? 'Choose one in Settings → AI' : 'Connect a model in Settings → AI'}
    </button>
  )
}

function EnterKey() {
  return (
    <kbd className="inline-flex items-center gap-1 rounded border border-border bg-surface-2/80 px-1.5 py-px font-sans text-[11px] text-text-muted">
      <CornerDownLeft size={11} strokeWidth={2} aria-hidden="true" />
      Enter
    </kbd>
  )
}

/**
 * Under the Ask AI input: which model a question goes to and where (local, or the named
 * remote provider), before it is sent; without a model, a link to Settings → AI. While that
 * is being read, or if reading it failed, it says so (and Enter sends nothing).
 */
function AiHint({
  id,
  view,
  onOpenSettings,
  onRetry,
}: {
  readonly id: string
  readonly view: AiStatusView | null
  readonly onOpenSettings: () => void
  readonly onRetry: () => void
}) {
  if (view === null) return null
  if (view.kind === 'checking') {
    return (
      <p id={id} data-testid="newtab-ai-checking" className="text-text-subtle">
        Checking model…
      </p>
    )
  }
  if (view.kind === 'failed') {
    return (
      <p
        id={id}
        role="alert"
        data-testid="newtab-ai-status-failed"
        className="flex items-center gap-1.5 text-danger"
      >
        <span>Couldn’t check which model would answer, so nothing will be sent.</span>
        <button
          type="button"
          data-testid="newtab-ai-retry"
          className="rounded font-medium text-accent hover:underline"
          onClick={onRetry}
        >
          Try again
        </button>
      </p>
    )
  }
  const { status } = view
  const { model } = status
  if (model === null) {
    return (
      <p
        id={id}
        data-testid="newtab-ai-no-model"
        className="flex items-center gap-1.5 text-text-subtle"
      >
        <span>{status.hasProviders ? 'No default model yet.' : 'No model is set up yet.'}</span>
        <SetupLink hasProviders={status.hasProviders} onClick={onOpenSettings} />
      </p>
    )
  }
  const remote = model.location === 'remote'
  return (
    <p
      id={id}
      data-testid="newtab-hint"
      className="flex min-w-0 items-center gap-1.5 text-text-subtle"
    >
      <EnterKey />
      <span data-testid="newtab-hint-text" className="truncate">
        Ask {model.modelName}
      </span>
      <span aria-hidden="true">·</span>
      <span
        data-testid="newtab-ai-destination"
        data-location={model.location}
        className={cx(
          'flex min-w-0 items-center gap-1',
          remote ? 'text-accent' : 'text-text-subtle',
        )}
      >
        {remote ? (
          <Cloud size={12} strokeWidth={2} aria-hidden="true" className="shrink-0" />
        ) : (
          <HardDrive size={12} strokeWidth={2} aria-hidden="true" className="shrink-0" />
        )}
        <span className="truncate">{destinationOf(model)}</span>
      </span>
    </p>
  )
}

function ModeButton({
  mode,
  current,
  onSelect,
  icon,
  label,
}: {
  readonly mode: InputMode
  readonly current: InputMode
  readonly onSelect: (mode: InputMode) => void
  readonly icon: ReactNode
  readonly label: string
}) {
  const selected = mode === current
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-testid={`newtab-mode-${mode}`}
      className={cx(
        'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors duration-100',
        selected ? 'bg-accent text-accent-contrast' : 'text-text-muted hover:text-text',
      )}
      onClick={() => {
        onSelect(mode)
      }}
    >
      {icon}
      {label}
    </button>
  )
}
