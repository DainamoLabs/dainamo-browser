import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { MAX_BOOKMARK_TITLE_LENGTH } from '@shared/bookmarks'
import type { InternalBridge } from '@shared/bridge/internal-bridge'
import type { BookmarkNode } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { plural } from './bookmark-moves'
import { ROOTS, type Branch } from './folder-tree'
import { FolderTree } from './FolderTree'
import { loadBranch, useFolderBranches } from './use-folder-branches'

export const fieldClass = cx(
  'h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15 aria-invalid:border-danger/60',
)

interface DialogFrameProps {
  readonly testId: string
  readonly title: string
  readonly busy?: boolean
  readonly onCancel: () => void
  readonly children: ReactNode
}

/** A modal <dialog>, open while mounted; Escape cancels unless busy. */
function DialogFrame({ testId, title, busy = false, onCancel, children }: DialogFrameProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog !== null && !dialog.open) dialog.showModal()
    return () => {
      if (dialog?.open === true) dialog.close()
    }
  }, [])
  return (
    <dialog
      ref={dialogRef}
      data-testid={testId}
      aria-labelledby={titleId}
      className="m-auto w-[400px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-overlay backdrop:bg-backdrop"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id={titleId} className="text-[15px] font-semibold break-words">
        {title}
      </h2>
      {children}
    </dialog>
  )
}

function DialogButtons({
  busy,
  confirmLabel,
  confirmTestId,
  danger = false,
  disabled = false,
  onCancel,
}: {
  readonly busy: boolean
  readonly confirmLabel: string
  readonly confirmTestId: string
  readonly danger?: boolean
  readonly disabled?: boolean
  readonly onCancel: () => void
}) {
  return (
    <div className="mt-5 flex justify-end gap-2">
      <Button disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        type="submit"
        variant={danger ? 'danger' : 'primary'}
        data-testid={confirmTestId}
        disabled={busy || disabled}
      >
        {confirmLabel}
      </Button>
    </div>
  )
}

/** Runs `action`, keeping the dialog open with an error if it fails. */
function useSubmit(action: () => Promise<void>, failure: string) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = () => {
    setBusy(true)
    setError(null)
    action()
      .catch((reason: unknown) => {
        console.error('[bookmarks] dialog action failed', reason)
        setError(failure)
      })
      .finally(() => {
        setBusy(false)
      })
  }
  return { busy, error, submit }
}

function ErrorLine({ error }: { readonly error: string | null }) {
  if (error === null) return null
  return (
    <p role="alert" className="mt-3 text-[12px] text-danger">
      {error}
    </p>
  )
}

/** Names a new folder, or renames one. */
export function FolderNameDialog({
  title,
  initial,
  confirmLabel,
  onCancel,
  onSubmit,
}: {
  readonly title: string
  readonly initial: string
  readonly confirmLabel: string
  readonly onCancel: () => void
  readonly onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(initial)
  const inputId = useId()
  const { busy, error, submit } = useSubmit(
    () => onSubmit(name.trim()),
    'The folder could not be saved.',
  )
  return (
    <DialogFrame testId="folder-name-dialog" title={title} busy={busy} onCancel={onCancel}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim() !== '') submit()
        }}
      >
        <label htmlFor={inputId} className="mt-4 block text-[12px] text-text-muted">
          Name
        </label>
        <input
          id={inputId}
          data-testid="folder-name-input"
          className={cx(fieldClass, 'mt-1.5')}
          value={name}
          maxLength={MAX_BOOKMARK_TITLE_LENGTH}
          autoFocus
          onChange={(event) => {
            setName(event.target.value)
          }}
        />
        <ErrorLine error={error} />
        <DialogButtons
          busy={busy}
          confirmLabel={confirmLabel}
          confirmTestId="folder-name-save"
          disabled={name.trim() === ''}
          onCancel={onCancel}
        />
      </form>
    </DialogFrame>
  )
}

