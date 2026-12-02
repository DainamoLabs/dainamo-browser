import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { LoginImportOutcome, LoginSummaryState, PasswordsStatus } from '@shared/ipc/contract'
import { MAX_LOGIN_PASSWORD_LENGTH, MAX_LOGIN_USERNAME_LENGTH } from '@shared/passwords'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { bridge } from '../bridge'
import { SearchField } from '../components/SearchField'
import { PageLayout } from '../layout/PageLayout'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import {
  EXPORT_CONFIRMATION,
  exportConfirmed,
  exportNeedsTyping,
  filterLogins,
  importSummary,
  reauthNote,
  unavailableNote,
} from './passwords-text'

type Listing =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | {
      readonly status: 'ready'
      readonly logins: readonly LoginSummaryState[]
      readonly neverSaved: readonly { origin: string; addedAt: number }[]
    }

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const

const FIELD = cx(
  'h-7 min-w-0 rounded-md border border-border bg-surface-2 px-2 text-[13px] text-text',
  'outline-none placeholder:text-text-subtle focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
)

function report(what: string) {
  return (error: unknown) => {
    // Never a user name or password: only what failed.
    console.error(`[passwords] ${what} failed`, error)
  }
}

/**
 * dainamo://passwords (D17): saved logins by site, searchable; show, copy (after
 * re-authentication where the OS offers it, D-107), edit and delete; sites never saved;
 * import and export as CSV (D-108). Passwords reach this page only when the user reveals one.
 */
