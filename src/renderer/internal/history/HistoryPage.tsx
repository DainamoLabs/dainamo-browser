import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { HistoryCursor, HistoryEntry } from '@shared/ipc/contract'
import { MAX_HISTORY_PAGE, type HistoryClearRange } from '@shared/history'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { bridge } from '../bridge'
import { PageIcon } from '../components/PageIcon'
import { SearchField } from '../components/SearchField'
import { PageLayout } from '../layout/PageLayout'
import { dispositionOf, openLink } from '../open-link'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { ClearHistoryDialog } from './ClearHistoryDialog'
import { groupHistoryByDay, hostLabel, type HistoryRow } from './history-groups'

const PAGE_SIZE = 200
const SEARCH_DEBOUNCE_MS = 200

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
})
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

interface Listing {
  readonly entries: readonly HistoryEntry[]
  readonly next: HistoryCursor | null
  readonly status: 'loading' | 'ready' | 'error'
}

/** dainamo://history: visits grouped by day, searchable, with deletion. */
export function HistoryPage() {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [listing, setListing] = useState<Listing>({ entries: [], next: null, status: 'loading' })
  const [clearing, setClearing] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  /** Only the latest request may update the list. */
  const generation = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim())
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [search])

  const reload = useCallback(
    (limit = PAGE_SIZE) => {
      if (bridge === undefined) return
      const current = ++generation.current
      bridge.history
        .query({ ...(query !== '' && { text: query }), limit })
        .then((page) => {
          if (current === generation.current) setListing({ ...page, status: 'ready' })
        })
        .catch((error: unknown) => {
          console.error('[history] query failed', error)
          if (current === generation.current) {
            setListing({ entries: [], next: null, status: 'error' })
          }
        })
    },
    [query],
  )

  useEffect(() => {
    reload()
  }, [reload])

  // Coming back to the tab shows visits made meanwhile, keeping as many rows as were loaded.
  useVisibilityRefresh(() => {
    reload(Math.min(MAX_HISTORY_PAGE, Math.max(PAGE_SIZE, listing.entries.length)))
  })

  const loadMore = () => {
    if (bridge === undefined || listing.next === null) return
    const current = generation.current
    setLoadingMore(true)
    bridge.history
      .query({ ...(query !== '' && { text: query }), after: listing.next, limit: PAGE_SIZE })
      .then((page) => {
        if (current !== generation.current) return
        setListing((previous) => ({
          entries: [...previous.entries, ...page.entries],
          next: page.next,
          status: 'ready',
        }))
      })
      .catch((error: unknown) => {
        console.error('[history] loading more failed', error)
      })
      .finally(() => {
        setLoadingMore(false)
      })
  }

  const removeRow = (row: HistoryRow) => {
    if (bridge === undefined) return
    const ids = new Set(row.visitIds)
    generation.current += 1 // a list request in flight would bring the row back
    setListing((previous) => ({
      ...previous,
      entries: previous.entries.filter((entry) => !ids.has(entry.id)),
    }))
    // Main deletes the whole run, including visits further down not loaded yet.
    const deletion = {
      visitId: row.key,
      notBefore: row.dayStart,
      ...(query !== '' && { text: query }),
    }
    bridge.history.deleteEntry(deletion).catch((error: unknown) => {
      console.error('[history] delete failed', error)
      reload()
    })
  }

  const clear = async (range: HistoryClearRange) => {
    if (bridge === undefined) return
    await bridge.history.clear(range)
    setClearing(false)
    reload()
  }

  const days = useMemo(
    () => groupHistoryByDay(listing.entries, new Date(), (date) => dayFormat.format(date)),
    [listing.entries],
  )

  return (
    <PageLayout
      title="History"
      actions={
        <>
          <SearchField
            data-testid="history-search"
            label="Search history"
            placeholder="Search history"
            value={search}
            onChange={setSearch}
          />
          <Button
            data-testid="clear-history"
            onClick={() => {
              setClearing(true)
            }}
          >
            Clear browsing history…
          </Button>
        </>
      }
    >
      {listing.status === 'error' && (
        <p role="alert" className="py-16 text-center text-[13px] text-danger">
          History could not be loaded.
        </p>
      )}
      {listing.status === 'ready' && days.length === 0 && (
        <p data-testid="history-empty" className="py-16 text-center text-[13px] text-text-muted">
          {query === '' ? 'Pages you visit will appear here.' : `No history matches “${query}”.`}
        </p>
      )}
      {days.map((day) => (
        <section key={day.key} data-testid="history-day" className="mt-6 first:mt-2">
          <h2 className="mb-1.5 px-2 text-[12px] font-medium text-text-muted">{day.label}</h2>
          <ul className="flex flex-col">
            {day.rows.map((row) => (
              <HistoryRowItem
                key={row.key}
                row={row}
                onRemove={() => {
                  removeRow(row)
                }}
              />
            ))}
          </ul>
        </section>
      ))}
      {listing.next !== null && (
        <div className="mt-6 flex justify-center">
          <Button data-testid="history-load-more" disabled={loadingMore} onClick={loadMore}>
            Show more
          </Button>
        </div>
      )}
      <ClearHistoryDialog
        open={clearing}
        onCancel={() => {
          setClearing(false)
        }}
        onConfirm={clear}
      />
    </PageLayout>
  )
}

function HistoryRowItem({
  row,
  onRemove,
}: {
  readonly row: HistoryRow
  readonly onRemove: () => void
}) {
  const title = row.title === '' ? row.url : row.title
  return (
    <li
      data-testid="history-entry"
      className="group flex h-9 items-center gap-1 rounded-md pr-1 hover:bg-surface-2"
    >
      <button
        type="button"
        data-testid="history-entry-link"
        title={row.url}
        className="flex h-full min-w-0 flex-1 items-center gap-3 rounded-md px-2 text-left"
        onMouseDown={(event) => {
          // No autoscroll on middle click; it opens a tab instead.
          if (event.button === 1) event.preventDefault()
        }}
        onClick={(event) => {
          openLink(row.url, dispositionOf(event))
        }}
        onAuxClick={(event) => {
          if (event.button === 1) openLink(row.url, dispositionOf(event))
        }}
      >
        <time
          dateTime={new Date(row.visitedAt).toISOString()}
          className="w-16 shrink-0 text-[12px] text-text-subtle tabular-nums"
        >
          {timeFormat.format(row.visitedAt)}
        </time>
        <PageIcon url={row.url} />
        <span data-testid="history-entry-title" className="min-w-0 truncate text-[13px] text-text">
          {title}
        </span>
        <span className="min-w-0 shrink-[2] truncate text-[12px] text-text-subtle">
          {hostLabel(row.url)}
        </span>
      </button>
      <IconButton
        data-testid="history-entry-remove"
        label="Remove from history"
        className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
        onClick={onRemove}
      >
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </IconButton>
    </li>
  )
}
