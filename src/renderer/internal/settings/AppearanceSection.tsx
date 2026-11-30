import { useId } from 'react'
import type { Settings } from '@shared/settings/schema'
import { WipBadge } from '../../ui/components/WipBadge'
import { RadioRow, SettingsCard, SettingsSection } from './SettingsControls'

/** The theme. Only dark exists in Phase 1: Light is shown, disabled and marked WIP. */
export function AppearanceSection({ theme }: { readonly theme: Settings['appearance.theme'] }) {
  const name = useId()
  return (
    <SettingsSection id="appearance" title="Appearance">
      <SettingsCard title="Theme" divided={false}>
        <div role="radiogroup" aria-label="Theme" className="flex flex-col divide-y divide-border">
          <RadioRow
            name={name}
            value="dark"
            data-testid="theme-dark"
            checked={theme === 'dark'}
            label="Dark"
            onSelect={() => undefined}
          />
          <RadioRow
            name={name}
            value="light"
            data-testid="theme-light"
            checked={theme === 'light'}
            disabled
            label={
              <>
                Light <WipBadge className="ml-1.5" data-testid="theme-light-wip" />
              </>
            }
            description="Coming in a later version."
            onSelect={() => undefined}
          />
        </div>
      </SettingsCard>
    </SettingsSection>
  )
}
