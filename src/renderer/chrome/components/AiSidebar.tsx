import {
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { Cpu, HardDrive, ShieldCheck, Sparkles, X } from 'lucide-react'
import { AI_SIDEBAR_WIDTH } from '@shared/settings/schema'
import { DainamoMark } from '../../ui/brand/DainamoMark'
import { IconButton } from '../../ui/components/IconButton'
import { WipBadge } from '../../ui/components/WipBadge'
import { cx } from '../../ui/cx'
import {
  clampSidebarWidth,
  draggedSidebarWidth,
  maxSidebarWidth,
  SIDEBAR_KEY_STEP,
} from '../layout/sidebar-width'
import { saveSidebarWidth, setSidebarOpen, useSidebar } from '../state/sidebar'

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
 * Phase 1 shows what is coming, clearly marked WIP: there is no chat and nothing is sent.
 */
export function AiSidebar() {
  const open = useSidebar((state) => state.open)
  const savedWidth = useSidebar((state) => state.width)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const drag = useRef<{
    readonly pointerId: number
    readonly startX: number
    readonly startWidth: number
  } | null>(null)
  const viewport = useSyncExternalStore(subscribeToResize, viewportWidth)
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
        <h2 className="text-[13px] font-semibold text-text">Dainamo AI</h2>
        <WipBadge data-testid="ai-sidebar-wip" />
        <div className="flex-1" />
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
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6">
        <DainamoMark size={36} className="opacity-90" />
        <h3 className="mt-4 text-[15px] font-semibold tracking-tight text-text">
          Your web. Your models. Your rules.
        </h3>
        <p className="mt-2 text-[13px] leading-relaxed text-text-muted">
          This is where Dainamo&apos;s assistant will live: ask about the page you are on, research
          across your tabs and hand off tasks, with you in charge of every step.
        </p>
        <ul className="mt-5 flex flex-col gap-3.5">
          <Point icon={<Cpu size={15} strokeWidth={1.75} aria-hidden="true" />} title="Any model">
            Local models (Ollama, LM Studio, llama.cpp) or a provider you choose. No account
            required.
          </Point>
          <Point
            icon={<HardDrive size={15} strokeWidth={1.75} aria-hidden="true" />}
            title="Local-first"
          >
            Nothing leaves your device unless you pick a cloud model.
          </Point>
          <Point
            icon={<ShieldCheck size={15} strokeWidth={1.75} aria-hidden="true" />}
            title="You approve"
          >
            Actions with real effects, like purchases or sending messages, wait for your approval.
          </Point>
        </ul>
        <p
          data-testid="ai-sidebar-status"
          className="mt-auto rounded-lg border border-border bg-surface-2/60 px-3.5 py-3 text-[12px] leading-relaxed text-text-muted"
        >
          AI is not available yet. It arrives in a later version; nothing you do here is sent
          anywhere.
        </p>
      </div>
    </aside>
  )
}

function Point({
  icon,
  title,
  children,
}: {
  readonly icon: ReactNode
  readonly title: string
  readonly children: ReactNode
}) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface-2 text-text-muted">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[13px] font-medium text-text">{title}</span>
        <span className="text-[12px] leading-relaxed text-text-muted">{children}</span>
      </span>
    </li>
  )
}
