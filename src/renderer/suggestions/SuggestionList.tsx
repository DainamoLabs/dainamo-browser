import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { AppWindow, Globe, Search, Star, X } from 'lucide-react'
import type { SuggestionOverlayState, SuggestionRowState } from '@shared/ipc/contract'
import {
  SUGGESTION_LIST_PADDING,
  SUGGESTION_RADIUS,
  SUGGESTION_ROW_HEIGHT,
} from '@shared/suggestions/layout'
import type { MatchRange } from '@shared/suggestions/match'
import { cx } from '../ui/cx'
import { bridge } from './bridge'

/**
 * The address-bar dropdown, drawn in its own overlay view above the page (D-040). It shows
 * main's rows as text (never HTML) and reports clicks; the keyboard stays in the address
 * bar, which tells main which row is highlighted.
 */
export function SuggestionList() {
  const [state, setState] = useState<SuggestionOverlayState | null>(null)

  useEffect(() => {
    let changed = false
    const unsubscribe = bridge.overlay.onStateChanged((next) => {
      changed = true
      setState(next)
    })
    bridge.overlay
      .getState()
      .then((initial) => {
        if (!changed) setState(initial)
      })
      .catch((error: unknown) => {
        console.error('[suggestions] state unavailable', error)
      })
    return unsubscribe
  }, [])

  if (state === null) return null
  const pointer = (index: number, action: 'open' | 'remove') => {
    bridge.overlay.pointer(state.requestId, index, action).catch((error: unknown) => {
      console.error('[suggestions] click failed', error)
    })
  }

  return (
    <div
      role="listbox"
      aria-label="Suggestions"
      data-testid="suggestion-list"
      data-request-id={state.requestId}
      className="h-full overflow-hidden border border-border-strong bg-surface-2"
      style={{ borderRadius: SUGGESTION_RADIUS, padding: `${SUGGESTION_LIST_PADDING}px 0` }}
    >
      {state.rows.map((row, index) => (
        <SuggestionRow
          // Rows are replaced as a whole with each result: the position is the identity.
          key={`${state.requestId}:${index}`}
          row={row}
          selected={index === state.selected}
          onOpen={() => {
            pointer(index, 'open')
          }}
          onRemove={() => {
            pointer(index, 'remove')
          }}
        />
      ))}
    </div>
  )
}

interface SuggestionRowProps {
  readonly row: SuggestionRowState
  readonly selected: boolean
  readonly onOpen: () => void
  readonly onRemove: () => void
}

function SuggestionRow({ row, selected, onOpen, onRemove }: SuggestionRowProps) {
  return (
    <div
      role="option"
      aria-selected={selected}
      data-testid="suggestion-row"
      data-kind={row.kind}
      data-selected={selected}
      className={cx(
        'group mx-1 flex items-center gap-2.5 rounded-md px-2.5',
        selected ? 'bg-surface-3' : 'hover:bg-surface-3/60',
      )}
      style={{ height: SUGGESTION_ROW_HEIGHT }}
      onMouseDown={(event) => {
        // Nothing in the overlay takes the focus; the address bar keeps it.
        event.preventDefault()
      }}
      onClick={(event) => {
        if (event.button === 0) onOpen()
      }}
    >
      <RowIcon row={row} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 whitespace-pre">
        <span data-testid="suggestion-title" className="min-w-0 shrink truncate text-text">
          <Emphasised text={row.title} ranges={row.titleMatches} />
        </span>
        {row.detail !== '' && (
          <span
            data-testid="suggestion-detail"
            className="min-w-0 shrink-[2] truncate text-[12px] text-text-subtle"
          >
            <span aria-hidden="true">— </span>
            <Emphasised text={row.detail} ranges={row.detailMatches} />
          </span>
        )}
      </span>
      {row.kind === 'tab' && (
        <span className="shrink-0 rounded-sm border border-border px-1.5 py-px text-[11px] text-text-muted">
          Switch to tab
        </span>
      )}
      {row.removable && (
        <button
          type="button"
          tabIndex={-1}
          data-testid="suggestion-remove"
          aria-label="Remove from history"
          title="Remove from history"
          className={cx(
            'flex size-5 shrink-0 items-center justify-center rounded-sm text-text-subtle',
            'hover:bg-surface-2 hover:text-text',
            selected ? 'visible' : 'invisible group-hover:visible',
          )}
          onClick={(event) => {
            event.stopPropagation()
            if (event.button === 0) onRemove()
          }}
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  )
}

function RowIcon({ row }: { readonly row: SuggestionRowState }) {
  const className = 'shrink-0 text-text-subtle'
  let icon: ReactNode
  if (row.favicon?.startsWith('data:') === true) {
    icon = <Favicon src={row.favicon} />
  } else if (row.kind === 'typed-search' || row.kind === 'search') {
    icon = <Search size={16} strokeWidth={1.75} className={className} />
  } else if (row.kind === 'bookmark') {
    icon = <Star size={16} strokeWidth={1.75} className={className} />
  } else if (row.kind === 'tab') {
    icon = <AppWindow size={16} strokeWidth={1.75} className={className} />
  } else {
    icon = <Globe size={16} strokeWidth={1.75} className={className} />
  }
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      {icon}
    </span>
  )
}

/** An open tab's favicon (a data: URL main already had); a globe if it cannot decode. */
function Favicon({ src }: { readonly src: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <Globe size={16} strokeWidth={1.75} className="text-text-subtle" />
  return (
    <img
      src={src}
      width={16}
      height={16}
      alt=""
      draggable={false}
      className="size-4 object-contain"
      onError={() => {
        setFailed(true)
      }}
    />
  )
}

/** `text` with the matched spans emphasised. Plain text nodes only. */
function Emphasised({
  text,
  ranges,
}: {
  readonly text: string
  readonly ranges: readonly MatchRange[]
}) {
  const parts: ReactNode[] = []
  let at = 0
  for (const [start, end] of ranges) {
    if (start < at || end > text.length || start >= end) continue
    if (start > at) parts.push(text.slice(at, start))
    parts.push(
      <strong key={start} data-testid="suggestion-match" className="font-semibold text-text">
        {text.slice(start, end)}
      </strong>,
    )
    at = end
  }
  if (at < text.length) parts.push(text.slice(at))
  return <>{parts}</>
}
