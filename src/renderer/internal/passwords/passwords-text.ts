import type { LoginImportOutcome, LoginSummaryState, PasswordsStatus } from '@shared/ipc/contract'

/** Logins whose origin or user name contains `query` (case-insensitive), by site. */
export function filterLogins(
  logins: readonly LoginSummaryState[],
  query: string,
): LoginSummaryState[] {
  const needle = query.trim().toLowerCase()
  const matching =
    needle === ''
      ? [...logins]
      : logins.filter(
          (login) =>
            login.origin.toLowerCase().includes(needle) ||
            login.username.toLowerCase().includes(needle),
        )
  return matching.sort(
    (a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username),
  )
}

/** What the page says about re-authentication (D-107): honest about what the OS offers. */
export function reauthNote(reauth: PasswordsStatus['reauth']): string {
  switch (reauth) {
    case 'touch-id':
      return 'Showing, copying or exporting a password asks for Touch ID. While Touch ID is unavailable (for example with the lid closed), these are refused.'
    case 'test':
      return 'Re-authentication is simulated (test build).'
    case 'none':
      return 'This system offers Dainamo no way to ask for your password again: anyone using your account can show these passwords. Exporting asks you to type "export".'
  }
}

/** The word typed to confirm an export where nothing else verifies the user (D-107). */
export const EXPORT_CONFIRMATION = 'export'

/** Whether an export must be confirmed by typing EXPORT_CONFIRMATION: no OS re-authentication. */
export function exportNeedsTyping(reauth: PasswordsStatus['reauth'] | undefined): boolean {
  // Before the status is known, assume the stricter case.
  return reauth === undefined || reauth === 'none'
}

/** Whether `typed` confirms an export (case and surrounding spaces ignored). */
export function exportConfirmed(typed: string): boolean {
  return typed.trim().toLowerCase() === EXPORT_CONFIRMATION
}

export function unavailableNote(reason: PasswordsStatus['reason']): string {
  return reason === 'no-keyring'
    ? 'Passwords cannot be saved: no system keyring (GNOME Keyring or KWallet) was found to encrypt them, and Dainamo will not store them unprotected.'
    : 'Passwords cannot be saved: the system encryption is not available.'
}

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? '' : 's'}`

/** The notice after an import; null when nothing happened (cancelled). */
export function importSummary(outcome: LoginImportOutcome): string | null {
  switch (outcome.outcome) {
    case 'cancelled':
      return null
    case 'busy':
      return 'Another dialog is open in this window.'
    case 'unavailable':
      return 'Passwords cannot be saved on this system, so none were imported.'
    case 'failed':
      switch (outcome.reason) {
        case 'too-large':
          return 'That file is too large to import (4 MB at most).'
        case 'not-csv':
          return 'That file is not a valid CSV file.'
        case 'no-columns':
          return 'That file has no url and password columns.'
        case 'too-many-rows':
          return 'That file has too many passwords (10,000 at most).'
        default:
          return 'The file could not be imported.'
      }
    case 'imported': {
      const parts = [`Imported ${plural(outcome.imported, 'password')}.`]
      if (outcome.duplicates > 0) parts.push(`${String(outcome.duplicates)} already saved.`)
      if (outcome.conflicts > 0) {
        parts.push(
          `${plural(outcome.conflicts, 'login')} saved with a different password kept unchanged.`,
        )
      }
      if (outcome.invalid > 0) parts.push(`${plural(outcome.invalid, 'row')} skipped as invalid.`)
      if (outcome.skipped > 0)
        parts.push(`${plural(outcome.skipped, 'login')} over the limit skipped.`)
      return parts.join(' ')
    }
  }
}
