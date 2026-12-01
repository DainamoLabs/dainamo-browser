import { useId, useState } from 'react'
import type { AppearanceTheme } from '@shared/settings/schema'
import { ToggleRow } from '../components/ToggleRow'
import { RadioRow, SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

const THEMES: readonly {
  readonly value: AppearanceTheme
  readonly label: string
  readonly description?: string
}[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  {
    value: 'system',
    label: 'Match system',
    description: 'Follows your operating system’s light or dark appearance.',
  },
]

/**
 * The theme (D-059: dark, light or the system's appearance; every window, internal page and
 * the native menus switch at once) and the bookmarks bar (D-054). Websites that support
 * a dark mode follow the theme too.
 */
export function AppearanceSection({
  theme,
  onThemeChange,
  bookmarksBar,
  onBookmarksBarChange,
}: {
  readonly theme: AppearanceTheme
  readonly onThemeChange: (theme: AppearanceTheme) => Promise<void>
  readonly bookmarksBar: boolean
  readonly onBookmarksBarChange: (value: boolean) => void
}) {
  const name = useId()
  const [failed, setFailed] = useState(false)
  // Display only: the page has no platform API, and the user agent names macOS reliably.
  const shortcut = navigator.userAgent.includes('Mac OS X') ? '⌘⇧B' : 'Ctrl+Shift+B'
  const choose = (value: AppearanceTheme) => {
    setFailed(false)
    onThemeChange(value).catch((error: unknown) => {
      console.error('[settings] saving the theme failed', error)
      setFailed(true)
    })
  }
  return (
    <SettingsSection id="appearance" title="Appearance">
      <SettingsCard title="Theme" divided={false}>
        <div role="radiogroup" aria-label="Theme" className="flex flex-col divide-y divide-border">
          {THEMES.map((option) => (
            <RadioRow
              key={option.value}
              name={name}
              value={option.value}
              data-testid={`theme-${option.value}`}
              checked={theme === option.value}
              label={option.label}
              {...(option.description !== undefined && { description: option.description })}
              onSelect={() => {
                choose(option.value)
              }}
            />
          ))}
        </div>
        {failed && <StatusLine kind="error">The theme could not be saved.</StatusLine>}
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
