import { useId } from 'react'
import type { Settings } from '@shared/settings/schema'
import { WipBadge } from '../../ui/components/WipBadge'
import { ToggleRow } from '../components/ToggleRow'
import { RadioRow, SettingsCard, SettingsSection } from './SettingsControls'

/**
 * The theme (only dark exists in Phase 1: Light is shown, disabled and marked WIP) and the
 * bookmarks bar (D-054).
 */
export function AppearanceSection({
  theme,
  bookmarksBar,
  onBookmarksBarChange,
}: {
  readonly theme: Settings['appearance.theme']
  readonly bookmarksBar: boolean
  readonly onBookmarksBarChange: (value: boolean) => void
}) {
  const name = useId()
  // Display only: the page has no platform API, and the user agent names macOS reliably.
  const shortcut = navigator.userAgent.includes('Mac OS X') ? '⌘⇧B' : 'Ctrl+Shift+B'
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
      <SettingsCard title="Toolbar" divided={false}>
        <ToggleRow
          testId="bookmarks-bar-visible"
          label="Show bookmarks bar"
          description={`Shows the bookmarks bar under the address bar in every window (${shortcut}).`}
          checked={bookmarksBar}
          onChange={onBookmarksBarChange}
        />
      </SettingsCard>
    </SettingsSection>
  )
}
