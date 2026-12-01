import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { MAX_BOOKMARK_TITLE_LENGTH, MAX_BOOKMARK_URL_LENGTH } from '@shared/bookmarks'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import {
  closeBarItemEditor,
  saveBarItemEditor,
  setBarItemDraft,
  syncBarItemEditor,
  useBarItemEditor,
} from '../state/bookmarks-bar'

const inputClass = cx(
  'h-7 min-w-0 flex-1 rounded-md border border-border bg-surface-2 px-2',
  'text-[13px] text-text outline-none select-text placeholder:text-text-subtle',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
)

/**
 * Edits a bookmarks bar item chosen with "Edit…" or "Rename…" in its context menu: a
 * bookmark's name and address, or a folder's name. A bar above the page like the star's
 * editor (D-020). Enter saves, Escape cancels.
 */
export function BarItemEditorBar() {
  const editor = useBarItemEditor((s) => s.editor)
  const titleRef = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const urlId = useId()
  const editingId = editor?.id

  useEffect(() => syncBarItemEditor(), [])

  useEffect(() => {
    if (editingId === undefined) return
    titleRef.current?.focus()
    titleRef.current?.select()
  }, [editingId])

  if (editor === null) return null

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      saveBarItemEditor()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      closeBarItemEditor()
    }
  }

  return (
    <section
      data-testid="bar-item-editor"
      aria-label={editor.kind === 'url' ? 'Edit bookmark' : 'Rename folder'}
      className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      <h2 className="shrink-0 text-[13px] font-medium text-text">
        {editor.kind === 'url' ? 'Edit bookmark' : 'Rename folder'}
      </h2>
      <label htmlFor={titleId} className="ml-2 shrink-0 text-[12px] text-text-muted">
        Name
      </label>
      <input
        ref={titleRef}
        id={titleId}
        type="text"
        data-testid="bar-item-title"
        value={editor.titleDraft}
        maxLength={MAX_BOOKMARK_TITLE_LENGTH}
        spellCheck={false}
        autoComplete="off"
        className={cx(inputClass, 'max-w-xs')}
        onChange={(event) => {
          setBarItemDraft({ title: event.target.value })
        }}
        onKeyDown={onKeyDown}
      />
      {editor.kind === 'url' && (
        <>
          <label htmlFor={urlId} className="shrink-0 text-[12px] text-text-muted">
            URL
          </label>
          <input
            id={urlId}
            type="text"
            data-testid="bar-item-url"
            value={editor.urlDraft}
            maxLength={MAX_BOOKMARK_URL_LENGTH}
            spellCheck={false}
            autoComplete="off"
            className={cx(inputClass, 'max-w-md')}
            onChange={(event) => {
              setBarItemDraft({ url: event.target.value })
            }}
            onKeyDown={onKeyDown}
          />
        </>
      )}
      {editor.error !== null && (
        <p role="alert" className="shrink-0 text-[12px] text-danger">
          {editor.error}
        </p>
      )}
      <div className="ml-auto flex shrink-0 gap-2">
        <Button data-testid="bar-item-cancel" onClick={closeBarItemEditor}>
          Cancel
        </Button>
        <Button variant="primary" data-testid="bar-item-save" onClick={saveBarItemEditor}>
          Save
        </Button>
      </div>
    </section>
  )
}
