import { AlertCircle, Check, Copy, FileText, List, RotateCcw, TextQuote } from 'lucide-react'
import type { ChatMessageAttachment, ChatMessageState } from '@shared/ipc/contract'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import { useFlash } from '../../../ui/hooks/use-flash'
import { Markdown } from '../../../ui/markdown/Markdown'
import {
  copyChatText,
  openChatLink,
  openModelSettings,
  regenerateAnswer,
  setLinkPreview,
} from '../../state/chat'
import { charactersText, failureCopy, researchProgressText, tabsText } from './chat-copy'
import { ResearchLabel, ResearchSources, useResearchCitations } from './ResearchSources'

/**
 * One message. The user's text is shown as typed (plain text); an answer is model output,
 * rendered as limited Markdown (D-117).
 */
export function ChatMessage({
  message,
  isLast,
  canRegenerate,
}: {
  readonly message: ChatMessageState
  readonly isLast: boolean
  readonly canRegenerate: boolean
}) {
  // Hooks run before the role branch (the same on every render of this message).
  const citations = useResearchCitations(message.id, message.research)
  if (message.role === 'user') {
    return (
      <div data-testid="chat-message" data-role="user" className="group flex flex-col items-end">
        {message.attachments.map((attachment, index) =>
          attachment.kind === 'tab-list' ? (
            // A message's attachments never change or move.
            <SentTabList key={index} attachment={attachment} />
          ) : (
            <SentAttachment key={index} attachment={attachment} />
          ),
        )}
        <div className="max-w-[92%] rounded-lg border border-border bg-surface-2 px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-text [overflow-wrap:anywhere]">
          {message.text}
        </div>
        <div className="mt-0.5 flex h-6 opacity-0 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100">
          <CopyButton text={message.text} label="Copy message" />
        </div>
      </div>
    )
  }

  const streaming = message.status === 'streaming'
  const { research } = message
  const progress = streaming ? (research?.progress ?? null) : null
  return (
    <div
      data-testid="chat-message"
      data-role="assistant"
      data-status={message.status}
      className="group flex flex-col"
      aria-busy={streaming}
    >
      {message.model !== null && (
        <span className="mb-1 truncate text-[11px] text-text-subtle">
          {message.model.modelName}
          {message.model.location === 'remote' ? ` · ${message.model.providerName}` : ''}
        </span>
      )}
      {research !== null && <ResearchLabel research={research} />}
      {progress !== null && (
        <span
          data-testid="chat-research-progress"
          data-phase={progress.phase}
          className="mb-1 text-[12px] text-text-muted"
        >
          {researchProgressText(progress)}
        </span>
      )}
      {message.text !== '' && (
        <Markdown
          source={message.text}
          streaming={message.status === 'streaming'}
          onOpenLink={openChatLink}
          onCopy={copyChatText}
          onLinkPreview={setLinkPreview}
          {...(citations !== undefined && { citations })}
          className="text-[13px] leading-relaxed text-text"
        />
      )}
      {streaming && message.text === '' && progress === null && (
        <span data-testid="chat-thinking" className="text-[13px] text-text-subtle">
          Thinking…
        </span>
      )}
      {research !== null && (
        <ResearchSources messageId={message.id} research={research} ended={!streaming} />
      )}
      {message.status === 'stopped' && (
        <span data-testid="chat-stopped" className="mt-1.5 text-[12px] text-text-subtle">
          Stopped
        </span>
      )}
      {message.truncated && (
        <span className="mt-1.5 text-[12px] text-text-subtle">
          The answer was cut off at its length limit.
        </span>
      )}
      {message.error !== null && (
        <div
          data-testid="chat-error"
          data-code={message.error.code}
          role="alert"
          className="mt-2 flex gap-2.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5"
        >
          <AlertCircle
            size={15}
            strokeWidth={1.75}
            aria-hidden="true"
            className="mt-px shrink-0 text-danger"
          />
          <ErrorText code={message.error.code} detail={message.error.detail} message={message} />
        </div>
      )}
      {!streaming && (
        <div
          className={cx(
            'mt-1 flex h-6 items-center gap-0.5 transition-opacity duration-100',
            isLast
              ? 'opacity-100'
              : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
          )}
        >
          {message.text !== '' && <CopyButton text={message.text} label="Copy answer" />}
          {isLast && canRegenerate && (
            <IconButton
              data-testid="chat-regenerate"
              label={message.error === null ? 'Regenerate the answer' : 'Try again'}
              className="size-6"
              onClick={regenerateAnswer}
            >
              <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          )}
        </div>
      )}
    </div>
  )
}

