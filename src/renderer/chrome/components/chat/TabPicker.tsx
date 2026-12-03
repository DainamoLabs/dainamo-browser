import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Globe, X } from 'lucide-react'
import type { ChatTabChoice } from '@shared/ipc/contract'
import { MAX_PAGES_PER_MESSAGE } from '@shared/page-context'
import { Button } from '../../../ui/components/Button'
import { IconButton } from '../../../ui/components/IconButton'
import { cx } from '../../../ui/cx'
import { attachTabs, closeTabPicker, type TabPickerState } from '../../state/chat'
import { useTabs } from '../../state/tabs'
import { TabIcon } from '../TabIcon'
import { tabAttachNotice, tabsText, unsupportedPageNotice } from './chat-copy'

/**
 * "Add tabs" (P3-2, D-140): this window's tabs, with checkboxes, as main listed them. Nothing
 * is read until "Attach" (main then reads each page itself); an unloaded tab is loaded only
 * by its own "Load and attach". Tabs that cannot be read say why. Esc closes it; the
 * checkboxes and buttons are ordinary focusable controls.
 */
export function TabPicker({
  picker,
  pagesAttached,
}: {
  readonly picker: TabPickerState
  /** Pages the next message already carries (they count toward the limit). */
  readonly pagesAttached: number
}) {
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const titleId = useId()
  const list = useRef<HTMLUListElement>(null)
  const focused = useRef(false)
  const room = Math.max(0, MAX_PAGES_PER_MESSAGE - pagesAttached)
  const selectable = (tab: ChatTabChoice) => tab.reason === null && !tab.unloaded && !tab.attached
  const picked = picker.tabs.filter((tab) => chosen.has(tab.tabId) && selectable(tab))

  // The first choice takes the focus once the list is there.
  useEffect(() => {
    if (picker.status !== 'ready' || focused.current) return
    focused.current = true
    list.current?.querySelector<HTMLElement>('input:not(:disabled), button')?.focus()
  }, [picker.status])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    closeTabPicker()
  }

  const toggle = (tabId: number, on: boolean) => {
    setChosen((current) => {
      const next = new Set(current)
      if (on) next.add(tabId)
      else next.delete(tabId)
      return next
    })
  }

  return (
    <div
      data-testid="chat-tab-picker"
      role="dialog"
      aria-labelledby={titleId}
      className="mb-2 flex flex-col rounded-lg border border-border-strong bg-surface-2 text-[12px]"
      onKeyDown={onKeyDown}
    >
      <div className="flex items-center gap-2 py-1 pr-1 pl-2.5">
        <p id={titleId} className="flex-1 font-medium text-text">
          Add tabs from this window
        </p>
        <IconButton
          data-testid="chat-tab-picker-close"
          label="Close"
          className="size-6"
          onClick={closeTabPicker}
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
      <p className="border-b border-border px-2.5 pb-1.5 text-[11px] leading-relaxed text-text-muted">
        Their text is read when you attach them, and you see it before sending. At most{' '}
        {MAX_PAGES_PER_MESSAGE} pages per message.
      </p>
      {picker.status === 'loading' && (
        <p className="px-2.5 py-2 text-text-muted" role="status">
          Loading tabs…
        </p>
      )}
      {picker.status === 'failed' && (
        <p className="px-2.5 py-2 text-text-muted" role="status">
          The tabs could not be listed. Close this and try again.
        </p>
      )}
      {picker.status === 'ready' && (
        <ul
          ref={list}
          data-testid="chat-tab-choices"
          aria-label="Tabs"
          className="max-h-64 overflow-y-auto py-1"
        >
          {picker.tabs.map((tab) => (
            <TabChoice
              key={tab.tabId}
              tab={tab}
              checked={tab.attached || chosen.has(tab.tabId)}
              disabled={
                !selectable(tab) || picker.busy || (!chosen.has(tab.tabId) && picked.length >= room)
              }
              busy={picker.busy}
              notice={(() => {
                const result = picker.results[tab.tabId]
                return result === undefined ? null : tabAttachNotice(result)
              })()}
              onToggle={toggle}
            />
          ))}
        </ul>
      )}
      <div className="flex items-center justify-end gap-2 border-t border-border px-2.5 py-1.5">
        <span data-testid="chat-tab-picker-count" className="mr-auto text-[11px] text-text-muted">
          {room === 0
            ? 'This message has as many pages as it can carry.'
            : `${String(picked.length)} of up to ${tabsText(room)} chosen`}
        </span>
        <Button className="h-7 px-2.5 text-[12px]" onClick={closeTabPicker}>
          Cancel
        </Button>
        <Button
          data-testid="chat-tab-picker-attach"
          variant="primary"
          className="h-7 px-2.5 text-[12px]"
          disabled={picked.length === 0 || picker.busy}
          onClick={() => {
            const ids = picked.map((tab) => tab.tabId)
            setChosen(new Set())
            void attachTabs(ids, false)
          }}
        >
          {picker.busy
            ? 'Reading…'
            : `Attach ${picked.length > 1 ? tabsText(picked.length) : 'tab'}`}
        </Button>
      </div>
    </div>
  )
}

