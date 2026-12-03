import { useEffect, useId, useRef, useState } from 'react'
import {
  HISTORY_CLEAR_RANGE_LABELS,
  HISTORY_CLEAR_RANGES,
  type HistoryClearRange,
} from '@shared/history'
import type { ClearBrowsingDataRequest } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'

interface ClearBrowsingDataDialogProps {
  readonly open: boolean
  readonly onCancel: () => void
  readonly onConfirm: (request: ClearBrowsingDataRequest) => Promise<void>
}

type Kind = 'history' | 'aiConversations' | 'siteData' | 'cache'

const KINDS: readonly {
  readonly kind: Kind
  readonly label: string
  readonly description: string
}[] = [
  {
    kind: 'history',
    label: 'Browsing history',
    description: 'Pages you visited and their icons, for the time range above.',
  },
  {
    kind: 'aiConversations',
    label: 'AI conversations',
    description:
      'Saved AI sidebar chats with activity in the time range above, with the page text they include.',
  },
  {
    kind: 'siteData',
    label: 'Cookies and other site data',
    description: 'Signs you out of most sites. Always cleared for all time.',
  },
  {
    kind: 'cache',
    label: 'Cached images and files',
    description: 'Some sites may load more slowly next time. Always cleared for all time.',
  },
]

/**
 * Clears history for a time range, and cookies, site data and the cache (for all time:
 * Chromium cannot clear those by time here). Bookmarks, shortcuts and settings are kept.
 */
export function ClearBrowsingDataDialog({
  open,
  onCancel,
  onConfirm,
}: ClearBrowsingDataDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [range, setRange] = useState<HistoryClearRange>('last-hour')
  const [kinds, setKinds] = useState<Readonly<Record<Kind, boolean>>>({
    history: true,
    // Off by default, like Chrome's "Passwords": chats are things the user chose to keep.
    aiConversations: false,
    siteData: true,
    cache: true,
  })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const titleId = useId()
  const selectId = useId()
  const idPrefix = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    if (open && !dialog.open) {
      setFailed(false)
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  const nothingChosen = !kinds.history && !kinds.aiConversations && !kinds.siteData && !kinds.cache

  return (
    <dialog
      ref={dialogRef}
      data-testid="clear-data-dialog"
      aria-labelledby={titleId}
      className="m-auto w-[420px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-overlay backdrop:bg-backdrop"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id={titleId} className="text-[15px] font-semibold">
        Clear browsing data
      </h2>
      <p className="mt-1.5 text-[13px] text-text-muted">
        Removes data from this device. Bookmarks, shortcuts and settings are kept.
      </p>
      <label htmlFor={selectId} className="mt-4 block text-[12px] text-text-muted">
        Time range for history and AI conversations
      </label>
      <select
        id={selectId}
        data-testid="clear-data-range"
        value={range}
        // The range only applies to history and AI conversations.
        disabled={busy || (!kinds.history && !kinds.aiConversations)}
        className="mt-1.5 h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none focus:border-accent/50 disabled:opacity-50"
        onChange={(event) => {
          const value = HISTORY_CLEAR_RANGES.find((candidate) => candidate === event.target.value)
          if (value !== undefined) setRange(value)
        }}
      >
        {HISTORY_CLEAR_RANGES.map((option) => (
          <option key={option} value={option}>
            {HISTORY_CLEAR_RANGE_LABELS[option]}
          </option>
        ))}
      </select>
      <div className="mt-4 flex flex-col gap-3">
        {KINDS.map(({ kind, label, description }) => {
          const id = `${idPrefix}-${kind}`
          return (
            <div key={kind} className="flex items-start gap-2.5">
              <input
                id={id}
                type="checkbox"
                data-testid={`clear-data-${kind}`}
                checked={kinds[kind]}
                disabled={busy}
                aria-describedby={`${id}-description`}
                className="mt-0.5 size-4 shrink-0 accent-accent"
                onChange={(event) => {
                  const checked = event.target.checked
                  setKinds((previous) => ({ ...previous, [kind]: checked }))
                }}
              />
              <div className="flex flex-col">
                <label htmlFor={id} className="text-[13px] text-text">
                  {label}
                </label>
                <span id={`${id}-description`} className="text-[12px] text-text-subtle">
                  {description}
                </span>
              </div>
            </div>
          )
        })}
      </div>
      {failed && (
        <p role="alert" className="mt-3 text-[12px] text-danger">
          Browsing data could not be cleared. Try again.
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="danger"
          data-testid="clear-data-confirm"
          disabled={busy || nothingChosen}
          onClick={() => {
            setBusy(true)
            setFailed(false)
            onConfirm({ range, ...kinds })
              .catch((error: unknown) => {
                console.error('[settings] clearing browsing data failed', { range }, error)
                setFailed(true)
              })
              .finally(() => {
                setBusy(false)
              })
          }}
        >
          Clear data
        </Button>
      </div>
    </dialog>
  )
}
