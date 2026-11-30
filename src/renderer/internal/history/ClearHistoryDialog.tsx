import { useEffect, useId, useRef, useState } from 'react'
import {
  HISTORY_CLEAR_RANGE_LABELS,
  HISTORY_CLEAR_RANGES,
  type HistoryClearRange,
} from '@shared/history'
import { Button } from '../../ui/components/Button'

interface ClearHistoryDialogProps {
  readonly open: boolean
  readonly onCancel: () => void
  readonly onConfirm: (range: HistoryClearRange) => Promise<void>
}

/** Confirms clearing browsing history for a chosen time range. */
export function ClearHistoryDialog({ open, onCancel, onConfirm }: ClearHistoryDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [range, setRange] = useState<HistoryClearRange>('last-hour')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const titleId = useId()
  const selectId = useId()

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

  return (
    <dialog
      ref={dialogRef}
      data-testid="clear-history-dialog"
      aria-labelledby={titleId}
      className="m-auto w-[380px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id={titleId} className="text-[15px] font-semibold">
        Clear browsing history
      </h2>
      <p className="mt-1.5 text-[13px] text-text-muted">
        Removes the pages you visited, and their icons, from this device. Bookmarks are kept.
      </p>
      <label htmlFor={selectId} className="mt-4 block text-[12px] text-text-muted">
        Time range
      </label>
      <select
        id={selectId}
        data-testid="clear-history-range"
        value={range}
        disabled={busy}
        className="mt-1.5 h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none focus:border-accent/50"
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
      {failed && (
        <p role="alert" className="mt-3 text-[12px] text-danger">
          History could not be cleared. Try again.
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="danger"
          data-testid="clear-history-confirm"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setFailed(false)
            onConfirm(range)
              .catch((error: unknown) => {
                console.error('[history] clear failed', { range }, error)
                setFailed(true)
              })
              .finally(() => {
                setBusy(false)
              })
          }}
        >
          Clear history
        </Button>
      </div>
    </dialog>
  )
}