function ErrorText({
  code,
  detail,
  message,
}: {
  readonly code: NonNullable<ChatMessageState['error']>['code']
  readonly detail: string
  readonly message: ChatMessageState
}) {
  const copy = failureCopy(code, message.model)
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[12px] leading-relaxed">
      <span className="font-medium text-text">{copy.title}</span>
      <span className="text-text-muted">{copy.hint}</span>
      {detail !== '' && <span className="text-text-subtle [overflow-wrap:anywhere]">{detail}</span>}
      {copy.settings && (
        <Button className="mt-1 h-7 self-start px-2.5 text-[12px]" onClick={openModelSettings}>
          Open AI settings
        </Button>
      )}
    </div>
  )
}

function CopyButton({ text, label }: { readonly text: string; readonly label: string }) {
  const [copied, flashCopied] = useFlash(1500)
  return (
    <IconButton
      data-testid="chat-copy"
      label={copied ? 'Copied' : label}
      className="size-6"
      onClick={() => {
        void copyChatText(text).then((done) => {
          if (done) flashCopied()
        })
      }}
    >
      {copied ? (
        <Check size={13} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
      )}
    </IconButton>
  )
}

type SentPage = Extract<ChatMessageAttachment, { kind: 'page' | 'selection' }>

/** The "My open tabs" a sent message carried (P3-2): how many tabs, and on request each line. */
function SentTabList({
  attachment,
}: {
  readonly attachment: Extract<ChatMessageAttachment, { kind: 'tab-list' }>
}) {
  return (
    <details
      data-testid="chat-message-tab-list"
      className="mb-1 max-w-[92%] rounded-md border border-border bg-surface-1 px-2 py-1 text-[11px] text-text-muted"
    >
      <summary className="flex cursor-default items-center gap-1.5">
        <List size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        Open tabs: titles and addresses of {tabsText(attachment.tabs.length)}
      </summary>
      <ol className="mt-1 max-h-40 list-none overflow-y-auto leading-relaxed">
        {attachment.tabs.map((tab, index) => (
          // Lines can repeat; the list never changes.
          <li key={index} className="[overflow-wrap:anywhere] [unicode-bidi:plaintext]">
            {index + 1}. {tab.title === '' ? '(no title)' : tab.title}
            {tab.address !== '' && ` — ${tab.address}`}
          </li>
        ))}
      </ol>
    </details>
  )
}

/** What a sent message carried from a page (P2-3): its title, address and size. */
function SentAttachment({ attachment }: { readonly attachment: SentPage }) {
  const page = attachment.kind === 'page'
  const Icon = page ? FileText : TextQuote
  return (
    <>
      <SentAttachmentLine attachment={attachment} page={page} Icon={Icon} />
      {attachment.quote !== null && (
        <blockquote
          data-testid="chat-message-quote"
          tabIndex={0}
          aria-label="The selected text that was sent"
          className="mb-1 max-h-32 max-w-[92%] overflow-y-auto rounded-md border-l-2 border-border-strong bg-surface-1 px-2 py-1 text-[12px] leading-relaxed whitespace-pre-wrap text-text-muted [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
        >
          {attachment.quote}
        </blockquote>
      )}
    </>
  )
}

function SentAttachmentLine({
  attachment,
  page,
  Icon,
}: {
  readonly attachment: SentPage
  readonly page: boolean
  readonly Icon: typeof FileText
}) {
  return (
    <div
      data-testid="chat-message-attachment"
      data-kind={attachment.kind}
      title={attachment.url}
      className="mb-1 flex max-w-[92%] items-center gap-1.5 rounded-md border border-border bg-surface-1 px-2 py-1 text-[11px] text-text-muted"
    >
      <Icon size={12} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate [unicode-bidi:plaintext]">
        {page ? 'Page: ' : 'Selection from: '}
        {attachment.title}
      </span>
      <span className="shrink-0 text-text-subtle">
        · {charactersText(attachment.chars)}
        {attachment.truncated ? ' (cut)' : ''}
      </span>
    </div>
  )
}
