import { ExternalLink } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { useActivationDelay } from '../../ui/hooks/use-activation-delay'
import { resolveExternalRequest } from '../state/tab-actions'
import { selectActiveTab, useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { externalTargetLabel } from './external-request-text'

/**
 * Asks before handing a page's mailto:/tel:/app link to the OS. Part of the chrome (above
 * the content area, which shrinks), never drawn over the page. The origin and app name are
 * untrusted and rendered as plain text. Open is not auto-focused, so a stray Enter can't
 * launch an app, and it ignores activation briefly after appearing (clickjacking).
 */
export function ExternalRequestBar() {
  const tab = useTabs(selectActiveTab)
  const request = tab?.externalRequest ?? null
  const windowFocused = useWindowState((state) => state.isFocused)
  const guard = useActivationDelay(request?.id, windowFocused)
  if (tab === null || request === null) return null

  const answer = (allow: boolean) => {
    resolveExternalRequest(tab.id, request.id, allow)
  }

  return (
    <section
      data-testid="external-request-bar"
      aria-label="Open external app"
      className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      <ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" className="text-text-muted" />
      <p className="min-w-0 flex-1 truncate text-[13px] text-text-muted">
        <span className="font-medium text-text">{request.origin}</span> wants to open{' '}
        {externalTargetLabel(request)}
      </p>
      <div className="flex shrink-0 gap-2">
        <Button
          data-testid="external-deny"
          onClick={() => {
            answer(false)
          }}
        >
          Cancel
        </Button>
        <Button
          variant="primary"
          data-testid="external-allow"
          data-armed={guard.armed}
          aria-disabled={!guard.armed}
          className={guard.armed ? undefined : 'opacity-60'}
          onPointerDown={guard.onPointerDown}
          onClick={(event) => {
            if (guard.accepts(event)) answer(true)
          }}
        >
          Open
        </Button>
      </div>
    </section>
  )
}
