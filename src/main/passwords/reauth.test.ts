import { describe, expect, it, vi } from 'vitest'
import { createReauthWindow, REAUTH_VALID_MS, reauthenticatorFor } from './reauth'

const touchId = (canPrompt: boolean, outcome: 'ok' | 'cancel' = 'ok') => ({
  canPromptTouchID: vi.fn(() => canPrompt),
  promptTouchID: vi.fn(() =>
    outcome === 'ok' ? Promise.resolve() : Promise.reject(new Error('cancelled')),
  ),
})

describe('re-authentication (D-107)', () => {
  it('asks for Touch ID on macOS, and a cancel is a no', async () => {
    const prefs = touchId(true)
    const reauth = reauthenticatorFor({
      env: {},
      isPackaged: true,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    expect(reauth.kind).toBe('touch-id')
    await expect(reauth.authenticate('show a saved password')).resolves.toBe(true)
    expect(prefs.promptTouchID).toHaveBeenCalledWith('show a saved password')

    const cancelled = reauthenticatorFor({
      env: {},
      isPackaged: true,
      platform: 'darwin',
      systemPreferences: touchId(true, 'cancel'),
    })
    await expect(cancelled.authenticate('x')).resolves.toBe(false)
  })

  it('has nothing to ask on a Mac without Touch ID, Windows or Linux (documented)', async () => {
    const noTouch = touchId(false)
    expect(
      reauthenticatorFor({
        env: {},
        isPackaged: true,
        platform: 'darwin',
        systemPreferences: noTouch,
      }).kind,
    ).toBe('none')
    for (const platform of ['win32', 'linux'] as const) {
      const reauth = reauthenticatorFor({
        env: {},
        isPackaged: true,
        platform,
        systemPreferences: touchId(true),
      })
      expect(reauth.kind).toBe('none')
      await expect(reauth.authenticate('x')).resolves.toBe(true)
    }
  })

  it('refuses once Touch ID was offered and can no longer prompt (a closed lid)', async () => {
    const prefs = touchId(true)
    const reauth = reauthenticatorFor({
      env: {},
      isPackaged: true,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    // A page was told Touch ID.
    expect(reauth.kind).toBe('touch-id')
    prefs.canPromptTouchID.mockReturnValue(false)
    await expect(reauth.authenticate('export your saved passwords')).resolves.toBe(false)
    expect(prefs.promptTouchID).not.toHaveBeenCalled()
    // Pages keep being told Touch ID, so the refusal matches what they show.
    expect(reauth.kind).toBe('touch-id')
    // It prompts again once it can.
    prefs.canPromptTouchID.mockReturnValue(true)
    await expect(reauth.authenticate('x')).resolves.toBe(true)
  })

  it('refuses after one Touch ID prompt even if no page asked for the kind first', async () => {
    const prefs = touchId(true)
    const reauth = reauthenticatorFor({
      env: {},
      isPackaged: true,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    await expect(reauth.authenticate('x')).resolves.toBe(true)
    prefs.canPromptTouchID.mockReturnValue(false)
    await expect(reauth.authenticate('x')).resolves.toBe(false)
  })

  it('takes the e2e answer only in unpackaged builds', async () => {
    const prefs = touchId(true)
    const deny = reauthenticatorFor({
      env: { DAINAMO_E2E_REAUTH: 'deny' },
      isPackaged: false,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    expect(deny.kind).toBe('test')
    await expect(deny.authenticate('x')).resolves.toBe(false)
    const packaged = reauthenticatorFor({
      env: { DAINAMO_E2E_REAUTH: 'allow' },
      isPackaged: true,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    expect(packaged.kind).toBe('touch-id')
    // `none` stands for a machine without re-authentication, also only when unpackaged.
    const none = reauthenticatorFor({
      env: { DAINAMO_E2E_REAUTH: 'none' },
      isPackaged: false,
      platform: 'darwin',
      systemPreferences: prefs,
    })
    expect(none.kind).toBe('none')
    expect(
      reauthenticatorFor({
        env: { DAINAMO_E2E_REAUTH: 'none' },
        isPackaged: true,
        platform: 'darwin',
        systemPreferences: prefs,
      }).kind,
    ).toBe('touch-id')
  })

  it('lets one success count for a minute, per page', () => {
    let clock = 1_000
    const window = createReauthWindow(() => clock)
    expect(window.isValid(1)).toBe(false)
    window.grant(1)
    expect(window.isValid(1)).toBe(true)
    expect(window.isValid(2)).toBe(false)
    clock += REAUTH_VALID_MS
    expect(window.isValid(1)).toBe(false)
    window.grant(1)
    window.forget(1)
    expect(window.isValid(1)).toBe(false)
  })
})
