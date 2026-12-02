import {
  isLoginOrigin,
  MAX_LOGIN_PASSWORD_LENGTH,
  MAX_LOGIN_USERNAME_LENGTH,
  MAX_SAVED_LOGINS,
} from '@shared/passwords'
import type { Logger } from '../logging'
import type { LoginRepository, LoginRow, NeverSavedRow } from '../storage/login-repository'
import type { CipherAvailability, LoginCipher } from './login-cipher'

/** A saved login without its password: what lists and choosers show. */
export interface LoginSummary {
  readonly id: number
  readonly origin: string
  readonly username: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastUsedAt: number | null
  readonly timesUsed: number
}

/** A login with its password, decrypted: only for filling, copying, revealing and export. */
export interface LoginSecret {
  readonly id: number
  readonly origin: string
  readonly username: string
  readonly password: string
}

/** What saving `username`/`password` for an origin would do. */
export type SaveKind =
  | { readonly kind: 'new' }
  | { readonly kind: 'update'; readonly id: number }
  | { readonly kind: 'same'; readonly id: number }

export interface ImportedLogin {
  readonly origin: string
  readonly username: string
  readonly password: string
}

export interface ImportOutcome {
  readonly imported: number
  /** Already saved with the same password. */
  readonly duplicates: number
  /** Already saved with another password: the saved one is kept. */
  readonly conflicts: number
  /** Over the store's limit. */
  readonly skipped: number
}

export type EditOutcome = 'edited' | 'missing' | 'conflict'

export interface LoginStore {
  availability(): Promise<CipherAvailability>
  /** Whether `origin` has saved logins (from memory: no decryption, no keychain). */
  hasLogins(origin: string): boolean
  list(): Promise<LoginSummary[]>
  /** The user names saved for exactly `origin`, most recently used first. */
  accountsFor(origin: string): Promise<{ readonly id: number; readonly username: string }[]>
  secret(id: number): Promise<LoginSecret | undefined>
  classify(origin: string, username: string, password: string): Promise<SaveKind>
  /** Saves or updates the login for (origin, username). */
  save(origin: string, username: string, password: string): Promise<SaveKind>
  edit(
    id: number,
    changes: { readonly username?: string; readonly password?: string },
  ): Promise<EditOutcome>
  remove(id: number): Promise<boolean>
  markUsed(id: number): Promise<void>
  neverSaved(): Promise<NeverSavedRow[]>
  isNeverSaved(origin: string): Promise<boolean>
  addNeverSaved(origin: string): Promise<void>
  removeNeverSaved(origin: string): Promise<boolean>
  importLogins(logins: readonly ImportedLogin[]): Promise<ImportOutcome>
  /** Every login with its password, for export. */
  exportAll(): Promise<LoginSecret[]>
  /** Something changed (a login or the "Never saved" list). */
  onChange(listener: () => void): () => void
}

function checkLogin(origin: string, username: string, password: string): void {
  if (!isLoginOrigin(origin)) throw new Error('not a login origin')
  if (username.length > MAX_LOGIN_USERNAME_LENGTH) throw new Error('user name too long')
  if (password === '' || password.length > MAX_LOGIN_PASSWORD_LENGTH) {
    throw new Error('empty or too long password')
  }
}

/**
 * Saved logins (D-104): encrypts and decrypts with the cipher, keeps the set of origins with
 * logins in memory (plain text in the database too) so the address bar's key needs no
 * decryption. Never logs a user name or password.
 */
