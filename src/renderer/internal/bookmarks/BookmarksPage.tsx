import { useCallback, useEffect, useId, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { Bookmark } from '@shared/ipc/contract'
import { isOpenableUrl } from '@shared/security/openable-url'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { PageIcon } from '../components/PageIcon'
import { PageLayout } from '../layout/PageLayout'
import { dispositionOf, openLink } from '../open-link'
import { useVisibilityRefresh } from '../use-visibility-refresh'

type Listing =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly bookmarks: readonly Bookmark[] }

/** Whether the URL field holds something a bookmark can point to (checked again in main). */
export function isBookmarkableInput(url: string): boolean {
  return /^https?:\/\//i.test(url) && isOpenableUrl(url)
}

/** dainamo://bookmarks: a flat list of bookmarks to open, edit or delete. */
export function BookmarksPage() {
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [editingId, setEditingId] = useState<number | null>(null)

  const reload = useCallback(() => {
    if (bridge === undefined) return
    bridge.bookmarks
      .list()
      .then((bookmarks) => {
        setListing({ status: 'ready', bookmarks })
      })
      .catch((error: unknown) => {
        console.error('[bookmarks] list failed', error)
        setListing({ status: 'error' })
      })
  }, [])

  useEffect(() => {
    reload()
  }, [reload])
  useVisibilityRefresh(() => {
    // Keep an edit in progress rather than replacing it under the user.
    if (editingId === null) reload()
  })

  const remove = (bookmark: Bookmark) => {
    if (bridge === undefined) return
    setListing((previous) =>
      previous.status === 'ready'
        ? { ...previous, bookmarks: previous.bookmarks.filter((b) => b.id !== bookmark.id) }
        : previous,
    )
    bridge.bookmarks.remove(bookmark.id).catch((error: unknown) => {
      console.error('[bookmarks] remove failed', error)
      reload()
    })
  }

  const saved = (bookmark: Bookmark) => {
    setEditingId(null)
    setListing((previous) =>
      previous.status === 'ready'
        ? {
            ...previous,
            bookmarks: previous.bookmarks.map((b) => (b.id === bookmark.id ? bookmark : b)),
          }
        : previous,
    )
  }

  return (
    <PageLayout title="Bookmarks">
      {listing.status === 'error' && (
        <p role="alert" className="py-16 text-center text-[13px] text-danger">
          Bookmarks could not be loaded.
        </p>
      )}
      {listing.status === 'ready' && listing.bookmarks.length === 0 && (
        <p data-testid="bookmarks-empty" className="py-16 text-center text-[13px] text-text-muted">
          No bookmarks yet. Click the star in the address bar to bookmark a page.
        </p>
      )}
      {listing.status === 'ready' && listing.bookmarks.length > 0 && (
        <ul className="mt-2 flex flex-col">
          {listing.bookmarks.map((bookmark) =>
            editingId === bookmark.id ? (
              <BookmarkEditForm
                key={bookmark.id}
                bookmark={bookmark}
                onCancel={() => {
                  setEditingId(null)
                }}
                onSaved={saved}
              />
            ) : (
              <BookmarkItem
                key={bookmark.id}
                bookmark={bookmark}
                onEdit={() => {
                  setEditingId(bookmark.id)
                }}
                onRemove={() => {
                  remove(bookmark)
                }}
              />
            ),
          )}
        </ul>
      )}
    </PageLayout>
  )
}

function BookmarkItem({
  bookmark,
  onEdit,
  onRemove,
}: {
  readonly bookmark: Bookmark
  readonly onEdit: () => void
  readonly onRemove: () => void
}) {
  return (
    <li
      data-testid="bookmark-entry"
      className="group flex h-12 items-center gap-1 rounded-md pr-1 hover:bg-surface-2"
    >
      <button
        type="button"
        data-testid="bookmark-entry-link"
        title={bookmark.url}
        className="flex h-full min-w-0 flex-1 items-center gap-3 rounded-md px-2 text-left"
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault()
        }}
        onClick={(event) => {
          openLink(bookmark.url, dispositionOf(event))
        }}
        onAuxClick={(event) => {
          if (event.button === 1) openLink(bookmark.url, dispositionOf(event))
        }}
      >
        <PageIcon url={bookmark.url} />
        <span className="flex min-w-0 flex-col">
          <span data-testid="bookmark-entry-title" className="truncate text-[13px] text-text">
            {bookmark.title === '' ? bookmark.url : bookmark.title}
          </span>
          <span data-testid="bookmark-entry-url" className="truncate text-[12px] text-text-subtle">
            {bookmark.url}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton data-testid="bookmark-entry-edit" label="Edit bookmark" onClick={onEdit}>
          <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton data-testid="bookmark-entry-delete" label="Delete bookmark" onClick={onRemove}>
          <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </li>
  )
}

const fieldClass = cx(
  'h-8 w-full rounded-md border border-border bg-surface-3 px-2 text-[13px] text-text outline-none',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15 aria-invalid:border-danger/60',
)

function BookmarkEditForm({
  bookmark,
  onCancel,
  onSaved,
}: {
  readonly bookmark: Bookmark
  readonly onCancel: () => void
  readonly onSaved: (bookmark: Bookmark) => void
}) {
  const [title, setTitle] = useState(bookmark.title)
  const [url, setUrl] = useState(bookmark.url)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nameId = useId()
  const urlId = useId()
  const errorId = useId()

  const save = () => {
    if (bridge === undefined) return
    const trimmedUrl = url.trim()
    if (!isBookmarkableInput(trimmedUrl)) {
      setError('Enter a web address starting with https:// or http://')
      return
    }
    setBusy(true)
    bridge.bookmarks
      .update(bookmark.id, { title: title.trim(), url: trimmedUrl })
      .then(onSaved)
      .catch((reason: unknown) => {
        console.error('[bookmarks] update failed', reason)
        setError('The bookmark could not be saved.')
      })
      .finally(() => {
        setBusy(false)
      })
  }

  return (
    <li
      data-testid="bookmark-edit-form"
      className="my-1 rounded-lg border border-border bg-surface-2 p-3"
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
        }}
      >
        <label htmlFor={nameId} className="text-[12px] text-text-muted">
          Name
        </label>
        <input
          id={nameId}
          data-testid="bookmark-edit-title"
          className={fieldClass}
          value={title}
          maxLength={1024}
          autoFocus
          onChange={(event) => {
            setTitle(event.target.value)
          }}
        />
        <label htmlFor={urlId} className="mt-1 text-[12px] text-text-muted">
          URL
        </label>
        <input
          id={urlId}
          data-testid="bookmark-edit-url"
          className={fieldClass}
          value={url}
          maxLength={8192}
          spellCheck={false}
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
            data-testid="bookmark-edit-error"
            className="text-[12px] text-danger"
          >
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" data-testid="bookmark-edit-save" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </li>
  )
}