function TabChoice({
  tab,
  checked,
  disabled,
  busy,
  notice,
  onToggle,
}: {
  readonly tab: ChatTabChoice
  readonly checked: boolean
  readonly disabled: boolean
  readonly busy: boolean
  readonly notice: string | null
  readonly onToggle: (tabId: number, on: boolean) => void
}) {
  const state = useTabs((tabs) => tabs.tabs.find((candidate) => candidate.id === tab.tabId))
  const inputId = useId()
  const hint =
    tab.reason !== null
      ? unsupportedPageNotice(tab.reason)
      : tab.unloaded
        ? 'Unloaded to save memory: it loads only if you ask.'
        : null
  return (
    <li
      data-testid="chat-tab-choice"
      data-tab-id={tab.tabId}
      data-unloaded={tab.unloaded}
      data-reason={tab.reason ?? ''}
      className="flex flex-col px-2.5 py-1"
    >
      <div className="flex min-w-0 items-center gap-2">
        <input
          id={inputId}
          type="checkbox"
          data-testid="chat-tab-choice-check"
          checked={checked}
          disabled={disabled}
          className="size-3.5 shrink-0 accent-[var(--accent)]"
          onChange={(event) => {
            onToggle(tab.tabId, event.target.checked)
          }}
        />
        {state === undefined ? (
          <Globe size={16} strokeWidth={1.75} aria-hidden="true" className="text-text-subtle" />
        ) : (
          <TabIcon tab={state} />
        )}
        <label
          htmlFor={inputId}
          className={cx(
            'flex min-w-0 flex-1 flex-col select-none',
            tab.reason !== null && 'opacity-60',
          )}
        >
          <span className="truncate text-text [unicode-bidi:plaintext]">
            {tab.title === '' ? 'Untitled' : tab.title}
            {tab.active && <span className="text-text-subtle"> · this tab</span>}
          </span>
          <span className="truncate text-[11px] text-text-subtle [unicode-bidi:plaintext]">
            {tab.host === '' ? '—' : tab.host}
            {tab.attached && ' · attached'}
          </span>
        </label>
        {tab.unloaded && tab.reason === null && (
          <button
            type="button"
            data-testid="chat-tab-load"
            disabled={busy}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-surface-3 disabled:opacity-50"
            onClick={() => {
              void attachTabs([tab.tabId], true)
            }}
          >
            Load and attach
          </button>
        )}
      </div>
      {hint !== null && !tab.attached && (
        <p data-testid="chat-tab-choice-why" className="pl-[46px] text-[11px] text-text-subtle">
          {hint}
        </p>
      )}
      {notice !== null && (
        <p
          data-testid="chat-tab-choice-notice"
          role="status"
          className="pl-[46px] text-[11px] text-danger"
        >
          {notice}
        </p>
      )}
    </li>
  )
}
