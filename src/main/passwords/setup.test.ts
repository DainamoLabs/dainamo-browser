import { describe, expect, it } from 'vitest'
import { loginEncryptionCheckRequested } from './setup'

describe('the smoke test encryption check (D-104)', () => {
  it('needs both the switch and the environment variable', () => {
    const has = (name: string) => name === 'dainamo-check-login-encryption'
    const none = () => false
    expect(loginEncryptionCheckRequested(has, { DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK: '1' })).toBe(
      true,
    )
    expect(loginEncryptionCheckRequested(has, {})).toBe(false)
    expect(
      loginEncryptionCheckRequested(has, { DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK: 'yes' }),
    ).toBe(false)
    expect(loginEncryptionCheckRequested(none, { DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK: '1' })).toBe(
      false,
    )
  })
})
