import { KeyRound } from 'lucide-react'
import { ToggleRow } from '../components/ToggleRow'
import { SettingsCard } from './SettingsControls'
import type { SettingsState } from './use-settings'

/**
 * Settings → Privacy → Passwords (D17): whether Dainamo offers to save passwords, and the
 * way to the password manager (its own page, dainamo://passwords, which alone can read
 * saved logins).
 */
export function PasswordsCard({ state }: { readonly state: SettingsState }) {
  const { settings, set } = state
  const offer = settings?.['passwords.offerToSave'] ?? true
  return (
    <SettingsCard title="Passwords" data-testid="passwords-settings">
      <ToggleRow
        testId="passwords-offer-to-save"
        label="Offer to save passwords"
        description="After you sign in to a site, Dainamo asks whether to save the password, encrypted with your system keychain. Never in private windows."
        checked={offer}
        disabled={settings === null}
        onChange={(value) => {
          set('passwords.offerToSave', value).catch((reason: unknown) => {
            console.error('[settings] saving the password setting failed', reason)
          })
        }}
      />
      <a
        href="dainamo://passwords/"
        data-testid="passwords-manage-link"
        className="mt-3 inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline"
      >
        <KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />
        Manage saved passwords
      </a>
    </SettingsCard>
  )
}
