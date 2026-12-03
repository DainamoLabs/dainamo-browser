import { useId, useState } from 'react'
import { ChevronDown, List, X } from 'lucide-react'
import type { ChatAttachment } from '@shared/ipc/contract'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import { removeAttachment } from '../../state/chat'
import { tabsText } from './chat-copy'

/**
 * "My open tabs" attached to the next message (P3-2, D-142): how many tabs, and on request
 * every line exactly as it will be sent (title and stripped address, never page text). Titles
 * are the pages' own, so everything is shown as plain text.
 */
export function TabListChip({
  attachment,
}: {
  readonly attachment: Extract<ChatAttachment, { kind: 'tab-list' }>
}) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const { tabs, leftOut } = attachment
  return (
    <div
      data-testid="chat-tab-list"
      className="mb-2 rounded-lg border border-border bg-surface-2/60 text-[12px]"
    >
      <div className="flex items-start gap-2 py-1.5 pr-1 pl-2.5">
        <List
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-text-muted"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-text">My open tabs</span>
          <span data-testid="chat-tab-list-size" className="text-[11px] text-text-muted">
            Titles and addresses of {tabsText(tabs.length)}, no page text
            {leftOut > 0 && ` (${tabsText(leftOut)} left out)`}
          </span>
        </div>
        <button
          type="button"
          data-testid="chat-tab-list-toggle"
          aria-expanded={open}
          aria-controls={listId}
          className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-text-muted hover:bg-surface-3 hover:text-text"
          onClick={() => {
            setOpen((value) => !value)
          }}
        >
          Show
          <ChevronDown
            size={12}
            strokeWidth={2}
            aria-hidden="true"
            className={cx('transition-transform duration-100', open && 'rotate-180')}
          />
        </button>
        <IconButton
          data-testid="chat-tab-list-remove"
          label="Remove the tab list"
          className="size-6"
          onClick={() => {
            removeAttachment(attachment.id)
          }}
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      {open && (
        <ol
          id={listId}
          data-testid="chat-tab-list-items"
          tabIndex={0}
          aria-label="The tab titles and addresses that will be sent"
          className="max-h-48 list-none overflow-y-auto border-t border-border px-2.5 py-2 text-[11px] leading-relaxed text-text-muted"
        >
          {tabs.map((tab, index) => (
            <li
              // Lines can repeat, and the list never changes (a new one is a new attachment).
              key={index}
              data-testid="chat-tab-list-item"
              className="flex min-w-0 gap-1.5"
            >
              <span className="shrink-0 text-text-subtle">{index + 1}.</span>
              <span className="min-w-0 [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
                <span className="text-text">{tab.title === '' ? '(no title)' : tab.title}</span>
                {tab.address !== '' && (
                  <span data-testid="chat-tab-list-address" className="text-text-subtle">
                    {' — '}
                    {tab.address}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
