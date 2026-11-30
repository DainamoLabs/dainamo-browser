import { ArrowDown } from 'lucide-react'
import { IconButton } from '../../ui/components/IconButton'
import { bridge } from '../bridge'
import { downloadProgress } from '../state/download-progress'
import { useDownloads } from '../state/downloads'

/** Ring geometry, in the 28px button's coordinates. */
const SIZE = 22
const STROKE = 2
const RADIUS = (SIZE - STROKE) / 2
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

/**
 * The toolbar's downloads button: appears with the first download of the session, shows a
 * progress ring while downloads are active (spinning when a size is unknown), and opens the
 * downloads page.
 */
export function DownloadsButton() {
  const summary = useDownloads()
  if (summary.started === 0 && summary.active === 0) return null
  const progress = downloadProgress(summary)
  const active = summary.active > 0
  const label = active
    ? `Downloads: ${summary.active} in progress${progress === null ? '' : `, ${Math.round(progress * 100)}%`}`
    : 'Downloads'

  return (
    <IconButton
      data-testid="downloads-button"
      data-active={active}
      data-progress={progress === null ? undefined : progress.toFixed(2)}
      label={label}
      className="relative ml-1"
      onClick={() => {
        bridge.downloads.showPage().catch((error: unknown) => {
          console.error('[downloads] could not open the downloads page', error)
        })
      }}
    >
      <ArrowDown
        size={active ? 13 : 16}
        strokeWidth={active ? 2 : 1.75}
        aria-hidden="true"
        className={active ? 'text-text' : undefined}
      />
      {active && (
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className={
            progress === null
              ? 'absolute inset-[3px] animate-spin motion-reduce:animate-[spin_2s_linear_infinite]'
              : 'absolute inset-[3px] -rotate-90'
          }
        >
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth={STROKE}
          />
          <circle
            data-testid="downloads-ring"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - (progress ?? 0.25))}
            className="transition-[stroke-dashoffset] duration-200"
          />
        </svg>
      )}
    </IconButton>
  )
}
