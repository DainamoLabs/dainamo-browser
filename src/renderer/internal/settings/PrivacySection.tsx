import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { WipBadge } from '../../ui/components/WipBadge'
import { bridge } from '../bridge'
import { ClearBrowsingDataDialog } from './ClearBrowsingDataDialog'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

/** Clearing browsing data, and (from M9) per-site permission decisions. */
export function PrivacySection() {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [cleared, setCleared] = useState(false)

  return (
    <SettingsSection id="privacy" title="Privacy">
      <SettingsCard>
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[13px] text-text">Clear browsing data</span>
            <span className="text-[12px] text-text-subtle">
              History, cookies and other site data, and cached files
            </span>
          </div>
          <Button
            data-testid="clear-data-open"
            onClick={() => {
              setCleared(false)
              setDialogOpen(true)
            }}
          >
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
            Clear data…
          </Button>
        </div>
      </SettingsCard>
      {cleared && (
        <StatusLine kind="info" data-testid="clear-data-done">
          Browsing data cleared.
        </StatusLine>
      )}
      <SettingsCard
        title="Site permissions"
        badge={<WipBadge data-testid="permissions-wip" />}
        data-testid="site-permissions"
      >
        <p className="text-[13px] text-text-muted">
          Sites cannot use your camera, microphone, location or notifications yet: every request is
          blocked. Asking you, and remembering your answer for each site, arrives in a later
          version. Those decisions will be listed here.
        </p>
      </SettingsCard>
      <ClearBrowsingDataDialog
        open={dialogOpen}
        onCancel={() => {
          setDialogOpen(false)
        }}
        onConfirm={async (request) => {
          if (bridge === undefined) throw new Error('settings are unavailable')
          await bridge.settings.clearBrowsingData(request)
          setDialogOpen(false)
          setCleared(true)
        }}
      />
    </SettingsSection>
  )
}
