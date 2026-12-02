import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import type { SuggestionPointer, TabId, TabState } from '@shared/ipc/contract'
import { carriedCompletion, mayInlineComplete } from '@shared/suggestions/inline'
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
import {
  enterAction,
  isDropdownOpen,
  moveSelection,
  rowHint,
  useSuggestionView,
} from '../state/suggestions'
import { selectActiveTab, useTabs } from '../state/tabs'
import {
  ADDRESS_ERROR_MESSAGE,
  addressHint,
  displayUrl,
  isBlankPageUrl,
  type DisplayUrl,
} from '@shared/url/address-text'
import {
  closeSuggestions,
  highlight,
  requestSuggestions,
  showText,
  syncOverlay,
  typedAhead,
} from './address-suggestions'
import { BookmarkStar } from './BookmarkStar'
import { LoginKeyButton } from './LoginChooser'
import { PageIconDrag } from './PageIconDrag'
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
 * user edits; edits are per-tab drafts until Enter sends them to the main process. While the
 * user types, main suggests pages (history, bookmarks, open tabs) in a dropdown drawn in an
 * overlay view above the page, and may complete a site's address inline (D2).
 */
export function AddressBar() {
  const tab = useTabs(selectActiveTab)
  const tabsReady = useTabs((s) => s.ready)
  const tabs = useTabs((s) => s.tabs)
  const draft = useAddressDrafts((s) => (tab === null ? undefined : s.drafts.get(tab.id)))
  const view = useSuggestionView((s) => s.view)
  const engine = useSearchEngine()
  const inputRef = useRef<HTMLInputElement>(null)
  const fieldRef = useRef<HTMLDivElement>(null)
  const selectOnMouseUp = useRef(false)
  const didInitialFocus = useRef(false)
  const [focused, setFocused] = useState(false)
  // Whether the bar is where the user types, even while the whole browser UI lacks the focus:
  // a click in the overlay takes it for a moment, and main hands it straight back (D-040).
  const [suggesting, setSuggesting] = useState(false)
  const focusLeftUi = useRef(false)
  const hintId = useId()

  const pageUrl = pageUrlOf(tab)
  const display = useMemo(() => displayUrl(pageUrl), [pageUrl])
  const text = draft?.text ?? display.text
  const editing = draft !== undefined && draft.text !== display.text
  const error = draft?.error ?? null
  const tabView = view !== null && tab !== null && view.tabId === tab.id ? view : null
  const dropdownOpen = suggesting && isDropdownOpen(tabView)
  const rowHintText = dropdownOpen ? rowHint(tabView) : null
  const hint = error ?? (focused && editing ? (rowHintText ?? addressHint(text, engine)) : null)
  const security = editing || display.text === '' ? 'search' : pageSecurity(tab)
  const showOverlay = !focused && draft === undefined && display.host !== null
  const activeTabId = tab?.id ?? null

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

  // The dropdown belongs to the tab it was opened in.
  useEffect(() => {
    closeSuggestions()
  }, [activeTabId])

  // The overlay follows the dropdown: shown with the highlighted row, or hidden.
  const shownRequest = dropdownOpen ? (tabView?.requestId ?? null) : null
  const shownSelection = dropdownOpen ? (tabView?.selected ?? null) : null
  useEffect(() => {
    syncOverlay(useSuggestionView.getState().view, shownRequest !== null, fieldRef.current)
  }, [shownRequest, shownSelection])
  useEffect(
    () => () => {
      syncOverlay(null, false, null)
    },
    [],
  )

  const submitText = (tabId: TabId, submitted: string, input: string) => {
    const stillCurrent = () => {
      const current = useAddressDrafts.getState().drafts.get(tabId)
      return current === undefined || current.text === submitted
    }
    closeSuggestions()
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

  const submit = () => {
    if (tab === null || text.trim() === '') return
    // Unedited text is a formatted URL; send the real one so e.g. http:// isn't lost.
    submitText(tab.id, text, editing ? text : pageUrl)
  }

  /** Opens dropdown row `index` (Enter on a highlighted row, or a click). */
  const openRow = (index: number) => {
    const current = useSuggestionView.getState().view
    const row = current?.rows[index]
    if (current === null || row === undefined) return
    const { tabId, requestId } = current
    if (row.kind === 'typed-url' || row.kind === 'typed-search') {
      // Exactly today's Enter, with what the user typed.
      showText(tabId, current.typed, null, inputRef.current)
      submitText(tabId, current.typed, current.typed)
      return
    }
    const { typed } = current
    closeSuggestions()
    bridge.suggestions.open(requestId, tabId, index).then(
      () => {
        // The bar shows the page's URL again (a switched-from tab keeps no draft either).
        clearAddressDraft(tabId)
        if (useTabs.getState().activeTabId === tabId) inputRef.current?.blur()
      },
      (reason: unknown) => {
        // The row is gone (main no longer has its result, the tab closed): do what Enter
        // does with the typed text instead, which shows an error only if that fails too.
        console.warn('[address-bar] opening a suggestion failed; using the typed text', reason)
        showText(tabId, typed, null, inputRef.current)
        submitText(tabId, typed, typed)
      },
    )
  }

  const removeRow = (index: number) => {
    const current = useSuggestionView.getState().view
    if (current?.rows[index]?.removable !== true) return
    const { tabId, typed, requestId } = current
    // Until the new answer arrives, Enter does what it does with the typed text: the removed
    // row (or any other) is not highlighted any more.
    typedAhead(tabId, typed, null)
    bridge.suggestions.remove(requestId, index).then(
      () => {
        // Ask again for what is typed: the row is gone, the others stay.
        const now = useSuggestionView.getState().view
        if (now?.requestId !== requestId || now.typed !== typed) return
        showText(tabId, typed, null, inputRef.current)
        requestSuggestions(tabId, typed, false, inputRef.current)
      },
      (reason: unknown) => {
        console.error('[address-bar] removing a suggestion failed', reason)
      },
    )
  }

  // Clicks in the overlay arrive from main; they act like the keyboard on that row.
  const pointerHandler = useRef<(pointer: SuggestionPointer) => void>(() => undefined)
  useEffect(() => {
    pointerHandler.current = (pointer) => {
      if (useSuggestionView.getState().view?.requestId !== pointer.requestId) return
      if (pointer.action === 'open') openRow(pointer.index)
      else removeRow(pointer.index)
    }
  })
  useEffect(() => {
    const stopPointer = bridge.suggestions.onPointer((pointer) => {
      pointerHandler.current(pointer)
    })
    // Main closed it (the page or another app got the focus, a resize, a tab switch).
    const stopDismissed = bridge.suggestions.onDismissed(() => {
      closeSuggestions(true, inputRef.current)
    })
    return () => {
      stopPointer()
      stopDismissed()
    }
  }, [])

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (tab === null) return
    const input = event.currentTarget
    const typed = input.value
    const native = event.nativeEvent as Partial<InputEvent>
    const allowInline = mayInlineComplete({
      inputType: native.inputType ?? '',
      isComposing: native.isComposing ?? false,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
      valueLength: typed.length,
    })
    // Typing the next letters of a completion keeps it until main answers.
    const carried = allowInline ? carriedCompletion(typed, tabView?.inline ?? null) : null
    typedAhead(tab.id, typed, carried)
    if (carried === null) setAddressDraft(tab.id, { text: typed, error: null })
    else showText(tab.id, carried, [typed.length, carried.length], input)
    requestSuggestions(tab.id, typed, allowInline, input)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    const input = event.currentTarget
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.altKey || event.metaKey || event.ctrlKey || tab === null) return
      if (dropdownOpen && tabView !== null) {
        event.preventDefault()
        highlight(moveSelection(tabView, event.key === 'ArrowDown' ? 1 : -1), input)
      } else if (event.key === 'ArrowDown' && editing) {
        event.preventDefault()
        requestSuggestions(tab.id, text, false, input)
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const action = enterAction(dropdownOpen ? tabView : null)
      if (action.kind === 'open') openRow(action.index)
      else submit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (tabView !== null && (dropdownOpen || tabView.inline !== null || tabView.explicit)) {
        // The first Escape goes back to what was typed and closes the dropdown.
        closeSuggestions(true, input)
        return
      }
      if (tab !== null && draft !== undefined) {
        flushSync(() => {
          clearAddressDraft(tab.id)
        })
        input.select()
      } else {
        input.blur()
      }
    } else if (event.key === 'Delete' && event.shiftKey && dropdownOpen && tabView !== null) {
      // Shift+Delete removes a highlighted history row, as in other browsers.
      if (tabView.rows[tabView.selected]?.removable === true) {
        event.preventDefault()
        removeRow(tabView.selected)
      }
    }
  }

  return (
    <div
      ref={fieldRef}
      className={cx(
        'flex h-[30px] min-w-0 flex-1 items-center gap-2 rounded-lg border border-border',
        'bg-surface-2 px-2.5 transition-[border-color,box-shadow] duration-100',
        'hover:border-border-strong',
        'focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15',
      )}
    >
      <PageIconDrag tab={editing ? null : tab}>
        <SecurityIndicator security={security} />
      </PageIconDrag>
      <div className="relative flex h-full min-w-0 flex-1 items-center">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          data-testid="address-bar"
          aria-label="Address and search bar"
          aria-invalid={error !== null}
          aria-describedby={hint === null ? undefined : hintId}
          aria-expanded={dropdownOpen}
          aria-autocomplete="both"
          data-suggestions={dropdownOpen ? 'open' : 'closed'}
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
          onChange={onChange}
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            setFocused(true)
            setSuggesting(true)
            // Focus coming back while the dropdown is open (after a click in the overlay)
            // keeps the caret; otherwise focusing the bar selects its text.
            const returning = focusLeftUi.current && useSuggestionView.getState().view !== null
            focusLeftUi.current = false
            if (!returning) event.currentTarget.select()
          }}
          onBlur={(event) => {
            const input = event.currentTarget
            setFocused(false)
            selectOnMouseUp.current = false
            input.scrollLeft = 0
            // An untouched draft is no draft: let the bar follow the tab's URL again.
            if (tab !== null && draft?.text === display.text && draft.error === null) {
              clearAddressDraft(tab.id)
            }
            // When the whole UI loses the focus (to the page, the overlay or another app), main
            // decides whether the dropdown closes (D-040). Focus moving within the UI closes it.
            focusLeftUi.current = dropdownOpen && !document.hasFocus()
            setTimeout(() => {
              if (document.activeElement === input) return
              setSuggesting(false)
              closeSuggestions(true, input)
            }, 0)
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
      {!editing && <LoginKeyButton />}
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
