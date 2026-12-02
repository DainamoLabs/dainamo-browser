import { KeyRound, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { MAX_AUTH_PASSWORD_LENGTH, MAX_AUTH_USERNAME_LENGTH } from '@shared/http-auth'
import type { AuthCredentials, AuthRequest, TabId } from '@shared/ipc/contract'
import { Button } from '../../ui/components/Button'
import { cx } from '../../ui/cx'
import { useActivationDelay } from '../../ui/hooks/use-activation-delay'
import { bridge } from '../bridge'
import { selectActiveTab, useTabs } from '../state/tabs'
import { useWindowState } from '../state/window-state'
import { OriginText } from './OriginText'

const FIELD = cx(
  'h-7 w-44 min-w-0 shrink rounded-md border border-border bg-surface-2 px-2',
  'text-[13px] text-text outline-none select-text placeholder:text-text-subtle',
  'focus:border-accent/50 focus:ring-2 focus:ring-accent/15',
)

/** A key pressed in the browser UI this recently means the user is typing there. */
const TYPING_MS = 2_000

/** Whether `element` takes typed text (an input, a text area, an editable element). */
function isEditable(element: Element | null): boolean {
  if (element === null) return false
  if (element instanceof HTMLTextAreaElement) return true
  if (element instanceof HTMLInputElement) return element.type !== 'button'
  return element instanceof HTMLElement && element.isContentEditable
}

/**
 * Asks for a user name and password when a site (HTTP 401) or a proxy (407) requires them
 * (D-046). Like the other prompts it sits above the content area, never over the page, so a
 * page can neither draw nor click it. Who asks is the origin main resolved (the proxy's
 * host and port for a proxy), cut from the left when long; the realm is the server's own
 * text, shown only as a quote attributed to it. Sign in ignores activation briefly after
 * the prompt appears or the window regains focus (clickjacking, keys typed into the page).
 *
 * The prompt never takes the keyboard from the user: it focuses its user name field only
 * when main says the page had the focus, and never while the user is typing in another
 * browser UI field. Enter and Sign in work only once the user has engaged with the prompt
 * (clicked in it, moved into a field, or typed in it after the delay), so keys meant for
 * something else never send a password.
 */
export function AuthPromptBar() {
  const tab = useTabs(selectActiveTab)
  const request = tab?.authRequest ?? null
  const lastKeyAt = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    // Keys typed anywhere in the browser UI except the prompt itself.
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-testid="auth-prompt"]') != null) return
      lastKeyAt.current = performance.now()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])
  if (tab === null || request === null) return null
  // A new request starts with empty fields.
  return <AuthPrompt key={request.id} tabId={tab.id} request={request} lastKeyAt={lastKeyAt} />
}

