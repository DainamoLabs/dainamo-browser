import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { MAX_BOOKMARK_TITLE_LENGTH } from '@shared/bookmarks'
import type { BookmarkNode, ChromeProfileInfo } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { plural } from './bookmark-moves'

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
      className="m-auto w-[400px] max-w-[calc(100vw-32px)] rounded-xl border border-border-strong bg-surface-2 p-5 text-text shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop:bg-black/50"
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

/** "Move to…": the keyboard way to move a bookmark or folder to another folder. */
export function MoveDialog({
  node,
  folders,
  onCancel,
  onMove,
}: {
  readonly node: BookmarkNode
  readonly folders: readonly { readonly folder: BookmarkNode; readonly depth: number }[]
  readonly onCancel: () => void
  readonly onMove: (folderId: number) => Promise<void>
}) {
  // A folder cannot go into itself or below itself.
  const excluded = new Set<number>()
  if (node.kind === 'folder') {
    let inside = false
    let depth = 0
    for (const entry of folders) {
      if (entry.folder.id === node.id) {
        inside = true
        depth = entry.depth
        excluded.add(entry.folder.id)
      } else if (inside && entry.depth > depth) {
        excluded.add(entry.folder.id)
      } else {
        inside = false
      }
    }
  }
  const choices = folders.filter((entry) => !excluded.has(entry.folder.id))
  const [target, setTarget] = useState<number>(node.parentId ?? choices[0]?.folder.id ?? 0)
  const selectId = useId()
  const { busy, error, submit } = useSubmit(() => onMove(target), 'It could not be moved there.')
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
        <label htmlFor={selectId} className="mt-4 block text-[12px] text-text-muted">
          Folder
        </label>
        <select
          id={selectId}
          data-testid="move-target"
          value={target}
          autoFocus
          className={cx(fieldClass, 'mt-1.5')}
          onChange={(event) => {
            setTarget(Number(event.target.value))
          }}
        >
          {choices.map(({ folder, depth }) => (
            <option key={folder.id} value={folder.id}>
              {`${'   '.repeat(Math.min(depth, 10))}${folder.title}`}
            </option>
          ))}
        </select>
        <ErrorLine error={error} />
        <DialogButtons
          busy={busy}
          confirmLabel="Move"
          confirmTestId="move-confirm"
          disabled={target === node.parentId}
          onCancel={onCancel}
        />
      </form>
    </DialogFrame>
  )
}

/** Chooses a Google Chrome profile to import bookmarks from (read only, on request). */
export function ChromeImportDialog({
  profiles,
  onCancel,
  onImport,
}: {
  readonly profiles: readonly ChromeProfileInfo[]
  readonly onCancel: () => void
  readonly onImport: (profile: string) => Promise<void>
}) {
  const [profile, setProfile] = useState(profiles[0]?.id ?? '')
  const selectId = useId()
  const { busy, error, submit } = useSubmit(() => onImport(profile), 'Import failed.')
  return (
    <DialogFrame
      testId="chrome-import-dialog"
      title="Import from Google Chrome"
      busy={busy}
      onCancel={onCancel}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (profile !== '') submit()
        }}
      >
        {profiles.length === 0 ? (
          <p data-testid="chrome-import-none" className="mt-1.5 text-[13px] text-text-muted">
            No Google Chrome profiles with bookmarks were found on this computer.
          </p>
        ) : (
          <>
            <p className="mt-1.5 text-[13px] text-text-muted">
              Copies the profile’s bookmarks into a new folder on the bookmarks bar. Chrome’s files
              are only read.
            </p>
            <label htmlFor={selectId} className="mt-4 block text-[12px] text-text-muted">
              Profile
            </label>
            <select
              id={selectId}
              data-testid="chrome-import-profile"
              value={profile}
              className={cx(fieldClass, 'mt-1.5')}
              onChange={(event) => {
                setProfile(event.target.value)
              }}
            >
              {profiles.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </>
        )}
        <ErrorLine error={error} />
        <DialogButtons
          busy={busy}
          confirmLabel="Import"
          confirmTestId="chrome-import-confirm"
          disabled={profile === ''}
          onCancel={onCancel}
        />
      </form>
    </DialogFrame>
  )
}
