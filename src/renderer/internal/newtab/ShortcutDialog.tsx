import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import type { Shortcut } from '@shared/ipc/contract'
import { MAX_SHORTCUT_TITLE_LENGTH, shortcutUrlOf } from '@shared/shortcuts'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'

export type ShortcutDialogTarget =
  { readonly kind: 'add' } | { readonly kind: 'edit'; readonly shortcut: Shortcut }

interface ShortcutDialogProps {
  readonly target: ShortcutDialogTarget
  /** Current order, for the position controls. */
  readonly shortcuts: readonly Shortcut[]
  readonly onClose: () => void
  readonly onAdd: (shortcut: { readonly url: string; readonly title: string }) => Promise<void>
  readonly onUpdate: (
    id: number,
    changes: { readonly url: string; readonly title: string },
  ) => Promise<void>
  readonly onRemove: (id: number) => void
  readonly onMove: (id: number, toIndex: number) => void
}

const fieldClass = cx(
  'h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15 aria-invalid:border-danger/60',
)

/**
 * Adds or edits a shortcut: name, address and, when editing, its position (the keyboard
 * alternative to dragging) and removal. Addresses are checked here and again in main.
 */
export function ShortcutDialog({
  target,
  shortcuts,
  onClose,
  onAdd,
  onUpdate,
  onRemove,
  onMove,
}: ShortcutDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const editing = target.kind === 'edit' ? target.shortcut : null
  const [title, setTitle] = useState(editing?.title ?? '')
  const [url, setUrl] = useState(editing?.url ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const titleId = useId()
  const nameId = useId()
  const urlId = useId()
  const errorId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog !== null && !dialog.open) dialog.showModal()
  }, [])

  const index = editing === null ? -1 : shortcuts.findIndex((s) => s.id === editing.id)

  const save = () => {
    if (shortcutUrlOf(url) === null) {
      setError('Enter a web address, such as example.com')
      return
    }
    setBusy(true)
    const done =
      editing === null
        ? onAdd({ url: url.trim(), title: title.trim() })
        : onUpdate(editing.id, { url: url.trim(), title: title.trim() })
    done.then(onClose).catch((reason: unknown) => {
      console.error('[newtab] saving a shortcut failed', reason)
      setError('The shortcut could not be saved.')
      setBusy(false)
    })
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="shortcut-dialog"
      aria-labelledby={titleId}
      className="m-auto w-[380px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <h2 id={titleId} className="mb-1 text-[15px] font-semibold">
          {editing === null ? 'Add shortcut' : 'Edit shortcut'}
        </h2>
        <label htmlFor={nameId} className="text-[12px] text-text-muted">
          Name
        </label>
        <input
          id={nameId}
          data-testid="shortcut-dialog-title"
          className={fieldClass}
          value={title}
          maxLength={MAX_SHORTCUT_TITLE_LENGTH}
          autoFocus
          placeholder="Optional"
          onChange={(event) => {
            setTitle(event.target.value)
          }}
        />
        <label htmlFor={urlId} className="mt-1 text-[12px] text-text-muted">
          Address
        </label>
        <input
          id={urlId}
          data-testid="shortcut-dialog-url"
          className={fieldClass}
          value={url}
          maxLength={8192}
          spellCheck={false}
          placeholder="example.com"
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : errorId}
          onChange={(event) => {
            setUrl(event.target.value)
            setError(null)
          }}
        />
        {error !== null && (
          <p
            id={errorId}
            role="alert"
            data-testid="shortcut-dialog-error"
            className="text-[12px] text-danger"
          >
            {error}
          </p>
        )}
        {editing !== null && index !== -1 && (
          <div className="mt-2 flex items-center gap-1">
            <span className="text-[12px] text-text-muted" data-testid="shortcut-dialog-position">
              Position {index + 1} of {shortcuts.length}
            </span>
            <IconButton
              className="ml-auto"
              data-testid="shortcut-move-left"
              label="Move left"
              disabled={busy || index === 0}
              onClick={() => {
                onMove(editing.id, index - 1)
              }}
            >
              <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
            <IconButton
              data-testid="shortcut-move-right"
              label="Move right"
              disabled={busy || index === shortcuts.length - 1}
              onClick={() => {
                onMove(editing.id, index + 1)
              }}
            >
              <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <div className="mt-3 flex items-center gap-2">
          {editing !== null && (
            <Button
              variant="danger"
              data-testid="shortcut-dialog-remove"
              disabled={busy}
              onClick={() => {
                onRemove(editing.id)
                onClose()
              }}
            >
              Remove
            </Button>
          )}
          <Button className="ml-auto" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            data-testid="shortcut-dialog-save"
            disabled={busy}
          >
            {editing === null ? 'Add' : 'Save'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
