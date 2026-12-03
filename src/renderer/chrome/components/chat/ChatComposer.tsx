import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUp, Cloud, HardDrive, Square } from 'lucide-react'
import { CHAT_LIMITS } from '@shared/chat'
import type { ChatSnapshot } from '@shared/ipc/contract'
import { cx } from '../../../ui/cx'
import { newChat, sendMessage, setDraft, stopAnswer, useChat } from '../../state/chat'
import { destinationOf, sendNotice } from './chat-copy'
import { ModelPicker } from './ModelPicker'

/** Tallest the input grows before it scrolls. */
const MAX_INPUT_HEIGHT = 160

/** The focus request this window's input has handled (the sidebar remounts it on open). */
let handledFocusRequest = 0

/**
 * The message input: Enter sends, Shift+Enter starts a new line, Esc stops a streaming answer.
 * Under it, the model picker and where messages go (D-118).
 */
export function ChatComposer({ snapshot }: { readonly snapshot: ChatSnapshot }) {
  const draft = useChat((state) => state.draft)
  const draftNotice = useChat((state) => state.draftNotice)
  const focusRequest = useChat((state) => state.focusRequest)
  const [notice, setNotice] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const { model, streaming, full, hasProviders } = snapshot
  const disabled = model === null || full
  const noModel = model === null

  useEffect(() => {
    if (focusRequest === handledFocusRequest) return
    handledFocusRequest = focusRequest
    input.current?.focus()
  }, [focusRequest])

  // Grows with its text, up to a limit.
  useLayoutEffect(() => {
    const element = input.current
    if (element === null) return
    element.style.height = 'auto'
    element.style.height = `${String(Math.min(element.scrollHeight, MAX_INPUT_HEIGHT))}px`
  }, [draft])

  const send = () => {
    if (streaming || disabled || draft.trim() === '') return
    const text = draft
    void sendMessage(text).then((outcome) => {
      setNotice(sendNotice(outcome))
      if (outcome === 'sent' && useChat.getState().draft === text) setDraft('')
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    } else if (event.key === 'Escape' && streaming) {
      event.preventDefault()
      stopAnswer()
    }
  }

  const placeholder =
    model === null
      ? hasProviders
        ? 'Choose a model to start chatting'
        : 'Set up a model to start chatting'
      : full
        ? 'This chat is full'
        : `Ask ${model.modelName}…`
  const remaining = CHAT_LIMITS.maxInputLength - draft.length

  return (
    <div className="shrink-0 border-t border-border px-3 pt-2.5 pb-2">
      {full && (
        <div className="mb-2 flex items-center justify-between gap-2 text-[12px] text-text-muted">
          <span>This chat reached its length limit.</span>
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 font-medium text-accent hover:bg-surface-3"
            onClick={newChat}
          >
            New chat
          </button>
        </div>
      )}
      <div
        className={cx(
          'flex items-end gap-2 rounded-lg border border-border bg-surface-2 py-1.5 pr-1.5 pl-3',
          'focus-within:border-border-strong',
          full && 'opacity-60',
        )}
      >
        <textarea
          ref={input}
          data-testid="chat-input"
          aria-label="Message"
          aria-describedby={noModel ? 'chat-no-model-text' : undefined}
          rows={1}
          value={draft}
          maxLength={CHAT_LIMITS.maxInputLength}
          // Stays focusable without a model (the shortcut lands here, a draft can wait for
          // the setup); only sending is off.
          readOnly={full}
          placeholder={placeholder}
          className="max-h-40 min-h-6 flex-1 resize-none bg-transparent py-0.5 text-[13px] leading-relaxed text-text outline-none placeholder:text-text-subtle"
          onChange={(event) => {
            setDraft(event.target.value)
            setNotice(null)
          }}
          onKeyDown={onKeyDown}
        />
        {streaming ? (
          <button
            type="button"
            data-testid="chat-stop"
            aria-label="Stop the answer (Esc)"
            title="Stop (Esc)"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-3 text-text transition-colors duration-100 hover:bg-border-strong"
            onClick={stopAnswer}
          >
            <Square size={11} strokeWidth={2.5} fill="currentColor" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            data-testid="chat-send"
            aria-label="Send (Enter)"
            title="Send (Enter)"
            disabled={disabled || draft.trim() === ''}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-accent-contrast transition-colors duration-100 hover:bg-accent-hover disabled:bg-surface-3 disabled:text-text-subtle"
            onClick={send}
          >
            <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>
      {(notice ?? draftNotice) !== null && (
        <p data-testid="chat-notice" role="status" className="mt-1.5 text-[12px] text-text-muted">
          {notice ?? draftNotice}
        </p>
      )}
      {remaining < 1000 && (
        <p className="mt-1 text-right text-[11px] text-text-subtle">
          {remaining.toLocaleString()} characters left
        </p>
      )}
      {model === null && hasProviders && (
        <div className="mt-1.5 flex min-w-0 items-center gap-2">
          <ModelPicker model={null} />
        </div>
      )}
      {model !== null && (
        <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2">
          <ModelPicker model={model} />
          <span
            data-testid="chat-destination"
            className={cx(
              'flex min-w-0 shrink items-center gap-1 truncate text-[11px]',
              model.location === 'remote' ? 'text-accent' : 'text-text-subtle',
            )}
          >
            {model.location === 'remote' ? (
              <Cloud size={11} strokeWidth={2} aria-hidden="true" className="shrink-0" />
            ) : (
              <HardDrive size={11} strokeWidth={2} aria-hidden="true" className="shrink-0" />
            )}
            <span className="truncate">{destinationOf(model)}</span>
          </span>
        </div>
      )}
    </div>
  )
}
