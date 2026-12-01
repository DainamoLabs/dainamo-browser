import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { findCountText, MAX_FIND_QUERY_LENGTH, type FindDirection } from '@shared/find'
import type { FindState, TabId } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { clearFindFocus, useFindFocus } from '../state/find-focus'
import { selectActiveTab, useTabs } from '../state/tabs'

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const

function report(action: string, tabId: TabId) {
  return (error: unknown) => {
    console.error(`[find] ${action} failed`, { tabId }, error)
  }
}

/**
 * Find in page for the active tab (docs/architecture.md, "Find in page"). Like the other
 * prompt bars it is a row above the content area, which shrinks, so it never covers the
 * page. Main owns the state (`TabState.find`); this bar sends the query and next, previous
 * and close intents. Not shown while an error or crash panel replaces the page.
 */
export function FindBar() {
  const tab = useTabs(selectActiveTab)
  const find = tab?.find ?? null
  if (tab === null || find === null || tab.isCrashed || tab.error !== null) return null
  // Keyed by tab: each tab keeps its own query, and switching tabs shows the other's.
  return <FindBarRow key={tab.id} tabId={tab.id} find={find} />
}

function FindBarRow({ tabId, find }: { readonly tabId: TabId; readonly find: FindState }) {
  const inputRef = useRef<HTMLInputElement>(null)
  // What the user typed; main's query trails it by a round trip.
  const [text, setText] = useState(find.query)
  const focusTabId = useFindFocus((state) => state.tabId)

  useEffect(() => {
    if (focusTabId !== tabId) return
    clearFindFocus()
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusTabId, tabId])

  const step = (direction: FindDirection) => {
    bridge.find.step(tabId, direction).catch(report('step', tabId))
  }
  const close = () => {
    bridge.find.close(tabId).catch(report('close', tabId))
  }

  const count = findCountText(find)
  const noResults = find.status === 'done' && find.matches === 0
  const canStep = text !== '' && !noResults

  return (
    <section
      data-testid="find-bar"
      aria-label="Find in page"
      className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-surface-1 px-3"
    >
      <div
        className={cx(
          'flex h-7 w-80 max-w-full min-w-0 items-center gap-2 rounded-md border bg-surface-2 px-2',
          'transition-[border-color,box-shadow] duration-100',
          noResults
            ? 'border-danger/60'
            : 'border-border focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15',
        )}
      >
        <Search {...ICON} size={14} className="shrink-0 text-text-subtle" />
        <input
          ref={inputRef}
          type="text"
          data-testid="find-input"
          aria-label="Find in page"
          aria-invalid={noResults}
          placeholder="Find in page"
          value={text}
          maxLength={MAX_FIND_QUERY_LENGTH}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-text outline-none select-text placeholder:text-text-subtle"
          onChange={(event) => {
            const query = event.target.value
            setText(query)
            bridge.find.setQuery(tabId, query).catch(report('search', tabId))
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              step(event.shiftKey ? 'previous' : 'next')
            } else if (event.key === 'Escape') {
              event.preventDefault()
              close()
            }
          }}
        />
        <span
          data-testid="find-count"
          data-state={noResults ? 'none' : find.status}
          role="status"
          aria-live="polite"
          className={cx(
            'shrink-0 text-[12px] tabular-nums',
            noResults ? 'text-danger' : 'text-text-muted',
          )}
        >
          {count}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          label="Previous match"
          data-testid="find-previous"
          disabled={!canStep}
          onClick={() => {
            step('previous')
          }}
        >
          <ChevronUp {...ICON} />
        </IconButton>
        <IconButton
          label="Next match"
          data-testid="find-next"
          disabled={!canStep}
          onClick={() => {
            step('next')
          }}
        >
          <ChevronDown {...ICON} />
        </IconButton>
      </div>
      <IconButton
        label="Close find bar"
        data-testid="find-close"
        className="ml-auto"
        onClick={close}
      >
        <X {...ICON} />
      </IconButton>
    </section>
  )
}
