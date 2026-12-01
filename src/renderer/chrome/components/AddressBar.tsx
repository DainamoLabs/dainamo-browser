import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import type { TabState } from '@shared/ipc/contract'
import { isCertificateError } from '@shared/url/load-error'
import { pageSecurityOf } from '@shared/url/page-security'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import {
  clearAddressDraft,
  pruneAddressDrafts,
  setAddressDraft,
  useAddressDrafts,
} from '../state/address-drafts'
import { useSearchEngine } from '../state/search-engine'
import { selectActiveTab, useTabs } from '../state/tabs'
import {
  ADDRESS_ERROR_MESSAGE,
  addressHint,
  displayUrl,
  isBlankPageUrl,
  type DisplayUrl,
} from '@shared/url/address-text'
import { BookmarkStar } from './BookmarkStar'
import { SecurityIndicator, type AddressSecurity } from './SecurityIndicator'
import { ZoomIndicator } from './ZoomIndicator'

function focusAndSelect(input: HTMLInputElement | null): void {
  if (input === null) return
  input.focus()
  input.select()
}

/** The URL the bar stands for: a failed load's URL while its error panel shows. */
function pageUrlOf(tab: TabState | null): string {
  if (tab === null) return ''
  return tab.error?.url ?? tab.url
}

function pageSecurity(tab: TabState | null): AddressSecurity {
  if (tab === null) return 'none'
  if (tab.error !== null) return isCertificateError(tab.error.code) ? 'insecure' : 'none'
  return pageSecurityOf(tab.url)
}

/**
 * The address and search field. Shows the active tab's URL (from main's snapshots) until the
 * user edits; edits are per-tab drafts until Enter sends them to the main process.
 */
