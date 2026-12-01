import { Bell, Camera, MapPin, Mic, Network } from 'lucide-react'
import { permissionRequestText, type SitePermission } from '@shared/permissions'
import { Button } from '../../ui/components/Button'
import { useActivationDelay } from '../../ui/hooks/use-activation-delay'
import { bridge } from '../bridge'
import { selectActiveTab, useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { OriginText } from './OriginText'

const ICON = {
  size: 16,
  strokeWidth: 1.75,
  'aria-hidden': true,
  className: 'text-text-muted',
} as const

function PermissionIcon({ permissions }: { readonly permissions: readonly SitePermission[] }) {
  if (permissions.includes('camera')) return <Camera {...ICON} />
  if (permissions.includes('microphone')) return <Mic {...ICON} />
  if (permissions.includes('notifications')) return <Bell {...ICON} />
  if (permissions.includes('local-network')) return <Network {...ICON} />
  return <MapPin {...ICON} />
}

/**
 * Asks whether the active tab's site may use a permission (D-032). Like the external-app
 * prompt (D-017) it sits above the content area, never over the page, so a page can neither
 * draw nor click it. The origin is plain text, cut from the left when long (`OriginText`). Allow is not focused (a stray
 * Enter must not grant anything) and ignores activation briefly after appearing or after
 * the window regains focus (clickjacking). Both answers are remembered for the site.
 */
export function PermissionPromptBar() {
  const tab = useTabs(selectActiveTab)
  const request = tab?.permissionRequest ?? null
  const windowFocused = useWindowState((state) => state.isFocused)
  const guard = useActivationDelay(request?.id, windowFocused)
  if (tab === null || request === null) return null

  const answer = (allow: boolean) => {
    bridge.permissions.resolveRequest(tab.id, request.id, allow).catch((error: unknown) => {
      console.error('[permissions] answering the prompt failed', { tabId: tab.id }, error)
    })
  }

  return (
    <section
      data-testid="permission-prompt"
      data-permissions={request.permissions.join(' ')}
      aria-label="Permission request"
      className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      <PermissionIcon permissions={request.permissions} />
      <p className="flex min-w-0 flex-1 overflow-hidden text-[13px] whitespace-pre text-text-muted">
        <OriginText origin={request.origin} testId="permission-origin" />
        <span className="shrink-0">{` wants to ${permissionRequestText(request.permissions)}`}</span>
      </p>
      <div className="flex shrink-0 gap-2">
        <Button
          data-testid="permission-block"
          onClick={() => {
            answer(false)
          }}
        >
          Block
        </Button>
        <Button
          variant="primary"
          data-testid="permission-allow"
          data-armed={guard.armed}
          aria-disabled={!guard.armed}
          className={guard.armed ? undefined : 'opacity-60'}
          onPointerDown={guard.onPointerDown}
          onClick={(event) => {
            if (guard.accepts(event)) answer(true)
          }}
        >
          Allow
        </Button>
      </div>
    </section>
  )
}
