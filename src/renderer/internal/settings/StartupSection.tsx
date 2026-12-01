import { useId, useState } from 'react'
import type { Settings } from '@shared/settings/schema'
import { DefaultBrowserCard } from './DefaultBrowserCard'
import { RadioRow, SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

type StartupBehavior = Settings['startup.behavior']

interface StartupSectionProps {
  readonly behavior: StartupBehavior
  readonly onChange: (behavior: StartupBehavior) => Promise<void>
}

/**
 * What a launch opens (a new tab, or the tabs that were open when the browser quit), and
 * whether links from other apps open in Dainamo.
 */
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
            label="Continue where you left off"
            description="Reopen the tabs you had open, with their back and forward history. Tabs load when you switch to them."
            onSelect={() => {
              choose('restore')
            }}
          />
        </div>
        {failed && <StatusLine kind="error">The startup setting could not be saved.</StatusLine>}
      </SettingsCard>
      <DefaultBrowserCard />
    </SettingsSection>
  )
}