function AuthPrompt({
  tabId,
  request,
  lastKeyAt,
}: {
  readonly tabId: TabId
  readonly request: AuthRequest
  readonly lastKeyAt: { readonly current: number }
}) {
  const windowFocused = useWindowState((state) => state.isFocused)
  const guard = useActivationDelay(request.id, windowFocused)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [engaged, setEngaged] = useState(false)
  /** A login saved for the site (D17): its user name is filled in, its password stays in main. */
  const [saved, setSaved] = useState<{ readonly id: number; readonly username: string } | null>(
    null,
  )
  const section = useRef<HTMLElement>(null)
  const usernameField = useRef<HTMLInputElement>(null)
  const focusing = useRef(false)
  const usernameId = useId()
  const passwordId = useId()

  useEffect(() => {
    if (!request.takeFocus) return
    const active = document.activeElement
    const typingElsewhere =
      document.hasFocus() &&
      isEditable(active) &&
      section.current?.contains(active) !== true &&
      performance.now() - lastKeyAt.current < TYPING_MS
    if (typingElsewhere) return
    focusing.current = true
    usernameField.current?.focus()
    focusing.current = false
  }, [request.takeFocus, lastKeyAt])

  useEffect(() => {
    if (request.kind !== 'server') return undefined
    let current = true
    bridge.passwords.authSaved(tabId, request.id).then(
      (login) => {
        if (!current || login === null) return
        setSaved(login)
        // Only into an untouched field: never over what the user typed.
        setUsername((typed) => (typed === '' ? login.username : typed))
      },
      (error: unknown) => {
        console.error('[auth] reading the saved login failed', { tabId }, error)
      },
    )
    return () => {
      current = false
    }
  }, [tabId, request.id, request.kind])
  /** Signing in with the saved login: its user name unchanged and no password typed. */
  const usesSaved = saved !== null && password === '' && username === saved.username

  /** A field got the focus: from the user (a click, Tab), unless the prompt moved it there. */
  const onFieldFocus = () => {
    if (!focusing.current) setEngaged(true)
  }
  /** Typing in a field counts once the delay has passed (earlier keys were meant elsewhere). */
  const onFieldKey = (event: KeyboardEvent) => {
    if (guard.armed && event.key !== 'Enter') setEngaged(true)
    cancelOnEscape(event)
  }

  const answer = (credentials: AuthCredentials | null) => {
    bridge.auth.resolveRequest(tabId, request.id, credentials).catch((error: unknown) => {
      // Never the credentials: only which tab failed.
      console.error('[auth] answering the sign-in prompt failed', { tabId }, error)
    })
  }
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
    event.preventDefault()
    answer(null)
  }
  const proxy = request.kind === 'proxy'

  return (
    <section
      data-testid="auth-prompt"
      data-kind={request.kind}
      data-request-id={request.id}
      ref={section}
      aria-label={proxy ? 'Proxy sign-in' : 'Sign in to site'}
      data-engaged={engaged}
      onPointerDownCapture={() => {
        setEngaged(true)
      }}
      className="flex shrink-0 flex-col gap-2 border-b border-border bg-surface-1 px-3 py-2"
    >
      <div className="flex min-w-0 items-center gap-3">
        <KeyRound
          size={16}
          strokeWidth={1.75}
          aria-hidden="true"
          className="shrink-0 text-text-muted"
        />
        <p className="flex min-w-0 flex-1 overflow-hidden text-[13px] whitespace-pre text-text-muted">
          {request.retry && (
            <span data-testid="auth-retry" className="mr-1 shrink-0 text-danger">
              {'Wrong user name or password.'}
            </span>
          )}
          <span className="shrink-0">{proxy ? 'The proxy ' : 'Sign in to '}</span>
          <OriginText origin={request.origin} testId="auth-origin" />
          {proxy && <span className="shrink-0">{' requires a user name and password'}</span>}
          {request.realm !== '' && (
            // (A flex item drops leading white space: the gap is a margin.)
            <span data-testid="auth-realm" className="ml-1 min-w-[6ch] truncate text-text-subtle">
              {`· ${proxy ? 'It' : 'The site'} says: “${request.realm}”`}
            </span>
          )}
        </p>
        {request.insecure && (
          <span
            data-testid="auth-insecure"
            className="flex shrink-0 items-center gap-1 text-[12px] text-danger"
          >
            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            Not secure: sent unencrypted
          </span>
        )}
      </div>
      <form
        className="flex min-w-0 items-center gap-2 pl-7"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          // Enter in a field counts like a keyboard click: only once the delay has passed, and
          // only once the user has engaged with the prompt.
          if (!engaged || !guard.accepts({ detail: 0 })) return
          if (usesSaved) {
            bridge.passwords.authSignIn(tabId, request.id, saved.id).catch((error: unknown) => {
              console.error('[auth] signing in with the saved login failed', { tabId }, error)
            })
          } else {
            answer({ username, password })
          }
        }}
      >
        <label htmlFor={usernameId} className="shrink-0 text-[12px] text-text-muted">
          User name
        </label>
        <input
          id={usernameId}
          type="text"
          data-testid="auth-username"
          ref={usernameField}
          value={username}
          maxLength={MAX_AUTH_USERNAME_LENGTH}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          className={FIELD}
          onChange={(event) => {
            setUsername(event.target.value)
          }}
          onFocus={onFieldFocus}
          onKeyDown={onFieldKey}
        />
        <label htmlFor={passwordId} className="ml-1 shrink-0 text-[12px] text-text-muted">
          Password
        </label>
        <input
          id={passwordId}
          type="password"
          data-testid="auth-password"
          data-saved={usesSaved}
          placeholder={usesSaved ? 'Saved password' : undefined}
          value={password}
          maxLength={MAX_AUTH_PASSWORD_LENGTH}
          autoComplete="off"
          className={FIELD}
          onChange={(event) => {
            setPassword(event.target.value)
          }}
          onFocus={onFieldFocus}
          onKeyDown={onFieldKey}
        />
        <div className="ml-auto flex shrink-0 gap-2">
          <Button
            data-testid="auth-cancel"
            onClick={() => {
              answer(null)
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            data-testid="auth-sign-in"
            data-armed={guard.armed}
            aria-disabled={!guard.armed}
            className={guard.armed ? undefined : 'opacity-60'}
            onPointerDown={guard.onPointerDown}
            onClick={(event) => {
              // Pointer clicks are checked here; Enter and keyboard clicks in onSubmit.
              if (event.detail !== 0 && !guard.accepts(event)) event.preventDefault()
            }}
          >
            Sign in
          </Button>
        </div>
      </form>
    </section>
  )
}
