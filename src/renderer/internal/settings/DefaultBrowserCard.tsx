import { useCallback, useEffect, useState } from 'react'
import { CircleCheck } from 'lucide-react'
import type { DefaultBrowserStatus } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { SettingsCard, StatusLine } from './SettingsControls'

type CardState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly status: DefaultBrowserStatus }

/**
 * Whether links clicked in other apps open in Dainamo, and a button to make it so (D-052).
 * Development runs never register: the button is disabled and says why. The OS may ask the
 * user to confirm, so the status is read again when the page becomes visible.
 */
export function DefaultBrowserCard() {
  const [state, setState] = useState<CardState>({ kind: 'loading' })
  const [failed, setFailed] = useState(false)
  const [asked, setAsked] = useState(false)

  const refresh = useCallback(() => {
    if (bridge === undefined) return
    bridge.settings
      .getDefaultBrowser()
      .then((status) => {
        setState({ kind: 'ready', status })
      })
      .catch((error: unknown) => {
        console.error('[settings] default-browser status unavailable', error)
        setState({ kind: 'error' })
      })
  }, [])
  useEffect(refresh, [refresh])
  useVisibilityRefresh(refresh)

  const makeDefault = () => {
    if (bridge === undefined) return
    setFailed(false)
    bridge.settings
      .makeDefaultBrowser()
      .then((status) => {
        setAsked(true)
        setState({ kind: 'ready', status })
      })
      .catch((error: unknown) => {
        console.error('[settings] could not register as the default browser', error)
        setFailed(true)
      })
  }

  const status = state.kind === 'ready' ? state.status : null
  return (
    <SettingsCard title="Default browser" divided={false} data-testid="default-browser-card">
      <div className="flex items-center justify-between gap-4">
        <p data-testid="default-browser-status" className="text-[13px] text-text-muted">
          {status === null ? (
            state.kind === 'error' ? (
              'Whether Dainamo is your default browser could not be checked.'
            ) : (
              'Checking…'
            )
          ) : status.isDefault === null ? (
            'Windows sets the default browser in its Settings, under Default apps.'
          ) : status.isDefault ? (
            <span className="inline-flex items-center gap-1.5 text-text">
              <CircleCheck size={14} strokeWidth={1.75} aria-hidden="true" />
              Dainamo is your default browser.
            </span>
          ) : (
            'Links you open in other apps go to another browser.'
          )}
        </p>
        {status?.isDefault !== true && (
          <Button
            data-testid="default-browser-make"
            variant="primary"
            disabled={status?.canSetDefault !== true}
            onClick={makeDefault}
          >
            {status?.action === 'system-settings' ? 'Open Windows Settings' : 'Make default'}
          </Button>
        )}
      </div>
      {status !== null && !status.canSetDefault && (
        <StatusLine kind="info" data-testid="default-browser-dev">
          Not available in development runs: registering would send links from other apps to this
          development copy of Electron.
        </StatusLine>
      )}
      {asked && status?.action === 'system-settings' && (
        <StatusLine kind="info">
          In Default apps, choose Dainamo Browser as your web browser.
        </StatusLine>
      )}
      {asked && status?.isDefault === false && (
        <StatusLine kind="info">
          Your system may ask you to confirm. You can also choose the default browser in your system
          settings.
        </StatusLine>
      )}
      {failed && (
        <StatusLine kind="error">Dainamo could not be made the default browser.</StatusLine>
      )}
    </SettingsCard>
  )
}
