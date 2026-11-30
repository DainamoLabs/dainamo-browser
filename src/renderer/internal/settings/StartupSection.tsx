import { useId, useState } from 'react'
import type { Settings } from '@shared/settings/schema'
import { WipBadge } from '../../ui/components/WipBadge'
import { RadioRow, SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

type StartupBehavior = Settings['startup.behavior']

interface StartupSectionProps {
  readonly behavior: StartupBehavior
  readonly onChange: (behavior: StartupBehavior) => Promise<void>
}

/** What a launch opens. Session restore arrives in M8, so that option is marked WIP. */
export function StartupSection({ behavior, onChange }: StartupSectionProps) {
  const name = useId()
  const [failed, setFailed] = useState(false)
  const choose = (value: StartupBehavior) => {
    setFailed(false)
    onChange(value).catch((error: unknown) => {
      console.error('[settings] saving the startup behavior failed', error)
      setFailed(true)
    })
  }
  return (
    <SettingsSection id="startup" title="On startup">
      <SettingsCard divided={false}>
        <div
          role="radiogroup"
          aria-label="On startup"
          className="flex flex-col divide-y divide-border"
        >
          <RadioRow
            name={name}
            value="new-tab"
            data-testid="startup-new-tab"
            checked={behavior === 'new-tab'}
            label="Open the New Tab page"
            onSelect={() => {
              choose('new-tab')
            }}
          />
          <RadioRow
            name={name}
            value="restore"
            data-testid="startup-restore"
            checked={behavior === 'restore'}
            label={
              <>
                Continue where you left off{' '}
                <WipBadge className="ml-1.5" data-testid="startup-restore-wip" />
              </>
            }
            description="Your choice is saved, but restoring tabs arrives in a later version: for now every launch opens a new tab."
            onSelect={() => {
              choose('restore')
            }}
          />
        </div>
        {failed && <StatusLine kind="error">The startup setting could not be saved.</StatusLine>}
      </SettingsCard>
    </SettingsSection>
  )
}
