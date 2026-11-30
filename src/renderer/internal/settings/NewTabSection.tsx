import { useEffect, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import type { NewTabPreferenceKey } from '@shared/ipc/contract'
import type { Settings } from '@shared/settings/schema'
import { Button } from '../../ui/components/Button'
import { ToggleRow } from '../components/ToggleRow'
import { useNewTabPreferences } from '../newtab/use-new-tab-preferences'
import { WALLPAPER_OUTCOME_MESSAGES } from '../newtab/wallpaper-messages'
import { SettingsCard, SettingsSection, StatusLine } from './SettingsControls'

interface NewTabSectionProps {
  /** The switches follow these (live through `settings:changed`, like every section). */
  readonly settings: Settings
  readonly onToggle: (key: NewTabPreferenceKey, value: boolean) => void
}

/**
 * The new-tab page's sections and wallpaper: the same settings as the page's own customize
 * panel (D-025). The switches are ordinary settings; whether an image exists, and choosing
 * or removing it, go through the new-tab wallpaper channels. The image's presence is
 * re-read when the wallpaper setting changes (choosing one anywhere turns it on) and when
 * the page becomes visible; removing it elsewhere sends no event.
 */
export function NewTabSection({ settings, onToggle }: NewTabSectionProps) {
  const { preferences, chooseWallpaper, removeWallpaper, reload } = useNewTabPreferences()
  const showWallpaper = settings['newTab.showWallpaper']
  useEffect(() => {
    reload()
  }, [showWallpaper, reload])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const choose = () => {
    setBusy(true)
    setMessage(null)
    void chooseWallpaper()
      .then((outcome) => {
        setMessage(WALLPAPER_OUTCOME_MESSAGES[outcome] ?? null)
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const remove = () => {
    setBusy(true)
    setMessage(null)
    void removeWallpaper()
      .then((removed) => {
        if (!removed) setMessage(WALLPAPER_OUTCOME_MESSAGES.failed ?? null)
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const hasWallpaper = preferences !== null && preferences.wallpaper !== null

  return (
    <SettingsSection
      id="newtab"
      title="New tab"
      description="What the New Tab page shows. The page's own Customize button changes the same settings."
    >
      <SettingsCard>
        <ToggleRow
          testId="settings-toggle-shortcuts"
          label="Shortcuts"
          description="Your sites, below the search box"
          checked={settings['newTab.showShortcuts']}
          onChange={(value) => {
            onToggle('newTab.showShortcuts', value)
          }}
        />
        <ToggleRow
          testId="settings-toggle-ai"
          label="AI elements"
          description="Ask AI mode and the feature cards"
          checked={settings['newTab.showAiElements']}
          onChange={(value) => {
            onToggle('newTab.showAiElements', value)
          }}
        />
        <ToggleRow
          testId="settings-toggle-wallpaper"
          label="Wallpaper"
          description={hasWallpaper ? 'Your image behind the page' : 'Choose an image first'}
          checked={showWallpaper}
          disabled={!hasWallpaper && !showWallpaper}
          onChange={(value) => {
            onToggle('newTab.showWallpaper', value)
          }}
        >
          <div className="mt-3 flex items-center gap-2">
            <Button data-testid="settings-wallpaper-choose" disabled={busy} onClick={choose}>
              <ImagePlus size={14} strokeWidth={1.75} aria-hidden="true" />
              {hasWallpaper ? 'Change image…' : 'Choose image…'}
            </Button>
            {hasWallpaper && (
              <Button
                variant="danger"
                data-testid="settings-wallpaper-remove"
                disabled={busy}
                onClick={remove}
              >
                <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                Remove
              </Button>
            )}
          </div>
          {message !== null && (
            <StatusLine kind="error" data-testid="settings-wallpaper-message">
              {message}
            </StatusLine>
          )}
        </ToggleRow>
      </SettingsCard>
    </SettingsSection>
  )
}
