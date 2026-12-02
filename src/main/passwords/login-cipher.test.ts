import { describe, expect, it, vi } from 'vitest'
import {
  CipherUnavailableError,
  createOsCipher,
  createTestCipher,
  isProtectedLinuxBackend,
  loginCipherFor,
  type SafeStorageLike,
} from './login-cipher'

/**
 * A fake safeStorage: "encrypts" by reversing and tagging, so plain text never appears. `tag`
 * stands for the key Chromium's encryptor chose (`v11`: a Linux keyring; `v10`: on Linux, the
 * fixed fallback key).
 */
function fakeSafeStorage(backend = 'gnome_libsecret', available = true, tag = 'v11') {
  const head = `${tag}enc:`
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(() => Promise.resolve(available)),
    encryptStringAsync: vi.fn((text: string) =>
      Promise.resolve(Buffer.concat([Buffer.from(head), Buffer.from(text, 'utf8').reverse()])),
    ),
    decryptStringAsync: vi.fn((buffer: Buffer) => {
      if (buffer.subarray(0, head.length).toString('utf8') !== head) {
        return Promise.reject(new Error('bad data'))
      }
      return Promise.resolve({
        result: Buffer.from(buffer.subarray(head.length)).reverse().toString('utf8'),
        shouldReEncrypt: false,
      })
    }),
    getSelectedStorageBackend: vi.fn(() => backend),
  } satisfies SafeStorageLike
  return storage
}

describe('the OS cipher (D-104)', () => {
  it('encrypts with safeStorage and decrypts back', async () => {
    const storage = fakeSafeStorage()
    const cipher = createOsCipher(storage, 'darwin')
    const encrypted = await cipher.encrypt('hunter2 ✓')
    expect(Buffer.from(encrypted).toString('utf8')).not.toContain('hunter2')
    await expect(cipher.decrypt(encrypted)).resolves.toBe('hunter2 ✓')
    // macOS and Windows never ask for a Linux backend.
    expect(storage.getSelectedStorageBackend).not.toHaveBeenCalled()
  })

  it.each(['basic_text', 'unknown', 'something-new'])(
    'refuses to encrypt on Linux with the %s backend (a public key)',
    async (backend) => {
      const storage = fakeSafeStorage(backend)
      const cipher = createOsCipher(storage, 'linux')
      await expect(cipher.availability()).resolves.toEqual({
        available: false,
        reason: 'no-keyring',
        backend,
        encryptionTag: 'v11',
      })
      await expect(cipher.encrypt('secret')).rejects.toBeInstanceOf(CipherUnavailableError)
      // Only the probe was encrypted.
      expect(storage.encryptStringAsync).toHaveBeenCalledTimes(1)
      expect(storage.encryptStringAsync).not.toHaveBeenCalledWith('secret')
    },
  )

  it.each(['v10', 'v1', 'xyz'])(
    'refuses to encrypt on Linux when the encryptor tags data %s (no keyring key), whatever the backend says',
    async (tag) => {
      const storage = fakeSafeStorage('gnome_libsecret', true, tag)
      const cipher = createOsCipher(storage, 'linux')
      await expect(cipher.availability()).resolves.toEqual({
        available: false,
        reason: 'no-keyring',
        backend: 'gnome_libsecret',
        encryptionTag: tag === 'v10' ? 'v10' : 'other',
      })
      await expect(cipher.encrypt('secret')).rejects.toBeInstanceOf(CipherUnavailableError)
      expect(storage.encryptStringAsync).not.toHaveBeenCalledWith('secret')
    },
  )

  it('reads the backend and the tag only after the encryptor is set up', async () => {
    const order: string[] = []
    const storage = fakeSafeStorage()
    storage.isAsyncEncryptionAvailable.mockImplementation(() => {
      order.push('setup')
      return Promise.resolve(true)
    })
    storage.getSelectedStorageBackend.mockImplementation(() => {
      order.push('backend')
      return 'gnome_libsecret'
    })
    await createOsCipher(storage, 'linux').availability()
    expect(order).toEqual(['setup', 'backend'])
    expect(storage.encryptStringAsync.mock.invocationCallOrder[0]).toBeGreaterThan(
      storage.isAsyncEncryptionAvailable.mock.invocationCallOrder[0] ?? Infinity,
    )
  })

  it.each([
    ['gnome_libsecret', 'v11'],
    ['kwallet', 'v11'],
    ['kwallet5', 'v11'],
    ['kwallet6', 'v11'],
    ['gnome_libsecret', 'v12'],
  ])('encrypts on Linux with %s and a %s key', async (backend, tag) => {
    expect(isProtectedLinuxBackend(backend)).toBe(true)
    const storage = fakeSafeStorage(backend, true, tag)
    const cipher = createOsCipher(storage, 'linux')
    await expect(cipher.availability()).resolves.toEqual({
      available: true,
      backend,
      encryptionTag: tag,
    })
    const encrypted = await cipher.encrypt('hunter2')
    await expect(cipher.decrypt(encrypted)).resolves.toBe('hunter2')
  })

  it('probes the tag on Linux only (other OSes have their own tags)', async () => {
    const storage = fakeSafeStorage('x', true, 'v10')
    await expect(createOsCipher(storage, 'darwin').availability()).resolves.toEqual({
      available: true,
    })
    expect(storage.encryptStringAsync).not.toHaveBeenCalled()
  })

  it('is unavailable when the OS says so, or the check fails', async () => {
    await expect(
      createOsCipher(fakeSafeStorage('x', false), 'win32').availability(),
    ).resolves.toEqual({ available: false, reason: 'unavailable' })
    const failing = fakeSafeStorage()
    failing.isAsyncEncryptionAvailable.mockRejectedValue(new Error('keychain locked'))
    await expect(createOsCipher(failing, 'darwin').availability()).resolves.toEqual({
      available: false,
      reason: 'unavailable',
    })
  })

  it('touches nothing until first used', () => {
    const storage = fakeSafeStorage()
    createOsCipher(storage, 'linux')
    expect(storage.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(storage.getSelectedStorageBackend).not.toHaveBeenCalled()
  })
})

describe('the e2e substitute (D-109)', () => {
  it('round-trips and refuses data it did not write', async () => {
    const cipher = createTestCipher()
    const encrypted = await cipher.encrypt('pw')
    await expect(cipher.decrypt(encrypted)).resolves.toBe('pw')
    await expect(cipher.decrypt(new TextEncoder().encode('enc:wp'))).rejects.toThrow()
  })

  it('is used only by unpackaged builds that ask for it', () => {
    const safeStorage = fakeSafeStorage()
    const kind = (env: Record<string, string>, isPackaged: boolean) =>
      loginCipherFor({ env, isPackaged, safeStorage, platform: 'darwin' }).kind
    expect(kind({ DAINAMO_E2E_FAKE_SAFE_STORAGE: '1' }, false)).toBe('test')
    expect(kind({ DAINAMO_E2E_FAKE_SAFE_STORAGE: '1' }, true)).toBe('os')
    expect(kind({ DAINAMO_E2E_FAKE_SAFE_STORAGE: 'yes' }, false)).toBe('os')
    expect(kind({}, false)).toBe('os')
  })
})
