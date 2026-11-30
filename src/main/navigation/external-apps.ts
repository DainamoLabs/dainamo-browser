import { app, shell } from 'electron'
import { isExternalSchemeUrl } from '@shared/security/navigation-policy'
import type { ExternalApps } from '../tabs/tab'

/**
 * The only path from a tab to `shell.openExternal`. Callers obtain user consent first
 * (the external-request prompt, or the user typing the URL); this re-checks the scheme
 * allowlist so no other scheme (file:, smb:, custom app links) can ever reach the OS.
 */
export const externalApps: ExternalApps = {
  appNameFor(url) {
    try {
      const name = app.getApplicationNameForProtocol(url)
      return name === '' ? null : name.replace(/\.app$/i, '')
    } catch {
      // Not every platform can name the handler; the prompt then names the scheme.
      return null
    }
  },
  async open(url) {
    if (!isExternalSchemeUrl(url)) throw new Error('scheme is not allowlisted for external apps')
    await shell.openExternal(url, { activate: true })
  },
}
