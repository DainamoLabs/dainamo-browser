import { ToggleRow } from '../components/ToggleRow'
import { SettingsCard, SettingsSection } from './SettingsControls'

/** Memory use (D-066): discarding background tabs when the system runs low on memory. */
export function PerformanceSection({
  discardTabs,
  onDiscardTabsChange,
}: {
  readonly discardTabs: boolean
  readonly onDiscardTabsChange: (value: boolean) => void
}) {
  return (
    <SettingsSection id="performance" title="Performance">
      <SettingsCard title="Memory" divided={false}>
        <ToggleRow
          testId="discard-tabs"
          label="Free memory from inactive tabs"
          description="When your computer runs low on memory, tabs you have not used for a while are unloaded. They reload, with their back history, when you return to them. Pinned tabs, tabs playing sound and pages with unsaved changes are kept."
          checked={discardTabs}
          onChange={onDiscardTabsChange}
        />
      </SettingsCard>
    </SettingsSection>
  )
}
