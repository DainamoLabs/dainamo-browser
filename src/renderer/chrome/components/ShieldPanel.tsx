import { useEffect, useId, useRef } from 'react'
import { Settings2, ShieldCheck, ShieldOff, X } from 'lucide-react'
import type { AdblockTabState } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Switch } from '../../ui/components/Switch'
import { bridge } from '../bridge'
import { closeShieldPanel, setSiteAllowed, useShield } from '../state/shield'
import { selectActiveTab, useTabs } from '../state/tabs'

/** The panel's summary line. */
export function shieldSummary(state: AdblockTabState): string {
  switch (state.status) {
    case 'on':
      return state.blocked === 0
        ? 'Nothing blocked on this page yet.'
        : state.blocked === 1
          ? '1 ad or tracker request blocked on this page.'
          : `${String(state.blocked)} ad and tracker requests blocked on this page.`
    case 'allowed':
      return 'Ads and trackers are allowed on this site.'
    case 'off':
      return 'Ad and tracker blocking is turned off in Settings.'
    case 'unavailable':
      return 'Nothing is blocked on this page.'
  }
}

/**
 * The shield's panel (D15): the page's blocked count and "Block ads and trackers" for its
 * site, with a link to Settings. Drawn as a bar between the toolbar and the page, because the
 * page's native view paints over any DOM popover (D-020). It closes on Escape, with its close
 * button, and when the tab is switched or leaves the page.
 */
export function ShieldPanel() {
  const tab = useTabs(selectActiveTab)
  const panelTabId = useShield((s) => s.panelTabId)
  const state = useShield((s) => (panelTabId === null ? undefined : s.states.get(panelTabId)))
  const openedOn = useRef<string | null>(null)
  const switchId = useId()

  useEffect(() => {
    if (panelTabId === null) {
      openedOn.current = null
      return
    }
    if (tab?.id !== panelTabId) {
      closeShieldPanel()
      return
    }
    openedOn.current ??= tab.url
    if (openedOn.current !== tab.url) closeShieldPanel()
  }, [panelTabId, tab])

  useEffect(() => {
    if (panelTabId === null) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeShieldPanel()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [panelTabId])

  if (panelTabId === null || state === undefined || state.status === 'unavailable') return null
  const site = state.site ?? ''
  const blocking = state.status === 'on'

  return (
    <section
      id="adblock-panel"
      data-testid="adblock-panel"
      aria-label="Ad and tracker blocking"
      className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      {blocking ? (
        <ShieldCheck
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="shrink-0 text-accent"
        />
      ) : (
        <ShieldOff
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="shrink-0 text-text-muted"
        />
      )}
      <p data-testid="adblock-summary" className="min-w-0 shrink truncate text-[13px] text-text">
        {shieldSummary(state)}
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <label htmlFor={switchId} className="max-w-64 truncate text-[12px] text-text-muted">
          Block on <span className="text-text">{site}</span>
        </label>
        <Switch
          id={switchId}
          data-testid="adblock-site-switch"
          checked={state.status !== 'allowed'}
          disabled={state.status === 'off'}
          onChange={(block) => {
            setSiteAllowed(state.tabId, !block)
          }}
        />
        <Button
          data-testid="adblock-settings"
          className="ml-2"
          onClick={() => {
            closeShieldPanel()
            bridge.tabs.create({ url: 'dainamo://settings/privacy' }).catch((error: unknown) => {
              console.error('[adblock] opening Settings failed', error)
            })
          }}
        >
          <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
          Settings
        </Button>
        <IconButton data-testid="adblock-panel-close" label="Close" onClick={closeShieldPanel}>
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </section>
  )
}
