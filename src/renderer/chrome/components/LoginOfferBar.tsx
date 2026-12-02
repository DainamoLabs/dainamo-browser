import { KeyRound, TriangleAlert } from 'lucide-react'
import type { LoginOffer, TabId } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { useActivationDelay } from '../../ui/hooks/use-activation-delay'
import { resolveLoginOffer, usePasswords } from '../state/passwords'
import { selectActiveTab, useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { OriginText } from './OriginText'

/** Why a login cannot be saved, in words. */
export function unavailableText(reason: LoginOffer['reason']): string {
  return reason === 'no-keyring'
    ? 'Passwords cannot be saved: no system keyring was found to encrypt them (install GNOME Keyring or KWallet).'
    : 'Passwords cannot be saved: the system encryption is not available.'
}

/**
 * The offer to save (or update) a login the user just signed in with (D17, D-105). Drawn by
 * the browser UI above the page like the other prompts, so a page can neither draw nor click
 * it; the site is its origin as main read it, cut from the left when long. The password never
 * reaches the browser UI: main keeps it until the answer. Save ignores activation briefly
 * after appearing (clickjacking).
 */
export function LoginOfferBar() {
  const tab = useTabs(selectActiveTab)
  const offer = usePasswords((s) => (tab === null ? null : (s.states.get(tab.id)?.offer ?? null)))
  if (tab === null || offer === null) return null
  return <Offer key={offer.id} tabId={tab.id} offer={offer} />
}

function Offer({ tabId, offer }: { readonly tabId: TabId; readonly offer: LoginOffer }) {
  const windowFocused = useWindowState((state) => state.isFocused)
  const guard = useActivationDelay(offer.id, windowFocused)
  const answer = (action: 'save' | 'never' | 'dismiss') => {
    resolveLoginOffer(tabId, offer.id, action)
  }
  const unavailable = offer.kind === 'unavailable'

  return (
    <section
      data-testid="login-offer"
      data-kind={offer.kind}
      aria-label={offer.kind === 'update' ? 'Update password' : 'Save password'}
      className="flex min-h-10 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3 py-1.5"
    >
      <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-accent" />
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="flex min-w-0 overflow-hidden text-[13px] whitespace-pre text-text">
          <span className="shrink-0">
            {offer.kind === 'update' ? 'Update the password for ' : 'Save the password for '}
          </span>
          <OriginText origin={offer.origin} testId="login-offer-origin" />
          <span className="shrink-0">?</span>
        </p>
        {unavailable ? (
          <p data-testid="login-offer-unavailable" className="text-[12px] text-danger">
            {unavailableText(offer.reason)}
          </p>
        ) : (
          <p className="flex min-w-0 gap-2 text-[12px] text-text-muted">
            <span data-testid="login-offer-username" className="min-w-0 truncate">
              {offer.username === '' ? '(no user name)' : offer.username}
            </span>
            <span aria-label="password hidden" className="shrink-0 tracking-widest">
              ••••••••
            </span>
            {offer.insecure && (
              <span
                data-testid="login-offer-insecure"
                className="flex shrink-0 items-center gap-1 text-danger"
              >
                <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" />
                Not secure: this site sent it unencrypted
              </span>
            )}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          data-testid="login-offer-never"
          onClick={() => {
            answer('never')
          }}
        >
          Never for this site
        </Button>
        <Button
          data-testid="login-offer-dismiss"
          onClick={() => {
            answer('dismiss')
          }}
        >
          {unavailable ? 'OK' : 'Not now'}
        </Button>
        {!unavailable && (
          <Button
            variant="primary"
            data-testid="login-offer-save"
            data-armed={guard.armed}
            aria-disabled={!guard.armed}
            className={guard.armed ? undefined : 'opacity-60'}
            onPointerDown={guard.onPointerDown}
            onClick={(event) => {
              if (guard.accepts(event)) answer('save')
            }}
          >
            {offer.kind === 'update' ? 'Update' : 'Save'}
          </Button>
        )}
      </div>
    </section>
  )
}
