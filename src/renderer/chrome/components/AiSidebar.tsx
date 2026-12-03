import {
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { History, SquarePen, Sparkles, X } from 'lucide-react'
import { AI_SIDEBAR_WIDTH } from '@shared/settings/schema'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { newChat, showHistory, useChat } from '../state/chat'
import { ChatPanel } from './chat/ChatPanel'
import { ConversationList } from './chat/ConversationList'
import {
  clampSidebarWidth,
  draggedSidebarWidth,
  maxSidebarWidth,
  SIDEBAR_KEY_STEP,
} from '../layout/sidebar-width'
import { saveSidebarWidth, selectSidebarShown, setSidebarOpen, useSidebar } from '../state/sidebar'

const subscribeToResize = (onChange: () => void) => {
  window.addEventListener('resize', onChange)
  return () => {
    window.removeEventListener('resize', onChange)
  }
}
const viewportWidth = () => window.innerWidth

/**
 * The AI sidebar (D-033): a panel to the right of the web content, part of the browser UI.
 * The content area beside it shrinks, so main lays the page out around it (content insets).
 * It holds the window's chat (P2-2), which main keeps while the sidebar is closed.
 */
export function AiSidebar() {
  const open = useSidebar(selectSidebarShown)
  const savedWidth = useSidebar((state) => state.width)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const drag = useRef<{
    readonly pointerId: number
    readonly startX: number
    readonly startWidth: number
  } | null>(null)
  const viewport = useSyncExternalStore(subscribeToResize, viewportWidth)
  const hasMessages = useChat((state) => (state.snapshot?.messages.length ?? 0) > 0)
  // Saved chats (P3-1): regular windows only; a private window never sees the list (D-139).
  const isPrivate = useChat((state) => state.snapshot?.isPrivate !== false)
  const view = useChat((state) => state.view)
  const showingHistory = view === 'history' && !isPrivate
  if (!open) return null
  // At most half the window; the saved width comes back when the window is wide again.
  const width = Math.min(dragWidth ?? savedWidth, maxSidebarWidth(viewport))

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width }
    setDragWidth(width)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (current?.pointerId !== event.pointerId) return
    setDragWidth(draggedSidebarWidth(current.startWidth, current.startX, event.clientX, viewport))
  }
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (current?.pointerId !== event.pointerId) return
    drag.current = null
    const final = draggedSidebarWidth(current.startWidth, current.startX, event.clientX, viewport)
    setDragWidth(null)
    if (final !== savedWidth) saveSidebarWidth(final)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      event.key === 'ArrowLeft'
        ? SIDEBAR_KEY_STEP
        : event.key === 'ArrowRight'
          ? -SIDEBAR_KEY_STEP
          : 0
    if (delta === 0) return
    event.preventDefault()
    saveSidebarWidth(clampSidebarWidth(width + delta, viewport))
  }

  return (
    <aside
      data-testid="ai-sidebar"
      aria-label="AI sidebar"
      style={{ width }}
      className="relative flex shrink-0 flex-col border-l border-border bg-surface-1"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the AI sidebar"
        aria-valuemin={AI_SIDEBAR_WIDTH.min}
        aria-valuemax={maxSidebarWidth(viewport)}
        aria-valuenow={width}
        tabIndex={0}
        data-testid="ai-sidebar-resize"
        className={cx(
          'absolute inset-y-0 -left-px z-10 w-1.5 cursor-col-resize outline-none',
          'transition-colors duration-100 hover:bg-accent/40 focus-visible:bg-accent/60',
          dragWidth !== null && 'bg-accent/60',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      />
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3.5">
        <Sparkles size={15} strokeWidth={1.75} aria-hidden="true" className="text-accent" />
        <h2 className="text-[13px] font-semibold text-text">
          {showingHistory ? 'Chats' : 'Dainamo AI'}
        </h2>
        <div className="flex-1" />
        {!isPrivate && (
          <IconButton
            data-testid="chat-history-toggle"
            label={showingHistory ? 'Back to the chat' : 'Saved chats'}
            aria-pressed={showingHistory}
            className={cx(showingHistory && 'bg-surface-3 text-text')}
            onClick={() => {
              showHistory(!showingHistory)
            }}
          >
            <History size={15} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          data-testid="chat-new"
          label="New chat"
          disabled={!hasMessages && !showingHistory}
          onClick={newChat}
        >
          <SquarePen size={15} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton
          data-testid="ai-sidebar-close"
          label="Close the AI sidebar"
          onClick={() => {
            setSidebarOpen(false)
          }}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </header>
      {showingHistory ? <ConversationList /> : <ChatPanel />}
    </aside>
  )
}
