import { describe, expect, it, vi } from 'vitest'
import { configureSpellcheck, NO_DICTIONARY_DOWNLOADS, spellcheckEnabled } from './spellcheck'

const fakeSession = () => ({
  setSpellCheckerEnabled: vi.fn<(enable: boolean) => void>(),
  setSpellCheckerLanguages: vi.fn<(languages: string[]) => void>(),
  setSpellCheckerDictionaryDownloadURL: vi.fn<(url: string) => void>(),
})

describe('configureSpellcheck (D-038)', () => {
  it('leaves the macOS checker on', () => {
    const session = fakeSession()
    configureSpellcheck(session, 'darwin')
    expect(spellcheckEnabled('darwin')).toBe(true)
    expect(session.setSpellCheckerEnabled).not.toHaveBeenCalled()
    expect(session.setSpellCheckerLanguages).not.toHaveBeenCalled()
    expect(session.setSpellCheckerDictionaryDownloadURL).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux'] as const)(
    'switches spell checking and dictionary downloads off on %s',
    (platform) => {
      const session = fakeSession()
      configureSpellcheck(session, platform)
      expect(spellcheckEnabled(platform)).toBe(false)
      expect(session.setSpellCheckerEnabled).toHaveBeenCalledWith(false)
      expect(session.setSpellCheckerLanguages).toHaveBeenCalledWith([])
      expect(session.setSpellCheckerDictionaryDownloadURL).toHaveBeenCalledWith(
        NO_DICTIONARY_DOWNLOADS,
      )
      expect(new URL(NO_DICTIONARY_DOWNLOADS).hostname).toBe('127.0.0.1')
    },
  )
})
