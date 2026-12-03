import type { LucideIcon } from 'lucide-react'
import { Database, Layers, MessageSquareMore, Zap } from 'lucide-react'
import { useId } from 'react'
import { cx } from '../../ui/cx'

interface Feature {
  readonly title: string
  readonly description: string
  readonly icon: LucideIcon
}

/** Works today (P2-4): opens the page's Ask AI input. */
const ASK_AI: Feature = {
  title: 'Ask AI',
  description: 'Ask your models a question in the AI sidebar',
  icon: MessageSquareMore,
}

/**
 * Works today in the AI sidebar (P3-3), not from this page: a hint that says where, not a
 * control.
 */
export const RESEARCH_HINT: Feature = {
  title: 'Research',
  description: 'Attach your open tabs in the AI sidebar and ask across them, with sources',
  icon: Layers,
}

/** Later phases of the roadmap: shown as plans, not as controls (D-127). */
export const LATER_FEATURES: readonly Feature[] = [
  { title: 'Automate', description: 'Let AI browse and complete tasks', icon: Zap },
  { title: 'Memory', description: 'Use your personal browsing memory', icon: Database },
]

const CARD = 'relative flex flex-col items-center rounded-xl border px-4 pt-5 pb-4 text-center'

/**
 * What the AI layers do (D-127). Ask AI is a real button: it switches the input above to Ask
 * AI and focuses it. Research works in the AI sidebar (P3-3, D-145): plain text saying so.
 * The others belong to later phases: plain text marked "Coming later". Neither is focusable
 * or has hover states, so nothing looks clickable that is not.
 */
export function FeatureCards({ onAskAi }: { readonly onAskAi: () => void }) {
  const { icon: AskIcon } = ASK_AI
  const { icon: ResearchIcon } = RESEARCH_HINT
  const descriptionId = useId()
  return (
    <ul
      aria-label="AI features"
      data-testid="feature-cards"
      className="grid w-full grid-cols-2 gap-3 md:grid-cols-4"
    >
      {/*
        A heading like the other cards, holding the button (a heading cannot sit inside a
        button); the button's ::after covers the card, so the whole card is its target.
      */}
      <li
        data-testid="feature-card"
        data-available="true"
        className={cx(
          CARD,
          'border-border bg-surface-2/70 transition-colors duration-100',
          'hover:border-accent/60 hover:bg-surface-2 has-[:focus-visible]:border-accent',
        )}
      >
        <AskIcon size={24} strokeWidth={1.75} aria-hidden="true" className="text-accent" />
        <h3 data-testid="feature-card-title" className="mt-2.5 text-[14px] font-semibold text-text">
          <button
            type="button"
            data-testid="feature-card-ask-ai"
            aria-describedby={descriptionId}
            className="cursor-pointer rounded after:absolute after:inset-0 after:rounded-xl after:content-['']"
            onClick={onAskAi}
          >
            {ASK_AI.title}
          </button>
        </h3>
        <p id={descriptionId} className="mt-1 text-[12.5px] leading-snug text-text-muted">
          {ASK_AI.description}
        </p>
      </li>
      <li
        data-testid="feature-card"
        data-available="sidebar"
        className={cx(CARD, 'border-border/70 bg-surface-2/40')}
      >
        <ResearchIcon size={24} strokeWidth={1.75} aria-hidden="true" className="text-text-muted" />
        <h3
          data-testid="feature-card-title"
          className="mt-2.5 text-[14px] font-semibold text-text-muted"
        >
          {RESEARCH_HINT.title}
        </h3>
        <p className="mt-1 text-[12.5px] leading-snug text-text-subtle">
          {RESEARCH_HINT.description}
        </p>
        <span
          data-testid="feature-card-where"
          className="mt-2.5 rounded border border-border px-1.5 py-px text-[10px] font-medium tracking-wide text-text-subtle"
        >
          In the AI sidebar
        </span>
      </li>
      {LATER_FEATURES.map(({ title, description, icon: Icon }) => (
        <li
          key={title}
          data-testid="feature-card"
          data-available="false"
          className={cx(CARD, 'border-border/70 bg-surface-2/40')}
        >
          <Icon size={24} strokeWidth={1.75} aria-hidden="true" className="text-text-subtle" />
          <h3
            data-testid="feature-card-title"
            className="mt-2.5 text-[14px] font-semibold text-text-muted"
          >
            {title}
          </h3>
          <p className="mt-1 text-[12.5px] leading-snug text-text-subtle">{description}</p>
          <span
            data-testid="feature-card-later"
            className="mt-2.5 rounded border border-border px-1.5 py-px text-[10px] font-medium tracking-wide text-text-subtle"
          >
            Coming later
          </span>
        </li>
      ))}
    </ul>
  )
}
