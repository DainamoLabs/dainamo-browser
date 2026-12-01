import { useId, useState, type ReactNode } from 'react'
import { CornerDownLeft, Search, Sparkles } from 'lucide-react'
import { ADDRESS_ERROR_MESSAGE, addressHint } from '@shared/url/address-text'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { useSearchEngine } from './use-search-engine'

export type InputMode = 'web' | 'ai'

interface NewTabSearchProps {
  /** Ask AI is offered only while AI elements are shown. */
  readonly aiAvailable: boolean
}

/**
 * The page's input, with an explicit mode: Web (a URL or a search, classified by main like
 * the address bar, with the same hint) or Ask AI, which opens the AI sidebar (a WIP
 * placeholder; the typed question is not sent anywhere).
 */
export function NewTabSearch({ aiAvailable }: NewTabSearchProps) {
  const [chosenMode, setMode] = useState<InputMode>('web')
  const mode: InputMode = aiAvailable ? chosenMode : 'web'
  const [text, setText] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const engine = useSearchEngine()
  const hintId = useId()

  const hint =
    mode === 'ai'
      ? 'Ask Dainamo'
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

  // Opens the sidebar only: nothing the user typed leaves this page until AI exists.
  const submitToAi = () => {
    if (bridge === undefined) return
    bridge.newTab.openAiSidebar().then(
      () => {
        setNote('Opened the AI sidebar. Asking questions arrives in a later version.')
      },
      (error: unknown) => {
        console.error('[newtab] could not open the AI sidebar', error)
        setNote('Ask AI is not available yet. AI features arrive in a later version.')
      },
    )
  }

  const switchMode = (next: InputMode) => {
    setMode(next)
    setNote(null)
    setRefused(false)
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
          data-testid="newtab-input"
          aria-label={mode === 'ai' ? 'Ask Dainamo' : 'Search the web or enter an address'}
          aria-describedby={hintId}
          placeholder={
            mode === 'ai' ? 'Ask Dainamo anything…' : 'Search the web or enter an address'
          }
          value={text}
          maxLength={8192}
          spellCheck={false}
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-text outline-none placeholder:text-text-subtle"
          onChange={(event) => {
            setText(event.target.value)
            setNote(null)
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
      <div className="mt-2.5 flex min-h-5 items-center justify-center gap-2 px-4 text-[12px]">
        {note !== null ? (
          <p role="status" data-testid="newtab-ai-note" className="text-text-muted">
            {note}{' '}
            <span className="ml-1 rounded border border-border px-1.5 py-px text-[10px] font-medium tracking-wide text-text-subtle">
              WIP
            </span>
          </p>
        ) : refused ? (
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
              <kbd className="inline-flex items-center gap-1 rounded border border-border bg-surface-2/80 px-1.5 py-px font-sans text-[11px] text-text-muted">
                <CornerDownLeft size={11} strokeWidth={2} aria-hidden="true" />
                Enter
              </kbd>
              <span data-testid="newtab-hint-text">{hint}</span>
            </p>
          )
        )}
      </div>
    </div>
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