export function PasswordsPage() {
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [status, setStatus] = useState<PasswordsStatus | null>(null)
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmExport, setConfirmExport] = useState(false)
  const [typedConfirmation, setTypedConfirmation] = useState('')
  const mustType = exportNeedsTyping(status?.reauth)
  const exportAllowed = !mustType || exportConfirmed(typedConfirmation)

  const reload = useCallback(() => {
    if (bridge === undefined) return
    Promise.all([bridge.passwords.list(), bridge.passwords.listNeverSaved()])
      .then(([logins, neverSaved]) => {
        setListing({ status: 'ready', logins, neverSaved })
      })
      .catch((error: unknown) => {
        report('listing')(error)
        setListing({ status: 'error' })
      })
    bridge.passwords.status().then(setStatus, report('reading the status'))
  }, [])

  useEffect(() => {
    reload()
    if (bridge === undefined) return undefined
    return bridge.passwords.onChanged(reload)
  }, [reload])
  useVisibilityRefresh(reload)

  const shown = useMemo(
    () => (listing.status === 'ready' ? filterLogins(listing.logins, query) : []),
    [listing, query],
  )

  const runImport = () => {
    setNotice(null)
    bridge?.passwords.importCsv().then((outcome: LoginImportOutcome) => {
      const text = importSummary(outcome)
      if (text !== null) setNotice(text)
    }, report('importing'))
  }
  const runExport = () => {
    if (!exportAllowed) return
    setConfirmExport(false)
    setTypedConfirmation('')
    setNotice(null)
    bridge?.passwords.exportCsv().then(({ outcome, count }) => {
      if (outcome === 'saved') {
        setNotice(`Exported ${String(count)} password${count === 1 ? '' : 's'}.`)
      } else if (outcome === 'denied') setNotice('Export cancelled: you were not verified.')
      else if (outcome === 'failed') setNotice('The passwords could not be exported.')
      else if (outcome === 'busy') setNotice('Another dialog is open in this window.')
    }, report('exporting'))
  }

  return (
    <PageLayout
      title="Passwords"
      actions={
        <>
          <SearchField
            value={query}
            onChange={setQuery}
            label="Search passwords"
            placeholder="Search sites and user names"
            data-testid="passwords-search"
          />
          <Button data-testid="passwords-import" onClick={runImport}>
            <Upload {...ICON} />
            Import
          </Button>
          <Button
            data-testid="passwords-export"
            onClick={() => {
              setTypedConfirmation('')
              setConfirmExport(true)
            }}
          >
            <Download {...ICON} />
            Export
          </Button>
        </>
      }
    >
      {status !== null && !status.available && (
        <p
          data-testid="passwords-unavailable"
          role="alert"
          className="mb-3 flex items-start gap-2 rounded-lg border border-danger/40 px-3 py-2 text-[13px] text-danger"
        >
          <ShieldAlert {...ICON} className="mt-0.5 shrink-0" />
          {unavailableNote(status.reason)}
        </p>
      )}
      {status !== null && (
        <p data-testid="passwords-reauth" className="mb-3 text-[12px] text-text-muted">
          {reauthNote(status.reauth)}
        </p>
      )}
      {confirmExport && (
        <section
          data-testid="passwords-export-warning"
          role="alertdialog"
          aria-label="Export passwords"
          className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-surface-1 px-4 py-3"
        >
          <p className="text-[13px] text-text">
            The exported file holds every saved password in plain text. Anyone who can read the file
            can use them. Keep it somewhere safe and delete it once you have imported it elsewhere.
          </p>
          <p className="text-[12px] text-text-muted">
            Open it only to import it into another password manager: a spreadsheet app may run cells
            that start with = as formulas (they are kept as they are, as Chrome does).
          </p>
          {mustType && (
            <label className="flex items-center gap-2 text-[13px] text-text">
              Type “{EXPORT_CONFIRMATION}” to confirm
              <input
                data-testid="passwords-export-typed"
                aria-label={`Type ${EXPORT_CONFIRMATION} to confirm`}
                className={cx(FIELD, 'w-32')}
                value={typedConfirmation}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setTypedConfirmation(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') runExport()
                }}
              />
            </label>
          )}
          <div className="flex gap-2">
            <Button
              variant="primary"
              data-testid="passwords-export-confirm"
              disabled={!exportAllowed}
              onClick={runExport}
            >
              Export passwords
            </Button>
            <Button
              onClick={() => {
                setConfirmExport(false)
                setTypedConfirmation('')
              }}
            >
              Cancel
            </Button>
          </div>
        </section>
      )}
      {notice !== null && (
        <p
          data-testid="passwords-notice"
          role="status"
          className="mb-3 text-[13px] text-text-muted"
        >
          {notice}
        </p>
      )}
      {listing.status === 'loading' && <p className="text-[13px] text-text-muted">Loading…</p>}
      {listing.status === 'error' && (
        <p className="text-[13px] text-danger">Saved passwords could not be read.</p>
      )}
      {listing.status === 'ready' && (
        <>
          <section aria-label="Saved passwords" className="mb-8">
            {shown.length === 0 ? (
              <p data-testid="passwords-empty" className="py-6 text-[13px] text-text-muted">
                {listing.logins.length === 0
                  ? 'No saved passwords yet. Dainamo offers to save one when you sign in to a site.'
                  : 'No saved passwords match.'}
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {shown.map((login) => (
                  <LoginRow key={login.id} login={login} onNotice={setNotice} />
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="never-saved-title">
            <h2
              id="never-saved-title"
              className="mb-2 text-[13px] font-semibold tracking-tight text-text"
            >
              Never saved
            </h2>
            {listing.neverSaved.length === 0 ? (
              <p className="text-[12px] text-text-muted">
                Sites where you chose “Never for this site” appear here.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {listing.neverSaved.map(({ origin }) => (
                  <li
                    key={origin}
                    data-testid="never-saved-row"
                    className="flex h-10 items-center gap-3 px-3"
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] text-text">{origin}</span>
                    <IconButton
                      data-testid="never-saved-remove"
                      label={`Offer to save passwords for ${origin} again`}
                      onClick={() => {
                        bridge?.passwords
                          .removeNeverSaved(origin)
                          .catch(report('removing a never-saved site'))
                      }}
                    >
                      <X {...ICON} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </PageLayout>
  )
}

function LoginRow({
  login,
  onNotice,
}: {
  readonly login: LoginSummaryState
  readonly onNotice: (text: string) => void
}) {
  const [revealed, setRevealed] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [username, setUsername] = useState(login.username)
  const [password, setPassword] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const reveal = () => {
    if (revealed !== null) {
      setRevealed(null)
      return
    }
    bridge?.passwords.reveal(login.id).then((outcome) => {
      if (outcome.outcome === 'revealed') setRevealed(outcome.password)
      else if (outcome.outcome === 'denied')
        onNotice('The password stays hidden: you were not verified.')
    }, report('revealing'))
  }
  const copy = () => {
    bridge?.passwords.copy(login.id).then(({ outcome }) => {
      if (outcome === 'copied')
        onNotice('Password copied. It is cleared from the clipboard in 30 seconds.')
      else if (outcome === 'denied') onNotice('Not copied: you were not verified.')
    }, report('copying'))
  }
  const save = () => {
    const changes = {
      ...(username !== login.username && { username }),
      ...(password !== '' && { password }),
    }
    if (changes.username === undefined && changes.password === undefined) {
      setEditing(false)
      return
    }
    bridge?.passwords.edit(login.id, changes).then(({ outcome }) => {
      if (outcome === 'conflict') {
        onNotice('Another saved login for this site has that user name.')
        return
      }
      setEditing(false)
      setPassword('')
      setRevealed(null)
    }, report('editing'))
  }

  return (
    <li
      data-testid="password-row"
      data-login-id={login.id}
      className="flex flex-col gap-2 px-3 py-2"
    >
      <div className="flex min-h-7 items-center gap-3">
        <KeyRound {...ICON} className="shrink-0 text-text-subtle" />
        <span
          data-testid="password-origin"
          title={login.origin}
          className="w-64 min-w-0 shrink-0 truncate text-[13px] text-text"
        >
          {login.origin}
        </span>
        <span
          data-testid="password-username"
          className="min-w-0 flex-1 truncate text-[13px] text-text-muted"
        >
          {login.username === '' ? '(no user name)' : login.username}
        </span>
        <span
          data-testid="password-value"
          className={cx(
            'w-40 min-w-0 shrink-0 truncate font-mono text-[12px]',
            revealed === null ? 'tracking-widest text-text-subtle' : 'text-text select-text',
          )}
        >
          {revealed ?? '••••••••'}
        </span>
        <IconButton
          data-testid="password-reveal"
          label={revealed === null ? 'Show password' : 'Hide password'}
          onClick={reveal}
        >
          {revealed === null ? <Eye {...ICON} /> : <EyeOff {...ICON} />}
        </IconButton>
        <IconButton data-testid="password-copy" label="Copy password" onClick={copy}>
          <Copy {...ICON} />
        </IconButton>
        <IconButton
          data-testid="password-edit"
          label="Edit"
          onClick={() => {
            setEditing((open) => !open)
            setUsername(login.username)
            setPassword('')
          }}
        >
          <Pencil {...ICON} />
        </IconButton>
        {confirmDelete ? (
          <Button
            data-testid="password-delete-confirm"
            onClick={() => {
              bridge?.passwords.remove(login.id).catch(report('deleting'))
            }}
          >
            Delete
          </Button>
        ) : (
          <IconButton
            data-testid="password-delete"
            label="Delete"
            onClick={() => {
              setConfirmDelete(true)
            }}
          >
            <Trash2 {...ICON} />
          </IconButton>
        )}
      </div>
      {editing && (
        <form
          className="flex items-center gap-2 pl-7"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <input
            data-testid="password-edit-username"
            aria-label="User name"
            className={cx(FIELD, 'w-56')}
            value={username}
            maxLength={MAX_LOGIN_USERNAME_LENGTH}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setUsername(event.target.value)
            }}
          />
          <input
            data-testid="password-edit-password"
            aria-label="New password"
            type="password"
            placeholder="New password (empty: keep)"
            className={cx(FIELD, 'w-56')}
            value={password}
            maxLength={MAX_LOGIN_PASSWORD_LENGTH}
            autoComplete="new-password"
            onChange={(event) => {
              setPassword(event.target.value)
            }}
          />
          <Button type="submit" variant="primary" data-testid="password-edit-save">
            Save
          </Button>
          <Button
            onClick={() => {
              setEditing(false)
            }}
          >
            Cancel
          </Button>
        </form>
      )}
    </li>
  )
}