export async function createLoginStore(deps: {
  readonly repository: LoginRepository
  readonly cipher: LoginCipher
  readonly log: Logger
  readonly now?: () => number
}): Promise<LoginStore> {
  const { repository, cipher, log } = deps
  const now = deps.now ?? Date.now
  const origins = new Set(await repository.origins())
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        log.error('a login change listener failed', { error })
      }
    }
  }
  const refreshOrigins = async () => {
    const current = await repository.origins()
    origins.clear()
    for (const origin of current) origins.add(origin)
  }
  const decryptUser = (row: LoginRow) => cipher.decrypt(row.usernameEncrypted)
  const summaryOf = async (row: LoginRow): Promise<LoginSummary> => ({
    id: row.id,
    origin: row.origin,
    username: await decryptUser(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastUsedAt: row.lastUsedAt,
    timesUsed: row.timesUsed,
  })
  const secretOf = async (row: LoginRow): Promise<LoginSecret> => ({
    id: row.id,
    origin: row.origin,
    username: await decryptUser(row),
    password: await cipher.decrypt(row.passwordEncrypted),
  })

  const classify = async (
    origin: string,
    username: string,
    password: string,
  ): Promise<SaveKind> => {
    for (const row of await repository.forOrigin(origin)) {
      if ((await decryptUser(row)) !== username) continue
      const saved = await cipher.decrypt(row.passwordEncrypted)
      return saved === password ? { kind: 'same', id: row.id } : { kind: 'update', id: row.id }
    }
    return { kind: 'new' }
  }

  return {
    availability: () => cipher.availability(),
    hasLogins: (origin) => origins.has(origin),
    list: async () => Promise.all((await repository.all()).map(summaryOf)),
    accountsFor: async (origin) =>
      Promise.all(
        (await repository.forOrigin(origin)).map(async (row) => ({
          id: row.id,
          username: await decryptUser(row),
        })),
      ),
    secret: async (id) => {
      const row = await repository.get(id)
      return row === undefined ? undefined : secretOf(row)
    },
    classify,
    async save(origin, username, password) {
      checkLogin(origin, username, password)
      const kind = await classify(origin, username, password)
      const at = now()
      if (kind.kind === 'same') return kind
      if (kind.kind === 'update') {
        await repository.update(kind.id, { passwordEncrypted: await cipher.encrypt(password), at })
      } else {
        if ((await repository.count()) >= MAX_SAVED_LOGINS) throw new Error('too many saved logins')
        await repository.insert([
          {
            origin,
            usernameEncrypted: await cipher.encrypt(username),
            passwordEncrypted: await cipher.encrypt(password),
            createdAt: at,
            updatedAt: at,
          },
        ])
        origins.add(origin)
      }
      changed()
      return kind
    },
    async edit(id, changes) {
      const row = await repository.get(id)
      if (row === undefined) return 'missing'
      const username = changes.username ?? (await decryptUser(row))
      const password = changes.password ?? (await cipher.decrypt(row.passwordEncrypted))
      checkLogin(row.origin, username, password)
      if (changes.username !== undefined) {
        // Another login of the origin already has that user name.
        for (const other of await repository.forOrigin(row.origin)) {
          if (other.id !== id && (await decryptUser(other)) === username) return 'conflict'
        }
      }
      await repository.update(id, {
        ...(changes.username !== undefined && {
          usernameEncrypted: await cipher.encrypt(username),
        }),
        ...(changes.password !== undefined && {
          passwordEncrypted: await cipher.encrypt(password),
        }),
        at: now(),
      })
      changed()
      return 'edited'
    },
    async remove(id) {
      const removed = await repository.remove(id)
      if (removed) {
        await refreshOrigins()
        changed()
      }
      return removed
    },
    async markUsed(id) {
      await repository.markUsed(id, now())
    },
    neverSaved: () => repository.neverSaved(),
    isNeverSaved: (origin) => repository.isNeverSaved(origin),
    async addNeverSaved(origin) {
      if (!isLoginOrigin(origin)) throw new Error('not a login origin')
      await repository.addNeverSaved(origin, now())
      changed()
    },
    async removeNeverSaved(origin) {
      const removed = await repository.removeNeverSaved(origin)
      if (removed) changed()
      return removed
    },
    async importLogins(logins) {
      let imported = 0
      let duplicates = 0
      let conflicts = 0
      let skipped = 0
      let room = MAX_SAVED_LOGINS - (await repository.count())
      // Saved logins by origin, decrypted once per origin.
      const known = new Map<string, Map<string, string>>()
      const knownFor = async (origin: string) => {
        let entries = known.get(origin)
        if (entries === undefined) {
          entries = new Map()
          for (const row of await repository.forOrigin(origin)) {
            entries.set(await decryptUser(row), await cipher.decrypt(row.passwordEncrypted))
          }
          known.set(origin, entries)
        }
        return entries
      }
      const at = now()
      const rows = []
      for (const login of logins) {
        checkLogin(login.origin, login.username, login.password)
        const entries = await knownFor(login.origin)
        const saved = entries.get(login.username)
        if (saved !== undefined) {
          if (saved === login.password) duplicates += 1
          else conflicts += 1
          continue
        }
        if (room <= 0) {
          skipped += 1
          continue
        }
        room -= 1
        entries.set(login.username, login.password)
        rows.push({
          origin: login.origin,
          usernameEncrypted: await cipher.encrypt(login.username),
          passwordEncrypted: await cipher.encrypt(login.password),
          createdAt: at,
          updatedAt: at,
        })
        imported += 1
      }
      if (rows.length > 0) {
        await repository.insert(rows)
        for (const row of rows) origins.add(row.origin)
        changed()
      }
      return { imported, duplicates, conflicts, skipped }
    },
    exportAll: async () => Promise.all((await repository.all()).map(secretOf)),
    onChange(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