export function AddressBar() {
  const tab = useTabs(selectActiveTab)
  const tabsReady = useTabs((s) => s.ready)
  const tabs = useTabs((s) => s.tabs)
  const draft = useAddressDrafts((s) => (tab === null ? undefined : s.drafts.get(tab.id)))
  const engine = useSearchEngine()
  const inputRef = useRef<HTMLInputElement>(null)
  const selectOnMouseUp = useRef(false)
  const didInitialFocus = useRef(false)
  const [focused, setFocused] = useState(false)
  const hintId = useId()

  const pageUrl = pageUrlOf(tab)
  const display = useMemo(() => displayUrl(pageUrl), [pageUrl])
  const text = draft?.text ?? display.text
  const editing = draft !== undefined && draft.text !== display.text
  const error = draft?.error ?? null
  const hint = error ?? (focused && editing ? addressHint(text, engine) : null)
  const security = editing || display.text === '' ? 'search' : pageSecurity(tab)
  const showOverlay = !focused && draft === undefined && display.host !== null

  useEffect(() => {
    pruneAddressDrafts(tabs.map((t) => t.id))
  }, [tabs])

  useEffect(
    () =>
      bridge.browser.onFocusAddressBar(() => {
        focusAndSelect(inputRef.current)
      }),
    [],
  )

  // A window that opens on an empty page starts with the caret in the address bar.
  useEffect(() => {
    if (didInitialFocus.current || !tabsReady || tab === null) return
    didInitialFocus.current = true
    if (isBlankPageUrl(tab.url)) focusAndSelect(inputRef.current)
  }, [tabsReady, tab])

  const submit = () => {
    if (tab === null || text.trim() === '') return
    const tabId = tab.id
    const submitted = text
    // Unedited text is a formatted URL; send the real one so e.g. http:// isn't lost.
    const input = editing ? submitted : pageUrl
    const stillCurrent = () => {
      const current = useAddressDrafts.getState().drafts.get(tabId)
      return current === undefined || current.text === submitted
    }
    bridge.tabs.navigate(tabId, input).then(
      () => {
        if (!stillCurrent()) return
        clearAddressDraft(tabId)
        if (useTabs.getState().activeTabId === tabId) inputRef.current?.blur()
      },
      (reason: unknown) => {
        console.error('[address-bar] navigate failed', { tabId }, reason)
        if (stillCurrent())
          setAddressDraft(tabId, { text: submitted, error: ADDRESS_ERROR_MESSAGE })
      },
    )
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      submit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      const input = event.currentTarget
      if (tab !== null && draft !== undefined) {
        flushSync(() => {
          clearAddressDraft(tab.id)
        })
        input.select()
      } else {
        input.blur()
      }
    }
  }

  return (
    <div
      className={cx(
        'flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-border',
        'bg-surface-2 px-2.5 transition-[border-color,box-shadow] duration-100',
        'hover:border-border-strong',
        'focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15',
      )}
    >
      <SecurityIndicator security={security} />
      <div className="relative flex h-full min-w-0 flex-1 items-center">
        <input
          ref={inputRef}
          type="text"
          data-testid="address-bar"
          aria-label="Address and search bar"
          aria-invalid={error !== null}
          aria-describedby={hint === null ? undefined : hintId}
          placeholder="Search or enter address"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          enterKeyHint="go"
          disabled={tab === null}
          value={text}
          className={cx(
            'h-full w-full min-w-0 bg-transparent text-[13px] text-text outline-none select-text',
            'placeholder:text-text-subtle selection:bg-accent/30 selection:text-text',
            showOverlay && 'text-transparent',
          )}
          onChange={(event) => {
            if (tab !== null) setAddressDraft(tab.id, { text: event.target.value, error: null })
          }}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            setFocused(true)
            event.currentTarget.select()
          }}
          onBlur={(event) => {
            setFocused(false)
            selectOnMouseUp.current = false
            event.currentTarget.scrollLeft = 0
            // An untouched draft is no draft: let the bar follow the tab's URL again.
            if (tab !== null && draft?.text === display.text && draft.error === null) {
              clearAddressDraft(tab.id)
            }
          }}
          onMouseDown={(event) => {
            // The first click selects everything; later clicks place the caret.
            if (document.activeElement !== event.currentTarget) selectOnMouseUp.current = true
          }}
          onMouseUp={(event) => {
            if (!selectOnMouseUp.current) return
            selectOnMouseUp.current = false
            const input = event.currentTarget
            // Keep a range the user dragged out; replace a plain click's caret with select-all.
            if (input.selectionStart === input.selectionEnd) input.select()
          }}
        />
        {showOverlay && <DisplayOverlay display={display} />}
      </div>
      {hint !== null && (
        <span
          id={hintId}
          data-testid="address-hint"
          data-state={error === null ? 'hint' : 'error'}
          role={error === null ? undefined : 'alert'}
          className={cx(
            'max-w-[45%] shrink-0 truncate text-[12px]',
            error === null ? 'text-text-subtle' : 'text-danger',
          )}
        >
          {hint}
        </span>
      )}
      {!editing && tab !== null && tab.zoomPercent !== 100 && (
        <ZoomIndicator tabId={tab.id} percent={tab.zoomPercent} />
      )}
      {!editing && <BookmarkStar />}
    </div>
  )
}

/**
 * The unfocused URL with its host emphasised. Drawn over the (transparent-text) input with
 * identical metrics; the input keeps its value for accessibility, selection and tests.
 */
function DisplayOverlay({ display }: { readonly display: DisplayUrl }) {
  const { text, host } = display
  if (host === null) return null
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 flex items-center overflow-hidden text-[13px] whitespace-pre text-text-muted"
    >
      <span className="shrink-0">{text.slice(0, host.start)}</span>
      {/* When space runs out the path goes first, then the host is cut from the left, so its
          registrable end (e.g. evil.example in bank.com.….evil.example) stays visible. */}
      <span dir="rtl" className="min-w-0 shrink overflow-hidden text-ellipsis text-text">
        <bdi dir="ltr">{text.slice(host.start, host.end)}</bdi>
      </span>
      <span className="min-w-0 shrink-[1000] truncate">{text.slice(host.end)}</span>
    </div>
  )
}
