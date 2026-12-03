import {
  ArrowLeft,
  ArrowRight,
  EllipsisVertical,
  HatGlasses,
  RotateCw,
  Sparkles,
  X,
} from 'lucide-react'
import type { TabState } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { requestInputFocus } from '../state/chat'
import { selectSidebarShown, setSidebarOpen, useSidebar } from '../state/sidebar'
import { goBack, goForward, reloadTab, stopTab } from '../state/tab-actions'
import { selectActiveTab, useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { AddressBar } from './AddressBar'
import { DownloadsButton } from './DownloadsButton'
import { ShieldButton } from './ShieldButton'

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const

/**
 * Navigation row under the title bar: back, forward, reload/stop, the address bar, the ad
 * blocking shield (web pages), (once there are downloads) the downloads button, the AI sidebar toggle and, on Windows and
 * Linux, the application menu button.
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
      <ShieldButton />
      <PrivateBadge />
      <DownloadsButton />
      <AiSidebarButton />
      <AppMenuButton />
    </nav>
  )
}

/** Marks a private window (D-049); its new-tab page explains what that means. */
function PrivateBadge() {
  const isPrivate = useWindowState((s) => s.isPrivate)
  if (!isPrivate) return null
  return (
    <div
      data-testid="private-badge"
      role="note"
      title="Private window: history, cookies and site data are not kept after you close all private windows"
      className="ml-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2 text-[12px] font-medium text-text-muted"
    >
      <HatGlasses size={14} strokeWidth={1.75} aria-hidden />
      Private
    </div>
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

/** Opens and closes the AI sidebar (also Cmd/Ctrl+Shift+.). */
function AiSidebarButton() {
  const open = useSidebar(selectSidebarShown)
  const shortcut = bridge.platform === 'darwin' ? '⌘⇧.' : 'Ctrl+Shift+.'
  return (
    <IconButton
      data-testid="ai-sidebar-toggle"
      label={open ? 'Close the AI sidebar' : 'Open the AI sidebar'}
      tooltip={`${open ? 'Close' : 'Open'} the AI sidebar (${shortcut})`}
      aria-pressed={open}
      className={cx('ml-0.5', open && 'bg-surface-3 text-accent hover:text-accent')}
      onClick={() => {
        setSidebarOpen(!open)
        // Opening it is about to chat: the input takes the focus.
        if (!open) requestInputFocus()
      }}
    >
      <Sparkles {...ICON} />
    </IconButton>
  )
}

/**
 * Windows and Linux: the application menu (File, Edit, View, History, Bookmarks, Window with
 * the open windows, …). The title bar there is the browser UI's, so the window has no native
 * menu bar (D-063); macOS shows the menu in its own menu bar.
 */
function AppMenuButton() {
  if (bridge.platform === 'darwin') return null
  return (
    <IconButton
      data-testid="app-menu-button"
      label="Menu"
      tooltip="Menu"
      aria-haspopup="menu"
      className="ml-0.5"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const anchor = {
          x: Math.max(0, Math.round(rect.left)),
          y: Math.max(0, Math.round(rect.bottom)),
        }
        bridge.window.showAppMenu(anchor).catch((error: unknown) => {
          console.error('[toolbar] showing the application menu failed', error)
        })
      }}
    >
      <EllipsisVertical {...ICON} />
    </IconButton>
  )
}
