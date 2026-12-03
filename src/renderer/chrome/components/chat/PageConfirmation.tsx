import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Cloud } from 'lucide-react'
import type { ChatConfirmation } from '@shared/ipc/contract'
import { Button } from '../../../ui/components/Button'
import { cancelSend, confirmSend } from '../../state/chat'
import { confirmationQuestion } from './chat-copy'

/**
 * "Send this page's text to <provider>?" (P2-3, D-122): shown before page text first goes to
 * a remote provider. It names the provider; "Don't ask again for <provider>" is offered
 * outside private windows only. Cancel takes the focus (an Enter meant for the input, or
 * held down, must not send page text off the device); a repeated key never confirms; Esc
 * cancels.
 */
export function PageConfirmation({ confirmation }: { readonly confirmation: ChatConfirmation }) {
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const rememberId = useId()
  const { providerName, canRemember } = confirmation

  useEffect(() => {
    cancel.current?.focus()
  }, [confirmation.id])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    // Not the chat's Esc (stop): this card only.
    event.preventDefault()
    event.stopPropagation()
    cancelSend(confirmation.id)
  }

  return (
    <div
      data-testid="chat-confirmation"
      role="alertdialog"
      aria-labelledby={titleId}
      className="mb-2 flex flex-col gap-2 rounded-lg border border-accent/40 bg-surface-2 px-3 py-2.5"
      onKeyDown={onKeyDown}
    >
      <p
        id={titleId}
        data-testid="chat-confirmation-question"
        className="flex items-start gap-1.5 text-[13px] font-medium text-text"
      >
        <Cloud
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-accent"
        />
        <span className="[unicode-bidi:plaintext]">
          {confirmationQuestion(confirmation.content, providerName)}
        </span>
      </p>
      <p className="text-[12px] leading-relaxed text-text-muted">
        Its title, address and text leave this computer for {providerName}. Local models never ask.
      </p>
      {canRemember ? (
        <label
          htmlFor={rememberId}
          className="flex items-center gap-2 text-[12px] text-text-muted select-none"
        >
          <input
            id={rememberId}
            type="checkbox"
            data-testid="chat-confirmation-remember"
            checked={remember}
            className="size-3.5 accent-[var(--accent)]"
            onChange={(event) => {
              setRemember(event.target.checked)
            }}
          />
          Don’t ask again for {providerName}
        </label>
      ) : (
        <p data-testid="chat-confirmation-private" className="text-[12px] text-text-subtle">
          Private window: you’ll be asked each time.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          ref={cancel}
          data-testid="chat-confirmation-cancel"
          className="h-7 px-2.5 text-[12px]"
          onClick={() => {
            cancelSend(confirmation.id)
          }}
        >
          Cancel
        </Button>
        <Button
          data-testid="chat-confirmation-send"
          variant="primary"
          className="h-7 px-2.5 text-[12px]"
          disabled={busy}
          onKeyDown={(event) => {
            // A key held down (auto-repeat) never confirms: only a deliberate press does.
            if (event.repeat) event.preventDefault()
          }}
          onClick={() => {
            setBusy(true)
            void confirmSend(confirmation.id, canRemember && remember).finally(() => {
              setBusy(false)
            })
          }}
        >
          Send to {providerName}
        </Button>
      </div>
    </div>
  )
}
