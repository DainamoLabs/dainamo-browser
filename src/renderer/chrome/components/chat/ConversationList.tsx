import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Pencil, Search, Settings2, Trash2 } from 'lucide-react'
import { CONVERSATION_LIMITS } from '@shared/chat'
import type { ConversationSummary } from '@shared/ipc/contract'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import {
  deleteConversation,
  loadHistory,
  loadMoreHistory,
  openConversation,
  openModelSettings,
  renameConversation,
  setHistoryQuery,
  showHistory,
  useChat,
} from '../../state/chat'
import { conversationTime } from './conversation-time'

const OPEN_BUTTON = '[data-chat-history-open]'

/** A saved chat's title as shown (a stored title may be empty). */
const titleOf = (item: ConversationSummary) => (item.title === '' ? 'Untitled chat' : item.title)

/**
 * The saved chats (P3-1, D-138): newest first, searchable (titles and message text), paged.
 * A chat opens here (moving from another window that shows it); each can be renamed or
 * deleted, after a confirmation. Titles and text are untrusted and shown as text only. Arrow
 * keys move between chats, Esc goes back to the chat.
 */
export function ConversationList() {
  const history = useChat((state) => state.history)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  // Rows say "Today" or "Yesterday" relative to when the list was shown.
  const [now] = useState(() => Date.now())

  useEffect(() => {
    search.current?.focus()
  }, [])

  const moveFocus = (step: 1 | -1 | 'first') => {
    const buttons = [...(list.current?.querySelectorAll<HTMLElement>(OPEN_BUTTON) ?? [])]
    if (buttons.length === 0) return
    const index = buttons.findIndex((button) => button === document.activeElement)
    const next =
      step === 'first'
        ? 0
        : index === -1
          ? 0
          : Math.min(Math.max(index + step, 0), buttons.length - 1)
    buttons[next]?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      showHistory(false)
    }
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement
    if (!target.matches(OPEN_BUTTON)) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveFocus('first')
    }
  }

  const empty = history.status === 'ready' && history.items.length === 0

  return (
    <div data-testid="chat-history" className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="shrink-0 border-b border-border px-3 py-2">
        <div className="relative">
          <Search
            size={14}
            strokeWidth={1.75}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-text-subtle"
          />
          <input
            ref={search}
            type="search"
            data-testid="chat-history-search"
            aria-label="Search chats"
            placeholder="Search chats"
            maxLength={CONVERSATION_LIMITS.maxSearchLength}
            value={history.query}
            disabled={!history.saving}
            className="h-8 w-full rounded-md border border-border bg-surface-2 pr-2 pl-8 text-[13px] text-text outline-none placeholder:text-text-subtle focus:border-accent/50 disabled:opacity-50"
            onChange={(event) => {
              setHistoryQuery(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                moveFocus('first')
              }
            }}
          />
        </div>
      </div>
      {history.error !== null && (
        <p
          role="alert"
          data-testid="chat-history-error"
          className="mx-3 mt-2 rounded-md border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[12px] text-danger"
        >
          {history.error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {!history.saving ? (
          <div
            data-testid="chat-history-off"
            className="mx-1 mt-2 flex flex-col gap-2.5 rounded-lg border border-border bg-surface-2/60 px-3.5 py-3"
          >
            <p className="text-[13px] font-medium text-text">Saving chats is off</p>
            <p className="text-[12px] leading-relaxed text-text-muted">
              Chats are kept only until you close their window. Turn on “Save AI conversations” in
              Settings → AI to keep them on this device.
            </p>
            <Button className="self-start" onClick={openModelSettings}>
              <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
              Open Settings
            </Button>
          </div>
        ) : history.status === 'failed' ? (
          <div className="mx-1 mt-2 flex flex-col gap-2 text-[12px] text-text-muted">
            <p role="alert">Saved chats could not be loaded.</p>
            <Button className="self-start" onClick={() => void loadHistory()}>
              Try again
            </Button>
          </div>
        ) : history.status !== 'ready' ? (
          <p role="status" className="mx-1 mt-2 text-[12px] text-text-subtle">
            Loading…
          </p>
        ) : empty ? (
          <p data-testid="chat-history-empty" className="mx-1 mt-2 text-[12px] text-text-subtle">
            {history.query.trim() === ''
              ? 'No saved chats yet. Chats you start in this sidebar are saved on this device.'
              : 'No chats match your search.'}
          </p>
        ) : (
          <ul
            ref={list}
            aria-label="Saved chats"
            data-testid="chat-history-list"
            className="flex flex-col gap-0.5"
            onKeyDown={onListKeyDown}
          >
            {history.items.map((item) => (
              <ConversationRow key={item.id} item={item} now={now} />
            ))}
          </ul>
        )}
        {history.saving && history.next !== null && (
          <Button
            data-testid="chat-history-more"
            className="mx-1 mt-2"
            disabled={history.loadingMore}
            onClick={() => void loadMoreHistory()}
          >
            {history.loadingMore ? 'Loading…' : 'Show more'}
          </Button>
        )}
      </div>
      {history.saving && (
        <p className="shrink-0 border-t border-border px-3.5 py-2 text-[11px] leading-relaxed text-text-subtle">
          Saved on this device, with any page text they include. Delete all in Settings → AI, or
          with Clear browsing data.
        </p>
      )}
    </div>
  )
}

function ConversationRow({
  item,
  now,
}: {
  readonly item: ConversationSummary
  readonly now: number
}) {
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view')
  const [busy, setBusy] = useState(false)
  const title = titleOf(item)
  const details = [
    conversationTime(item.updatedAt, now),
    item.messageCount === 1 ? '1 message' : `${String(item.messageCount)} messages`,
    ...(item.current ? ['This chat'] : item.openElsewhere ? ['Open in another window'] : []),
  ].join(' · ')

  if (mode === 'rename') {
    return (
      <li data-testid="chat-history-item" className="rounded-md bg-surface-2 px-2 py-1.5">
        <RenameForm
          initial={item.title}
          busy={busy}
          onCancel={() => {
            setMode('view')
          }}
          onSave={(next) => {
            setBusy(true)
            void renameConversation(item.id, next).then((done) => {
              setBusy(false)
              if (done) setMode('view')
            })
          }}
        />
      </li>
    )
  }

  if (mode === 'delete') {
    return (
      <li data-testid="chat-history-item" className="rounded-md bg-surface-2 px-2.5 py-2">
        <DeleteConfirmation
          title={title}
          busy={busy}
          onCancel={() => {
            setMode('view')
          }}
          onDelete={() => {
            setBusy(true)
            void deleteConversation(item.id).then((done) => {
              setBusy(false)
              if (!done) setMode('view')
            })
          }}
        />
      </li>
    )
  }

  return (
    <li
      data-testid="chat-history-item"
      data-current={item.current}
      className={cx(
        'group flex items-center rounded-md transition-colors duration-100',
        'focus-within:bg-surface-2 hover:bg-surface-2',
        item.current && 'bg-surface-2/70',
      )}
    >
      <button
        type="button"
        data-chat-history-open=""
        data-testid="chat-history-open"
        aria-current={item.current ? 'true' : undefined}
        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md px-2.5 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
        onClick={() => void openConversation(item.id)}
      >
        <span
          data-testid="chat-history-title"
          className="w-full truncate text-[13px] text-text [unicode-bidi:plaintext]"
        >
          {title}
        </span>
        <span className="w-full truncate text-[11px] text-text-subtle">{details}</span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5 pr-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton
          data-testid="chat-history-rename"
          label={`Rename “${title}”`}
          tooltip="Rename"
          onClick={() => {
            setMode('rename')
          }}
        >
          <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton
          data-testid="chat-history-delete"
          label={`Delete “${title}”`}
          tooltip="Delete"
          onClick={() => {
            setMode('delete')
          }}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </li>
  )
}

function RenameForm({
  initial,
  busy,
  onCancel,
  onSave,
}: {
  readonly initial: string
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onSave: (title: string) => void
}) {
  const [value, setValue] = useState(initial)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  return (
    <form
      className="flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (value.trim() !== '' && !busy) onSave(value)
      }}
    >
      <label htmlFor={id} className="sr-only">
        Chat name
      </label>
      <input
        ref={input}
        id={id}
        data-testid="chat-history-rename-input"
        value={value}
        maxLength={CONVERSATION_LIMITS.maxTitleLength}
        disabled={busy}
        className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none focus:border-accent/50 [unicode-bidi:plaintext]"
        onChange={(event) => {
          setValue(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onCancel()
          }
        }}
      />
      <Button
        type="submit"
        data-testid="chat-history-rename-save"
        className="h-7 px-2.5"
        disabled={busy || value.trim() === ''}
      >
        Save
      </Button>
    </form>
  )
}

function DeleteConfirmation({
  title,
  busy,
  onCancel,
  onDelete,
}: {
  readonly title: string
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onDelete: () => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const questionId = useId()

  useEffect(() => {
    // Cancel takes the focus: an Enter meant for something else deletes nothing.
    cancel.current?.focus()
  }, [])

  return (
    <div
      role="alertdialog"
      aria-labelledby={questionId}
      data-testid="chat-history-delete-confirmation"
      className="flex flex-col gap-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <p id={questionId} className="text-[12px] leading-relaxed text-text">
        Delete <span className="font-medium [unicode-bidi:plaintext]">“{title}”</span>? Its messages
        and any page text in it are removed from this device.
      </p>
      <div className="flex gap-2">
        <Button
          variant="danger"
          data-testid="chat-history-delete-confirm"
          className="h-7 px-2.5"
          disabled={busy}
          onClick={onDelete}
        >
          Delete
        </Button>
        <Button ref={cancel} className="h-7 px-2.5" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
