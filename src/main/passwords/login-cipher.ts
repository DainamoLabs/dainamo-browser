/**
 * Encryption of saved logins (D-104): Electron's `safeStorage`, which uses the OS keychain's
 * key (macOS Keychain, Windows DPAPI, the Linux Secret Service or KWallet). Only the async
 * API is used, so encrypting and decrypting never block the main process.
 */

/** Why logins cannot be encrypted, if they cannot. */
export type CipherUnavailableReason =
  /** Linux without a keyring: Chromium would encrypt with a fixed, public key. */
  | 'no-keyring'
  /** The OS refused or the encryptor failed to start. */
  | 'unavailable'

/** What Linux's encryptor showed (logged, never sent to a page). */
export interface LinuxEncryptionFacts {
  /** `getSelectedStorageBackend()`, read once the encryptor is set up. */
  readonly backend?: string
  /** The tag of a probe value's ciphertext (`v10`, `v11`, `v12`), or `other`. */
  readonly encryptionTag?: string
}

export type CipherAvailability =
  | ({ readonly available: true } & LinuxEncryptionFacts)
  | ({ readonly available: false; readonly reason: CipherUnavailableReason } & LinuxEncryptionFacts)

export interface LoginCipher {
  /** Which encryptor this is: the OS's, or the e2e substitute (unpackaged builds only). */
  readonly kind: 'os' | 'test'
  availability(): Promise<CipherAvailability>
  encrypt(plainText: string): Promise<Uint8Array>
  decrypt(encrypted: Uint8Array): Promise<string>
}

/** What the cipher uses of Electron's `safeStorage` (the async API, and Linux's backend). */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(plainText: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
  getSelectedStorageBackend(): string
}

/**
 * Linux backends that name a real keyring. `basic_text` (the desktop was not recognised, or
 * `--password-store=basic`) and `unknown` (read before the app was ready) are refused, even
 * though the async encryptor may still have found a keyring: a user of an unrecognised
 * desktop passes `--password-store=gnome-libsecret` (or `kwallet6`, …) as for Chrome (D-104).
 */
const LINUX_KEYRINGS = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])

/** Whether `backend` (Linux's `getSelectedStorageBackend()`) protects the key. */
export function isProtectedLinuxBackend(backend: string): boolean {
  return LINUX_KEYRINGS.has(backend)
}

/**
 * The tags Chromium's async encryptor puts before each ciphertext on Linux (os_crypt_async's
 * key providers, as built into Electron 45): `v11` for the key kept in the Secret Service or
 * KWallet (FreedesktopSecretKeyProvider) and `v12` for the XDG portal's
 * (SecretPortalKeyProvider). `v10` is PosixKeyProvider's fixed key, derived from the public
 * password "peanuts": the encryptor falls back to it, and still reports encryption as
 * available, whenever no keyring gave a key. Anyone can decrypt `v10` data (D-104).
 */
const LINUX_KEYRING_TAGS = new Set(['v11', 'v12'])
const KNOWN_TAGS = new Set(['v10', 'v11', 'v12'])

/** A value encrypted only to see which key the encryptor uses; never stored. */
const PROBE = 'dainamo-login-encryption-probe'

/** The OS encryptor. Nothing touches the keychain until a login is first read or saved. */
export function createOsCipher(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform,
): LoginCipher {
  let checked: Promise<CipherAvailability> | null = null
  const availability = (): Promise<CipherAvailability> => {
    checked ??= (async (): Promise<CipherAvailability> => {
      // This sets the encryptor up: on Linux, its key provider is chosen only now.
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        return { available: false, reason: 'unavailable' }
      }
      if (platform !== 'linux') return { available: true }
      const tag = (await safeStorage.encryptStringAsync(PROBE)).subarray(0, 3).toString('latin1')
      const facts: LinuxEncryptionFacts = {
        backend: safeStorage.getSelectedStorageBackend(),
        encryptionTag: KNOWN_TAGS.has(tag) ? tag : 'other',
      }
      return LINUX_KEYRING_TAGS.has(tag) && isProtectedLinuxBackend(facts.backend ?? '')
        ? { available: true, ...facts }
        : { available: false, reason: 'no-keyring', ...facts }
    })().catch((): CipherAvailability => ({ available: false, reason: 'unavailable' }))
    return checked
  }
  const ensure = async () => {
    const state = await availability()
    if (!state.available) throw new CipherUnavailableError(state.reason)
  }
  return {
    kind: 'os',
    availability,
    async encrypt(plainText) {
      await ensure()
      return new Uint8Array(await safeStorage.encryptStringAsync(plainText))
    },
    async decrypt(encrypted) {
      await ensure()
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted))
      return result
    },
  }
}

export class CipherUnavailableError extends Error {
  constructor(readonly reason: CipherUnavailableReason) {
    super(`logins cannot be encrypted: ${reason}`)
    this.name = 'CipherUnavailableError'
  }
}

/** The e2e substitute's marker: what it writes is recognisably not OS-encrypted. */
const TEST_PREFIX = 'dainamo-e2e-not-encrypted:'

/**
 * e2e only: a reversible encoding standing in for `safeStorage`, so tests never reach the OS
 * keychain (a macOS Keychain prompt would block them). It does NOT protect anything, and
 * `loginCipherFor` never selects it in a packaged build.
 */
export function createTestCipher(): LoginCipher {
  return {
    kind: 'test',
    availability: () => Promise.resolve({ available: true }),
    encrypt: (plainText) =>
      Promise.resolve(
        new TextEncoder().encode(TEST_PREFIX + Buffer.from(plainText, 'utf8').toString('base64')),
      ),
    decrypt: (encrypted) => {
      const text = new TextDecoder().decode(encrypted)
      if (!text.startsWith(TEST_PREFIX)) {
        return Promise.reject(new Error('not written by the e2e substitute'))
      }
      return Promise.resolve(Buffer.from(text.slice(TEST_PREFIX.length), 'base64').toString('utf8'))
    },
  }
}

/**
 * The cipher to use: the OS's, unless an unpackaged build runs with
 * `DAINAMO_E2E_FAKE_SAFE_STORAGE=1` (like the other `DAINAMO_E2E_*` overrides, D-109).
 */
export function loginCipherFor(options: {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly isPackaged: boolean
  readonly safeStorage: SafeStorageLike
  readonly platform: NodeJS.Platform
}): LoginCipher {
  if (!options.isPackaged && options.env.DAINAMO_E2E_FAKE_SAFE_STORAGE === '1') {
    return createTestCipher()
  }
  return createOsCipher(options.safeStorage, options.platform)
}
