import { useEffect, useRef } from 'react'
import { KeyRound, Settings2, TriangleAlert, UserRound, X } from 'lucide-react'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { closeLoginChooser, fillLogin, openLoginChooser, usePasswords } from '../state/passwords'
import { selectActiveTab, useTabs } from '../state/tabs'
import { OriginText } from './OriginText'

/**
 * The address bar's key (D17): shown when logins are saved for exactly the origin of the
 * active tab's page. Clicking it opens the chooser; nothing is ever filled without it
 * (D-106).
 */
export function LoginKeyButton() {
  const tab = useTabs(selectActiveTab)
  const hasLogins = usePasswords((s) => tab !== null && s.states.get(tab.id)?.hasLogins === true)
  const open = usePasswords((s) => tab !== null && s.chooser?.tabId === tab.id)
  if (tab === null || !hasLogins) return null
  return (
    <button
      type="button"
      data-testid="login-key"
      aria-label="Fill a saved password"
      aria-expanded={open}
      aria-controls="login-chooser"
      title="Fill a saved password"
      className={cx(
        'flex size-6 shrink-0 items-center justify-center rounded-md',
        'transition-colors duration-100 hover:bg-surface-3',
        open ? 'bg-surface-3 text-accent' : 'text-text-subtle hover:text-text',
      )}
      onClick={() => {
        if (open) closeLoginChooser()
        else openLoginChooser(tab.id)
      }}
    >
      <KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>
  )
}

/**
 * The key's chooser: the user names saved for the page's origin; picking one fills it into
 * the page (main fills it, the password never reaches the browser UI). Drawn as a bar above
 * the page, like the shield's panel, because the page's view paints over any popover. Closes
 * on Escape, its close button, a fill, or when the tab or its page changes.
 */
export function LoginChooserPanel() {
  const tab = useTabs(selectActiveTab)
  const chooser = usePasswords((s) => s.chooser)
  const fillOutcome = usePasswords((s) => s.fillOutcome)
  const openedOn = useRef<string | null>(null)

  useEffect(() => {
    if (chooser === null) {
      openedOn.current = null
      return
    }
    if (tab?.id !== chooser.tabId) {
      closeLoginChooser()
      return
    }
    openedOn.current ??= tab.url
    if (openedOn.current !== tab.url) closeLoginChooser()
  }, [chooser, tab])

  useEffect(() => {
    if (chooser === null) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeLoginChooser()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [chooser])

  if (chooser === null || tab?.id !== chooser.tabId) return null
  const accounts = chooser.accounts
  const origin = accounts?.origin ?? null
  return (
    <section
      id="login-chooser"
      data-testid="login-chooser"
      aria-label="Saved passwords for this site"
      className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface-1 px-3 py-1.5"
    >
      <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-accent" />
      {origin !== null && (
        <p className="flex min-w-0 shrink overflow-hidden text-[13px] whitespace-pre text-text-muted">
          <span className="shrink-0">{'Fill for '}</span>
          <OriginText origin={origin} testId="login-chooser-origin" />
        </p>
      )}
      {accounts?.insecure === true && (
        <span className="flex shrink-0 items-center gap-1 text-[12px] text-danger">
          <TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" />
          Not secure
        </span>
      )}
      <ul className="flex min-w-0 flex-1 flex-wrap gap-1.5" aria-label="Accounts">
        {accounts?.accounts.map((account) => (
          <li key={account.id}>
            <Button
              data-testid="login-chooser-account"
              data-login-id={account.id}
              onClick={() => {
                fillLogin(chooser.tabId, account.id)
              }}
            >
              <UserRound size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="max-w-56 truncate">
                {account.username === '' ? '(no user name)' : account.username}
              </span>
            </Button>
          </li>
        ))}
        {accounts !== null && accounts.accounts.length === 0 && (
          <li className="text-[12px] text-text-muted">No saved passwords for this site.</li>
        )}
      </ul>
      {fillOutcome !== null && (
        <p data-testid="login-chooser-outcome" role="status" className="text-[12px] text-danger">
          {fillOutcome === 'no-field'
            ? 'No password field found on this page.'
            : 'This login cannot be filled here.'}
        </p>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          data-testid="login-chooser-manage"
          onClick={() => {
            closeLoginChooser()
            bridge.tabs.create({ url: 'dainamo://passwords/' }).catch((error: unknown) => {
              console.error('[passwords] opening the password manager failed', error)
            })
          }}
        >
          <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
          Manage passwords
        </Button>
        <IconButton data-testid="login-chooser-close" label="Close" onClick={closeLoginChooser}>
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </section>
  )
}
