import { useCallback, useEffect, useState } from 'react'
import { VolumeX, X } from 'lucide-react'
import type { MutedSite } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { SettingsCard, StatusLine } from './SettingsControls'

/**
 * Sites muted from the tab menu (D-067), with a way to unmute each. Origins are untrusted
 * and rendered as plain text.
 */
export function MutedSitesCard() {
  const [sites, setSites] = useState<readonly MutedSite[] | null>(null)
  const [error, setError] = useState(false)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    bridge.mutedSites.list().then(
      (list) => {
        setSites(list)
        setError(false)
      },
      (reason: unknown) => {
        console.error('[settings] could not list muted sites', reason)
        setError(true)
      },
    )
  }, [])
  useEffect(refresh, [refresh])
  useVisibilityRefresh(refresh)

  const unmute = (origin: string) => {
    if (bridge === undefined) return
    bridge.mutedSites.remove(origin).then(refresh, (reason: unknown) => {
      console.error('[settings] could not unmute a site', reason)
      setError(true)
    })
  }

  return (
    <SettingsCard title="Muted sites" data-testid="muted-sites">
      {sites !== null && sites.length === 0 && (
        <p data-testid="muted-sites-empty" className="text-[13px] text-text-muted">
          No muted sites. Right-click a tab and choose Mute Site to silence every tab of that site,
          now and later.
        </p>
      )}
      {sites?.map((site) => (
        <div
          key={site.origin}
          data-testid="muted-site"
          data-origin={site.origin}
          className="flex items-center gap-3 py-2 first:pt-0 last:pb-0"
        >
          <VolumeX
            size={15}
            strokeWidth={1.75}
            aria-hidden="true"
            className="shrink-0 text-text-muted"
          />
          <span className="min-w-0 flex-1 truncate text-[13px] text-text">{site.origin}</span>
          <IconButton
            data-testid="muted-site-remove"
            label={`Unmute ${site.origin}`}
            tooltip="Unmute this site"
            onClick={() => {
              unmute(site.origin)
            }}
          >
            <X size={15} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </div>
      ))}
      {error && (
        <StatusLine kind="error" data-testid="muted-sites-error">
          Muted sites could not be loaded or changed.
        </StatusLine>
      )}
    </SettingsCard>
  )
}
