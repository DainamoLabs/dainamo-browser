import type { LucideIcon } from 'lucide-react'
import { Database, Layers, MessageSquareMore, Zap } from 'lucide-react'

const FEATURES: readonly {
  readonly title: string
  readonly description: string
  readonly icon: LucideIcon
}[] = [
  {
    title: 'Ask AI',
    description: 'Get answers, summarize pages, and more',
    icon: MessageSquareMore,
  },
  { title: 'Research', description: 'Gather and compare information across tabs', icon: Layers },
  { title: 'Automate', description: 'Let AI browse and complete tasks', icon: Zap },
  { title: 'Memory', description: 'Use your personal browsing memory', icon: Database },
]

/**
 * What the AI layers will do. Not built yet, so the cards are plain text: no buttons, not
 * focusable, each marked WIP.
 */
export function FeatureCards() {
  return (
    <ul
      aria-label="Coming soon"
      data-testid="feature-cards"
      className="grid w-full grid-cols-2 gap-3 md:grid-cols-4"
    >
      {FEATURES.map(({ title, description, icon: Icon }) => (
        <li
          key={title}
          data-testid="feature-card"
          className="relative flex flex-col items-center rounded-xl border border-border bg-surface-2/70 px-4 pt-5 pb-4 text-center"
        >
          <span
            data-testid="feature-card-wip"
            className="absolute top-2 right-2 rounded border border-border px-1.5 py-px text-[10px] font-medium tracking-wide text-text-subtle"
          >
            WIP
          </span>
          <Icon size={24} strokeWidth={1.75} aria-hidden="true" className="text-accent" />
          <h3 className="mt-2.5 text-[14px] font-semibold text-text">{title}</h3>
          <p className="mt-1 text-[12.5px] leading-snug text-text-muted">{description}</p>
        </li>
      ))}
    </ul>
  )
}
