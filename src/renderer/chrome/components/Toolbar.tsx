import { ArrowLeft, ArrowRight, RotateCw, X } from 'lucide-react'
import type { TabState } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { goBack, goForward, reloadTab, stopTab } from '../state/tab-actions'
import { selectActiveTab, useTabs } from '../state/tabs'
import { AddressBar } from './AddressBar'
import { DownloadsButton } from './DownloadsButton'

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const

/**
 * Navigation row under the title bar: back, forward, reload/stop, the address bar and (once
 * there are downloads) the downloads button.
 */
export function Toolbar() {
  const tab = useTabs(selectActiveTab)

  return (
    <nav
      data-testid="toolbar"
      aria-label="Navigation"
      className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border bg-surface-1 px-2"
    >
      <IconButton
        data-testid="back-button"
        label="Back"
        disabled={tab?.canGoBack !== true}
        onClick={() => {
          if (tab !== null) goBack(tab.id)
        }}
      >
        <ArrowLeft {...ICON} />
      </IconButton>
      <IconButton
        data-testid="forward-button"
        label="Forward"
        disabled={tab?.canGoForward !== true}
        onClick={() => {
          if (tab !== null) goForward(tab.id)
        }}
      >
        <ArrowRight {...ICON} />
      </IconButton>
      <ReloadButton tab={tab} />
      <div className="ml-1.5 flex min-w-0 flex-1">
        <AddressBar />
      </div>
      <DownloadsButton />
    </nav>
  )
}

/** Reload, or Stop while the page loads. Shift-click (or Shift+Enter) bypasses the cache. */
function ReloadButton({ tab }: { readonly tab: TabState | null }) {
  const isLoading = tab?.isLoading === true

  const activate = (bypassCache: boolean) => {
    if (tab === null) return
    if (isLoading) stopTab(tab.id)
    else reloadTab(tab.id, { bypassCache })
  }

  return (
    <IconButton
      data-testid="reload-button"
      data-state={isLoading ? 'stop' : 'reload'}
      label={isLoading ? 'Stop loading' : 'Reload'}
      tooltip={isLoading ? 'Stop loading this page' : 'Reload (Shift-click to bypass the cache)'}
      disabled={tab === null}
      onClick={(event) => {
        activate(event.shiftKey)
      }}
      onKeyDown={(event) => {
        // A keyboard-activated click doesn't reliably carry modifiers, so handle Shift+Enter here.
        if (event.key === 'Enter' && event.shiftKey) {
          event.preventDefault()
          activate(true)
        }
      }}
    >
      {isLoading ? <X {...ICON} /> : <RotateCw {...ICON} />}
    </IconButton>
  )
}
