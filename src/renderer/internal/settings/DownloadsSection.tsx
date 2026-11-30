import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { Settings } from '@shared/settings/schema'
import { Button } from '../../ui/components/Button'
import { WipBadge } from '../../ui/components/WipBadge'
import { ToggleRow } from '../components/ToggleRow'
import { bridge } from '../bridge'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

interface DownloadsSectionProps {
  readonly directory: string | null
  readonly askWhereToSave: boolean
  readonly onAskChange: (value: boolean) => Promise<void>
  readonly onResetDirectory: () => Promise<void>
  /** Main's settings after the folder dialog. */
  readonly onSettings: (settings: Settings) => void
}

/**
 * Where downloads go. The folder comes from a native dialog opened by main (the page never
 * supplies a path). Downloads themselves arrive in M8, so the section is marked WIP.
 */
export function DownloadsSection({
  directory,
  askWhereToSave,
  onAskChange,
  onResetDirectory,
  onSettings,
}: DownloadsSectionProps) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const run = (what: string, action: () => Promise<void>) => {
    setBusy(true)
    setFailed(null)
    action()
      .catch((error: unknown) => {
        console.error(`[settings] ${what} failed`, error)
        setFailed('The downloads setting could not be changed.')
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const choose = () => {
    run('choosing a downloads folder', async () => {
      if (bridge === undefined) throw new Error('settings are unavailable')
      const result = await bridge.settings.chooseDownloadDirectory()
      onSettings(result.settings)
    })
  }

  return (
    <SettingsSection
      id="downloads"
      title="Downloads"
      description={
        <>
          <WipBadge className="mr-1.5" data-testid="downloads-wip" />
          These choices are saved now and take effect when downloads arrive in a later version.
        </>
      }
    >
      <SettingsCard>
        <div className="flex items-center gap-3 py-3 first:pt-0">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[13px] text-text">Location</span>
            <span
              data-testid="downloads-location"
              title={directory ?? undefined}
              className="truncate text-[12px] text-text-subtle"
            >
              {directory ?? 'Your Downloads folder'}
            </span>
          </div>
          {directory !== null && (
            <Button
              data-testid="downloads-location-reset"
              disabled={busy}
              onClick={() => {
                run('resetting the downloads folder', onResetDirectory)
              }}
            >
              Use Downloads folder
            </Button>
          )}
          <Button data-testid="downloads-location-change" disabled={busy} onClick={choose}>
            <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
            Change…
          </Button>
        </div>
        <ToggleRow
          testId="downloads-ask"
          label="Ask where to save each file"
          description="Choose a folder for every download instead of using the location above"
          checked={askWhereToSave}
          disabled={busy}
          onChange={(value) => {
            run('saving “ask where to save”', () => onAskChange(value))
          }}
        />
      </SettingsCard>
      {failed !== null && <StatusLine kind="error">{failed}</StatusLine>}
    </SettingsSection>
  )
}
