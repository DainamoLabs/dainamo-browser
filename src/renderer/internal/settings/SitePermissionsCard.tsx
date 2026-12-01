import { useCallback, useEffect, useState } from 'react'
import { Bell, Camera, MapPin, Mic, Network, X } from 'lucide-react'
import {
  PERMISSION_LABELS,
  type SitePermission,
  type SitePermissionEntry,
} from '@shared/permissions'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { SettingsCard, StatusLine } from './SettingsControls'

const ICONS: Readonly<Record<SitePermission, typeof MapPin>> = {
  geolocation: MapPin,
  notifications: Bell,
  camera: Camera,
  microphone: Mic,
  'local-network': Network,
}

/**
 * Remembered answers to site permission prompts (D-032), with a way to forget each one so
 * the site is asked again. Origins are untrusted and rendered as plain text.
 */
export function SitePermissionsCard() {
  const [entries, setEntries] = useState<readonly SitePermissionEntry[] | null>(null)
  const [error, setError] = useState(false)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    bridge.permissions.list().then(
      (list) => {
        setEntries(list)
        setError(false)
      },
      (reason: unknown) => {
        console.error('[settings] could not list site permissions', reason)
        setError(true)
      },
    )
  }, [])
  useEffect(refresh, [refresh])
  useVisibilityRefresh(refresh)

  const revoke = (entry: SitePermissionEntry) => {
    if (bridge === undefined) return
    bridge.permissions.revoke(entry.origin, entry.permission).then(refresh, (reason: unknown) => {
      console.error('[settings] could not remove a site permission', reason)
      setError(true)
    })
  }

  return (
    <SettingsCard title="Site permissions" data-testid="site-permissions">
      {entries !== null && entries.length === 0 && (
        <p data-testid="site-permissions-empty" className="text-[13px] text-text-muted">
          No site has asked yet. When a site asks to use your location, camera, microphone or
          notifications, Dainamo asks you and remembers your answer here.
        </p>
      )}
      {entries?.map((entry) => {
        const Icon = ICONS[entry.permission]
        const allowed = entry.decision === 'allow'
        return (
          <div
            key={`${entry.permission} ${entry.origin}`}
            data-testid="site-permission"
            data-origin={entry.origin}
            data-permission={entry.permission}
            data-decision={entry.decision}
            className="flex items-center gap-3 py-2 first:pt-0 last:pb-0"
          >
            <Icon
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="shrink-0 text-text-muted"
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] text-text">{entry.origin}</span>
              <span className="text-[12px] text-text-subtle">
                {PERMISSION_LABELS[entry.permission]}
              </span>
            </div>
            <span
              className={cx(
                'shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium',
                allowed
                  ? 'border-success/30 bg-success/10 text-success'
                  : 'border-danger/30 bg-danger/10 text-danger',
              )}
            >
              {allowed ? 'Allowed' : 'Blocked'}
            </span>
            <IconButton
              data-testid="site-permission-remove"
              label={`Forget the ${PERMISSION_LABELS[entry.permission].toLowerCase()} decision for ${entry.origin}`}
              tooltip="Forget this decision: the site will ask again"
              onClick={() => {
                revoke(entry)
              }}
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>
        )
      })}
      {error && (
        <StatusLine kind="error" data-testid="site-permissions-error">
          Site permissions could not be loaded or changed.
        </StatusLine>
      )}
    </SettingsCard>
  )
}
