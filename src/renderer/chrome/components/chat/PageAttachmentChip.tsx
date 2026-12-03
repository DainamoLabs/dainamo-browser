import { useId, useState } from 'react'
import { AlertTriangle, ChevronDown, FileText, TextQuote, X } from 'lucide-react'
import type { ChatAttachment } from '@shared/ipc/contract'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import { reattachTab, removeAttachment } from '../../state/chat'
import { charactersText } from './chat-copy'

/**
 * What is attached to the next message (P2-3, D-121): the page's title and address, how much
 * text, whether it was cut, and the text itself on request: exactly what will be sent. All of
 * it comes from the page, so it is shown as plain text only. A stale chip (the tab moved on)
 * says so; main refuses to send it.
 */
export function PageAttachmentChip({
  attachment,
}: {
  readonly attachment: Extract<ChatAttachment, { kind: 'page' | 'selection' }>
}) {
  const [open, setOpen] = useState(false)
  const previewId = useId()
  const page = attachment.kind === 'page'
  const Icon = page ? FileText : TextQuote
  return (
    <div
      data-testid="chat-attachment"
      data-kind={attachment.kind}
      data-stale={attachment.stale}
      data-tab-id={attachment.tabId}
      className={cx(
        'mb-2 rounded-lg border bg-surface-2/60 text-[12px]',
        attachment.stale ? 'border-danger/40' : 'border-border',
      )}
    >
      <div className="flex items-start gap-2 py-1.5 pr-1 pl-2.5">
        <Icon
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-text-muted"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            data-testid="chat-attachment-title"
            className="truncate font-medium text-text [unicode-bidi:plaintext]"
          >
            {page ? 'This page: ' : 'Selection from: '}
            {attachment.title}
          </span>
          <span
            data-testid="chat-attachment-url"
            className="truncate text-[11px] text-text-subtle [unicode-bidi:plaintext]"
            title={attachment.url}
          >
            {attachment.url}
          </span>
          <span data-testid="chat-attachment-size" className="text-[11px] text-text-muted">
            {charactersText(attachment.chars)}
            {attachment.truncated && (
              <span data-testid="chat-attachment-truncated" data-shared={attachment.shared}>
                {' '}
                {attachment.shared
                  ? '· cut to share the message’s limit with the other attachments'
                  : `· cut to this length (${page ? 'the page is longer' : 'the selection is longer'})`}
              </span>
            )}
          </span>
        </div>
        <button
          type="button"
          data-testid="chat-attachment-preview-toggle"
          aria-expanded={open}
          aria-controls={previewId}
          className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-text-muted hover:bg-surface-3 hover:text-text"
          onClick={() => {
            setOpen((value) => !value)
          }}
        >
          Preview
          <ChevronDown
            size={12}
            strokeWidth={2}
            aria-hidden="true"
            className={cx('transition-transform duration-100', open && 'rotate-180')}
          />
        </button>
        <IconButton
          data-testid="chat-attachment-remove"
          label={page ? 'Remove the page' : 'Remove the selection'}
          className="size-6"
          onClick={() => {
            removeAttachment(attachment.id)
          }}
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      {attachment.stale && (
        <div
          data-testid="chat-attachment-stale"
          role="status"
          className="flex items-center gap-1.5 border-t border-danger/30 px-2.5 py-1.5 text-text-muted"
        >
          <AlertTriangle
            size={12}
            strokeWidth={2}
            aria-hidden="true"
            className="shrink-0 text-danger"
          />
          <span className="flex-1">The tab has moved on from this page, so it won’t be sent.</span>
          {page && (
            <button
              type="button"
              data-testid="chat-attachment-reattach"
              className="rounded-md px-1.5 py-0.5 font-medium text-accent hover:bg-surface-3"
              onClick={() => {
                void reattachTab(attachment.tabId)
              }}
            >
              Attach again
            </button>
          )}
        </div>
      )}
      {open && (
        <pre
          id={previewId}
          data-testid="chat-attachment-preview"
          tabIndex={0}
          aria-label="The text that will be sent"
          className="max-h-48 overflow-y-auto border-t border-border px-2.5 py-2 font-sans text-[11px] leading-relaxed whitespace-pre-wrap text-text-muted [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
        >
          {attachment.text}
        </pre>
      )}
    </div>
  )
}
