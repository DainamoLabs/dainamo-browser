/**
 * Re-authentication before a saved password is shown, copied or exported (D-107).
 *
 * - macOS with Touch ID: `systemPreferences.promptTouchID`. Electron offers no prompt for the
 *   login password, so a Mac without Touch ID gets none. Once Touch ID was offered (a page
 *   was told `touch-id`), its becoming unavailable (a closed lid, a keyboard unplugged)
 *   refuses instead of letting the request through, until the app restarts.
 * - Windows and Linux: Electron has no API for Windows Hello or a desktop password prompt,
 *   so there is no OS re-authentication there (documented, not faked). Without one, the
 *   passwords page asks the user to type "export" before an export.
 * - e2e (unpackaged builds only): `DAINAMO_E2E_REAUTH=allow|deny` answers instead, and
 *   `none` stands for a machine without re-authentication.
 *
 * One success counts for REAUTH_VALID_MS for the page that asked.
 */

export type ReauthKind = 'touch-id' | 'none' | 'test'

export interface Reauthenticator {
  readonly kind: ReauthKind
  /** Whether the user proved who they are (true for `none`, which has nothing to ask). */
  authenticate(reason: string): Promise<boolean>
}

/** How long one re-authentication lets a page reveal, copy or export. */
export const REAUTH_VALID_MS = 60_000

export interface TouchIdLike {
  canPromptTouchID(): boolean
  promptTouchID(reason: string): Promise<void>
}

/** No OS re-authentication to ask for (the page asks for a typed "export" instead). */
const NONE: Reauthenticator = { kind: 'none', authenticate: () => Promise.resolve(true) }

export function reauthenticatorFor(options: {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  readonly systemPreferences: Partial<TouchIdLike>
}): Reauthenticator {
  const test = options.isPackaged ? undefined : options.env.DAINAMO_E2E_REAUTH
  if (test === 'allow' || test === 'deny') {
    return { kind: 'test', authenticate: () => Promise.resolve(test === 'allow') }
  }
  if (test === 'none') return NONE
  const prefs = options.systemPreferences
  if (
    options.platform === 'darwin' &&
    typeof prefs.canPromptTouchID === 'function' &&
    typeof prefs.promptTouchID === 'function'
  ) {
    const touchId = prefs as TouchIdLike
    /** Whether anyone was told Touch ID is asked: then it never silently stops being asked. */
    let offered = false
    return {
      // Whether Touch ID can prompt can change (a closed lid, a keyboard unplugged). Once
      // offered, pages keep being told Touch ID, and a request it cannot answer is refused.
      get kind(): ReauthKind {
        if (touchId.canPromptTouchID()) offered = true
        return offered ? 'touch-id' : 'none'
      },
      async authenticate(reason) {
        if (!touchId.canPromptTouchID()) return !offered
        offered = true
        try {
          await touchId.promptTouchID(reason)
          return true
        } catch {
          // Cancelled or failed: the answer is "no" (nothing to log about the user).
          return false
        }
      },
    }
  }
  return NONE
}

/** Successful re-authentications by page (webContents id), each valid REAUTH_VALID_MS. */
export function createReauthWindow(now: () => number = Date.now) {
  const until = new Map<number, number>()
  return {
    isValid(pageId: number): boolean {
      const expires = until.get(pageId)
      if (expires === undefined) return false
      if (expires > now()) return true
      until.delete(pageId)
      return false
    },
    grant(pageId: number): void {
      until.set(pageId, now() + REAUTH_VALID_MS)
    },
    forget(pageId: number): void {
      until.delete(pageId)
    },
  }
}