/** Confirms deleting a folder that holds bookmarks or folders. */
export function DeleteFolderDialog({
  folder,
  contents,
  onCancel,
  onConfirm,
}: {
  readonly folder: BookmarkNode
  readonly contents: { readonly bookmarks: number; readonly folders: number }
  readonly onCancel: () => void
  readonly onConfirm: () => Promise<void>
}) {
  const { busy, error, submit } = useSubmit(onConfirm, 'The folder could not be deleted.')
  return (
    <DialogFrame
      testId="delete-folder-dialog"
      title={`Delete “${folder.title}”?`}
      busy={busy}
      onCancel={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <p className="mt-1.5 text-[13px] text-text-muted">
          It holds {plural(contents.bookmarks, 'bookmark')} and {plural(contents.folders, 'folder')}
          , which will be deleted too. This cannot be undone.
        </p>
        <ErrorLine error={error} />
        <DialogButtons
          busy={busy}
          confirmLabel="Delete"
          confirmTestId="delete-folder-confirm"
          danger
          onCancel={onCancel}
        />
      </form>
    </DialogFrame>
  )
}

/**
 * "Move to…": the keyboard way to move a bookmark or folder to another folder. The folders are
 * the page's lazy tree (D-076, D-085): the roots and the way down to the current folder load
 * when it opens, other branches when they are expanded, 500 at a time.
 */
export function MoveDialog({
  node,
  api,
  onCancel,
  onMove,
}: {
  readonly node: BookmarkNode
  readonly api: Pick<InternalBridge['bookmarks'], 'listSubfolders' | 'listFolder'>
  readonly onCancel: () => void
  readonly onMove: (folderId: number) => Promise<void>
}) {
  const [target, setTarget] = useState<{ readonly id: number; readonly title: string } | null>(null)
  const [loadError, setLoadError] = useState(false)
  const tree = useFolderBranches(api, (failed, error) => {
    console.error(`[bookmarks] move dialog: ${failed} failed`, error)
    setLoadError(true)
  })
  const { setBranches, updateExpanded } = tree
  const parentId = node.parentId

  // The roots, and the way down to the folder the node is in (that folder is chosen).
  useEffect(() => {
    if (parentId === null) return
    let cancelled = false
    const load = async () => {
      const [roots, listing] = await Promise.all([api.listSubfolders(), api.listFolder(parentId)])
      /** Each open folder, with the position of the next folder on the way down. */
      const open = new Map<number, number | undefined>()
      for (const root of roots.folders) open.set(root.id, undefined)
      listing.path.forEach((folder, index) => {
        const next = listing.path[index + 1]
        if (next !== undefined) open.set(folder.id, next.position)
      })
      // The folder being moved is never opened: nothing goes inside it.
      open.delete(node.id)
      const loaded = new Map<number, Branch>([
        [ROOTS, { folders: roots.folders, total: roots.total, next: null }],
      ])
      await Promise.all(
        [...open].map(async ([id, position]) => {
          loaded.set(id, await loadBranch(api, id, 0, position))
        }),
      )
      if (cancelled) return
      updateExpanded(() => new Set(open.keys()))
      setBranches(loaded)
      setTarget({ id: listing.folder.id, title: listing.folder.title })
    }
    load().catch((error: unknown) => {
      console.error('[bookmarks] move dialog: listing folders failed', error)
      if (!cancelled) setLoadError(true)
    })
    return () => {
      cancelled = true
    }
  }, [api, node.id, parentId, setBranches, updateExpanded])

  // The folder being moved shows no branch: a folder never goes inside itself.
  const rows = useMemo(
    () =>
      tree.rows.map((row) =>
        row.kind === 'folder' && row.folder.id === node.id ? { ...row, expanded: null } : row,
      ),
    [tree.rows, node.id],
  )
  const choose = (id: number) => {
    const row = rows.find((candidate) => candidate.kind === 'folder' && candidate.folder.id === id)
    if (row?.kind === 'folder') setTarget({ id, title: row.folder.title })
  }

  const { busy, error, submit } = useSubmit(async () => {
    if (target !== null) await onMove(target.id)
  }, 'It could not be moved there.')
  return (
    <DialogFrame
      testId="move-dialog"
      title={`Move “${node.title === '' ? node.url : node.title}”`}
      busy={busy}
      onCancel={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <p className="mt-4 text-[12px] text-text-muted">
          Choose a folder (arrow keys move, Enter chooses).
        </p>
        <FolderTree
          variant="picker"
          testId="move-folder-tree"
          rows={rows}
          selected={target?.id ?? 0}
          disabledId={node.kind === 'folder' ? node.id : undefined}
          autoFocus
          onSelect={choose}
          onToggle={tree.toggle}
          onLoadMore={tree.loadMore}
        />
        <p data-testid="move-target" className="mt-2 truncate text-[12px] text-text-muted">
          {target === null ? 'Loading folders…' : `Into “${target.title}”`}
        </p>
        <ErrorLine error={loadError ? 'The folders could not be listed.' : error} />
        <DialogButtons
          busy={busy}
          confirmLabel="Move"
          confirmTestId="move-confirm"
          disabled={target === null || target.id === parentId}
          onCancel={onCancel}
        />
      </form>
    </DialogFrame>
  )
}
