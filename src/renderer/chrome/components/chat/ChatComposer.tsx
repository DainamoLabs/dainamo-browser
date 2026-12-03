import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import {
  ArrowUp,
  BookOpenCheck,
  Cloud,
  CopyPlus,
  FilePlus2,
  HardDrive,
  List,
  ListCollapse,
  Square,
} from 'lucide-react'
import { CHAT_LIMITS } from '@shared/chat'
import type { ChatSnapshot } from '@shared/ipc/contract'
import { cx } from '../../../ui/cx'
import {
  attachPage,
  attachTabList,
  closeTabPicker,
  newChat,
  openTabPicker,
  sendMessage,
  setDraft,
  setNotice,
  setResearchMode,
  stopAnswer,
  summarizePage,
  useChat,
} from '../../state/chat'
import { destinationOf, researchPlanText, sendNotice } from './chat-copy'
import { HubModelStatus } from './HubControls'
import { ModelPicker } from './ModelPicker'
import { PageAttachmentChip } from './PageAttachmentChip'
import { PageConfirmation } from './PageConfirmation'
import { TabListChip } from './TabListChip'
import { TabPicker } from './TabPicker'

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
  const notice = useChat((state) => state.notice)
  const readingPage = useChat((state) => state.readingPage)
  const picker = useChat((state) => state.picker)
  const researchMode = useChat((state) => state.researchMode)
  const input = useRef<HTMLTextAreaElement>(null)
  const { model, streaming, full, hasProviders, attachments, confirmation } = snapshot
  // Research (P3-3): main offers it with two or more pages attached and nothing else.
  const researchPlan = snapshot.research
  const researching = researchMode && researchPlan !== null && !researchPlan.blocked
  const [first] = attachments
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
      {confirmation !== null ? (
        <PageConfirmation key={confirmation.id} confirmation={confirmation} />
      ) : (
        <>
          {attachments.length > 0 && (
            <div
              data-testid="chat-attachments"
              role="group"
              aria-label="Attached to your next message"
              className="max-h-72 overflow-y-auto"
            >
              {attachments.map((attachment) =>
                attachment.kind === 'tab-list' ? (
                  <TabListChip key={attachment.id} attachment={attachment} />
                ) : (
                  <PageAttachmentChip key={attachment.id} attachment={attachment} />
                ),
              )}
            </div>
          )}
          {picker !== null && (
            <TabPicker
              picker={picker}
              pagesAttached={attachments.filter((item) => item.kind === 'page').length}
            />
          )}
          <PageActions disabled={readingPage || full} pickerOpen={picker !== null} />
          {researchPlan !== null && model !== null && (
            <div className="mb-1.5 flex flex-col gap-1" data-testid="chat-research">
              <button
                type="button"
                data-testid="chat-research-toggle"
                aria-pressed={researching}
                disabled={researchPlan.blocked || full || streaming}
                title="Answer from the attached pages, citing each one by number"
                className={cx(
                  'inline-flex h-6 items-center gap-1 self-start rounded-md border px-1.5 text-[11px]',
                  'transition-colors duration-100 disabled:pointer-events-none disabled:opacity-50',
                  researching
                    ? 'border-accent/50 bg-accent/10 text-accent'
                    : 'border-border text-text-muted hover:bg-surface-3 hover:text-text',
                )}
                onClick={() => {
                  setResearchMode(!researching)
                }}
              >
                <BookOpenCheck size={12} strokeWidth={1.75} aria-hidden="true" />
                Research with sources
              </button>
              {researchPlan.blocked ? (
                <p className="text-[11px] text-text-subtle">
                  Research uses attached pages only. Remove the selection or tab list to use it.
                </p>
              ) : (
                researching && (
                  <p
                    data-testid="chat-research-plan"
                    className={cx(
                      'text-[11px]',
                      model.location === 'remote' ? 'text-accent' : 'text-text-subtle',
                    )}
                  >
                    {researchPlanText(researchPlan, model)}
                  </p>
                )
              )}
            </div>
          )}
        </>
      )}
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
          placeholder={
            researching
              ? 'Ask a question to research across these pages…'
              : first !== undefined && model !== null && !full
                ? attachments.length > 1
                  ? 'Ask about what is attached…'
                  : first.kind === 'page'
                    ? 'Ask about this page…'
                    : first.kind === 'selection'
                      ? 'Ask about the selection…'
                      : 'Ask about your open tabs…'
                : placeholder
          }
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
            aria-label={researching ? 'Research (Enter)' : 'Send (Enter)'}
            title={researching ? 'Research (Enter)' : 'Send (Enter)'}
            disabled={disabled || draft.trim() === ''}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-accent-contrast transition-colors duration-100 hover:bg-accent-hover disabled:bg-surface-3 disabled:text-text-subtle"
            onClick={send}
          >
            <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>
      {(notice?.text ?? draftNotice) !== null && (
        <p
          key={notice?.id ?? 'draft'}
          data-testid="chat-notice"
          role="status"
          className="mt-1.5 text-[12px] text-text-muted"
        >
          {notice?.text ?? draftNotice}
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
      {model !== null && <HubModelStatus model={model} />}
    </div>
  )
}

/**
 * Page actions (P2-3): attach the active tab's page to the next message, or have it
 * summarized. Main reads the page only on these clicks (D-120).
 */
function PageActions({
  disabled,
  pickerOpen,
}: {
  readonly disabled: boolean
  readonly pickerOpen: boolean
}) {
  const button =
    'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-text-muted transition-colors duration-100 hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-50'
  return (
    <div
      className="mb-1.5 flex flex-wrap items-center gap-1"
      role="group"
      aria-label="Pages and tabs"
    >
      <button
        type="button"
        data-testid="chat-attach-page"
        className={button}
        disabled={disabled}
        title="Attach this page's text to your next message"
        onClick={() => {
          void attachPage()
        }}
      >
        <FilePlus2 size={12} strokeWidth={1.75} aria-hidden="true" />
        Ask about this page
      </button>
      <button
        type="button"
        data-testid="chat-summarize-page"
        className={button}
        disabled={disabled}
        title="Send this page's text with a request to summarize it"
        onClick={() => {
          void summarizePage()
        }}
      >
        <ListCollapse size={12} strokeWidth={1.75} aria-hidden="true" />
        Summarize page
      </button>
      <button
        type="button"
        data-testid="chat-add-tabs"
        className={button}
        disabled={disabled}
        aria-expanded={pickerOpen}
        title="Choose tabs of this window whose text goes with your next message"
        onClick={() => {
          if (pickerOpen) closeTabPicker()
          else openTabPicker()
        }}
      >
        <CopyPlus size={12} strokeWidth={1.75} aria-hidden="true" />
        Add tabs
      </button>
      <button
        type="button"
        data-testid="chat-attach-tab-list"
        className={button}
        disabled={disabled}
        title="Attach the titles and addresses of this window's tabs (no page text)"
        onClick={() => {
          void attachTabList()
        }}
      >
        <List size={12} strokeWidth={1.75} aria-hidden="true" />
        My open tabs
      </button>
    </div>
  )
}
