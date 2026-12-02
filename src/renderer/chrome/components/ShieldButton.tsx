import { Shield, ShieldCheck, ShieldOff } from 'lucide-react'
import type { AdblockTabState } from '@shared/ipc/contract'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { closeShieldPanel, openShieldPanel, useShield } from '../state/shield'
import { selectActiveTab, useTabs } from '../state/tabs'

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const

/** The badge's text: the count, capped so it fits. */
export function blockedBadge(blocked: number): string {
  return blocked > 99 ? '99+' : String(blocked)
}

/** The button's accessible name and tooltip. */
export function shieldLabel(state: AdblockTabState): string {
  switch (state.status) {
    case 'on':
      return state.blocked === 1
        ? 'Ad and tracker blocking: 1 request blocked on this page'
        : `Ad and tracker blocking: ${String(state.blocked)} requests blocked on this page`
    case 'allowed':
      return 'Ad and tracker blocking: ads are allowed on this site'
    case 'off':
      return 'Ad and tracker blocking is off'
    case 'unavailable':
      return 'Ad and tracker blocking'
  }
}

/**
 * The toolbar's shield (D15): how many requests the filter lists blocked on the active tab's
 * page (reset when it navigates), and the panel with this site's switch. Shown for web pages
 * only.
 */
export function ShieldButton() {
  const tab = useTabs(selectActiveTab)
  const state = useShield((s) => (tab === null ? undefined : s.states.get(tab.id)))
  const panelOpen = useShield((s) => tab !== null && s.panelTabId === tab.id)
  if (tab === null || state === undefined || state.status === 'unavailable') return null

  const blocking = state.status === 'on'
  return (
    <IconButton
      data-testid="adblock-shield"
      data-status={state.status}
      data-blocked={state.blocked}
      label={shieldLabel(state)}
      aria-expanded={panelOpen}
      aria-controls="adblock-panel"
      className={cx(
        'relative ml-0.5',
        blocking && 'text-accent hover:text-accent',
        panelOpen && 'bg-surface-3',
      )}
      onClick={() => {
        if (panelOpen) closeShieldPanel()
        else openShieldPanel(tab.id)
      }}
    >
      {state.status === 'on' && <ShieldCheck {...ICON} />}
      {state.status === 'allowed' && <ShieldOff {...ICON} />}
      {state.status === 'off' && <Shield {...ICON} />}
      {blocking && state.blocked > 0 && (
        <span
          data-testid="adblock-count"
          aria-hidden="true"
          className="absolute -right-0.5 bottom-0 min-w-3.5 rounded-sm bg-accent px-0.5 text-center text-[9px] leading-3.5 font-semibold text-accent-contrast tabular-nums"
        >
          {blockedBadge(state.blocked)}
        </span>
      )}
    </IconButton>
  )
}
