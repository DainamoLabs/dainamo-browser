import { useEffect, useState } from 'react'
import { folderOutline } from '@shared/bookmarks'
import type { BookmarkNode } from '@shared/ipc/contract'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'

/** Folder titles are cut to this many characters in the picker. */
const MAX_OPTION_TITLE = 60

interface BookmarkFolderPickerProps {
  readonly id: string
  readonly value: number
  /** Reloads the folder list when it changes (a new editing session). */
  readonly session: number
  readonly onChange: (folderId: number) => void
}

/**
 * A native <select> of every bookmark folder, indented by depth. Titles are untrusted text
 * and render as option text only.
 */
export function BookmarkFolderPicker({ id, value, session, onChange }: BookmarkFolderPickerProps) {
  const [folders, setFolders] = useState<readonly { folder: BookmarkNode; depth: number }[]>([])

  useEffect(() => {
    let current = true
    bridge.bookmarks
      .getFolders()
      .then((list) => {
        if (current) setFolders(folderOutline(list))
      })
      .catch((error: unknown) => {
        console.error('[bookmarks] could not load folders', error)
      })
    return () => {
      current = false
    }
  }, [session])

  const known = folders.some(({ folder }) => folder.id === value)

  return (
    <select
      id={id}
      data-testid="bookmark-folder"
      value={known ? value : ''}
      disabled={!known}
      className={cx(
        'h-7 max-w-56 min-w-0 rounded-md border border-border bg-surface-2 px-1.5',
        'text-[13px] text-text outline-none',
        'focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
      )}
      onChange={(event) => {
        onChange(Number(event.target.value))
      }}
    >
      {!known && <option value="">…</option>}
      {folders.map(({ folder, depth }) => (
        <option key={folder.id} value={folder.id}>
          {`${'   '.repeat(Math.min(depth, 10))}${
            folder.title.length > MAX_OPTION_TITLE
              ? `${folder.title.slice(0, MAX_OPTION_TITLE)}…`
              : folder.title
          }`}
        </option>
      ))}
    </select>
  )
}
