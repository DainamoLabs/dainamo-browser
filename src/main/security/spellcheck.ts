import type { Session } from 'electron'
import type { Platform } from '@shared/platform'

/**
 * Spell checking (D-038). macOS checks with the OS spell checker, which is local. Elsewhere
 * Chromium's spellcheck service loads Hunspell dictionaries and downloads missing ones from
 * a Google CDN, whatever a webContents' `spellcheck` preference says, so it is switched off
 * on every session there.
 */
export function spellcheckEnabled(platform: Platform | NodeJS.Platform): boolean {
  return platform === 'darwin'
}

/**
 * Where dictionaries would be downloaded from when spell checking is off: the loopback
 * discard port, so even a download that somehow starts never leaves the machine.
 */
export const NO_DICTIONARY_DOWNLOADS = 'http://127.0.0.1:9/'

export type SpellcheckSession = Pick<
  Session,
  'setSpellCheckerEnabled' | 'setSpellCheckerLanguages' | 'setSpellCheckerDictionaryDownloadURL'
>

/** Applies the platform's spell checking policy to `session`. */
export function configureSpellcheck(
  session: SpellcheckSession,
  platform: Platform | NodeJS.Platform,
): void {
  if (spellcheckEnabled(platform)) return
  session.setSpellCheckerEnabled(false)
  // No languages means no dictionaries to load or download (both no-ops on macOS).
  session.setSpellCheckerLanguages([])
  session.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_DOWNLOADS)
}
