import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { bridge } from '../bridge'
import { AdBlockingCard } from './AdBlockingCard'
import { ClearBrowsingDataDialog } from './ClearBrowsingDataDialog'
import { MutedSitesCard } from './MutedSitesCard'
import { PasswordsCard } from './PasswordsCard'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'
import { SitePermissionsCard } from './SitePermissionsCard'
import type { SettingsState } from './use-settings'

/**
 * Clearing browsing data, ad and tracker blocking (D15), passwords (D17), per-site permission decisions
 * (D-032) and muted sites (D-067).
 */
export function PrivacySection({ state }: { readonly state: SettingsState }) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [cleared, setCleared] = useState(false)

  return (
    <SettingsSection id="privacy" title="Privacy">
      <SettingsCard>
        <div className="flex items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[13px] text-text">Clear browsing data</span>
            <span className="text-[12px] text-text-subtle">
              History, AI conversations, cookies and other site data, and cached files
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
      <AdBlockingCard state={state} />
      <PasswordsCard state={state} />
      <SitePermissionsCard />
      <MutedSitesCard />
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
