import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { AuthCredentials, AuthRequest, LoginTabState, TabId } from '@shared/ipc/contract'
import { writeFileAtomic } from '../bookmarks/bookmark-transfer'
import { registerPasswordHandlers } from '../ipc/handlers/passwords'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import type { SettingsService } from '../services/settings'
import type { LoginRepository } from '../storage/login-repository'
import { DialogAlreadyOpenError } from '../windows/dialog-guard'
import { loginCipherFor, type LoginCipher, type SafeStorageLike } from './login-cipher'
import { createLoginStore } from './login-store'
import {
  createPasswordManager,
  type ClipboardLike,
  type FilePick,
  type FileText,
  type LoginTabHandle,
  type LoginTabLocation,
  type PasswordFiles,
  type PasswordManager,
} from './password-manager'
import { reauthenticatorFor, type TouchIdLike } from './reauth'
import type { LoginContents } from './tab-logins'

export interface PasswordSetupDeps {
  readonly router: IpcRouter
  readonly repository: LoginRepository
  readonly settings: Pick<SettingsService, 'get'>
  readonly locate: (contentsId: number) => LoginTabLocation | undefined
  readonly tabIn: (uiId: number, tabId: TabId) => LoginTabHandle | undefined
  readonly emitTab: (uiId: number, state: LoginTabState) => void
  readonly emitChanged: () => void
  /** Every webContents now, and each one created later (`app`'s `web-contents-created`). */
  readonly allContents: () => readonly LoginContents[]
  readonly onContentsCreated: (listener: (contents: LoginContents) => void) => () => void
  /** The browser UI of the window showing page `contentsId`, for its dialogs. */
  readonly windowUiOf: (contentsId: number) => number | undefined
  readonly chooseImportFile: (uiId: number) => Promise<string | null | undefined>
  readonly chooseExportPath: (
    uiId: number,
    defaultPath: string,
  ) => Promise<string | null | undefined>
  /** Where the export dialog opens: Downloads, not a folder that may sync to a cloud. */
  readonly downloadsDir: string
  readonly clipboard: ClipboardLike
  readonly safeStorage: SafeStorageLike
  readonly systemPreferences: Partial<TouchIdLike>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly isPackaged: boolean
  readonly platform: NodeJS.Platform
  /** `app.commandLine.hasSwitch`. */
  readonly hasSwitch: (name: string) => boolean
  readonly log: Logger
}

export interface PasswordFeature {
  readonly manager: PasswordManager
  /** The user signed in to an HTTP prompt of tab contents `contentsId` (D-046). */
  authAnswered(contentsId: number, request: AuthRequest, credentials: AuthCredentials): void
  dispose(): Promise<void>
}

/** Logged the first time the encryption is checked. */
export const LOGIN_ENCRYPTION_CHECKED = 'login encryption checked'
/** The switch that checks the encryption at startup (a probe value, nothing saved)… */
export const LOGIN_ENCRYPTION_CHECK_SWITCH = 'dainamo-check-login-encryption'
/** …and the environment variable that must also be `1` (set by the smoke tests only). */
export const LOGIN_ENCRYPTION_CHECK_ENV = 'DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK'

/**
 * Whether this launch checks the login encryption at startup instead of at the first login
 * read or saved: the packaged smoke test's way to see Linux's keyring check (D-104). Both the
 * switch and the variable are needed, as for the import check (D-071).
 */
export function loginEncryptionCheckRequested(
  hasSwitch: (name: string) => boolean,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return hasSwitch(LOGIN_ENCRYPTION_CHECK_SWITCH) && env[LOGIN_ENCRYPTION_CHECK_ENV] === '1'
}

/** Reads a regular file of at most `maxBytes` (FIFOs and devices refused) as UTF-8. */
async function readTextFile(path: string, maxBytes: number, log: Logger): Promise<FileText> {
  let handle
  try {
    // O_NONBLOCK does not exist on Windows, which has no FIFOs at file paths.
    handle = await open(
      path,
      constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK),
    )
  } catch (error) {
    log.warn('could not open a password file to import', { error })
    return 'unreadable'
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) return 'unreadable'
    if (info.size > maxBytes) return 'too-large'
    const buffer = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(buffer, 0, maxBytes + 1, 0)
    if (bytesRead > maxBytes) return 'too-large'
    return { text: new TextDecoder('utf-8').decode(buffer.subarray(0, bytesRead)) }
  } catch (error) {
    log.warn('could not read a password file to import', { error })
    return 'unreadable'
  } finally {
    await handle.close()
  }
}

/**
 * The password manager (D17): the encryption (the OS's, or the e2e substitute in unpackaged
 * builds), re-authentication, the store, login capture on every tab and the IPC. Nothing
 * touches the OS keychain until a login is first read or saved.
 */
export async function setupPasswords(deps: PasswordSetupDeps): Promise<PasswordFeature> {
  const { log } = deps
  const base = loginCipherFor(deps)
  let loggedAvailability = false
  const cipher: LoginCipher = {
    ...base,
    async availability() {
      const availability = await base.availability()
      if (!loggedAvailability) {
        loggedAvailability = true
        // On Linux: the backend and the probe's tag (D-104). The packaged smoke test reads it.
        log.info(LOGIN_ENCRYPTION_CHECKED, { ...availability })
      }
      return availability
    },
  }
  const reauth = reauthenticatorFor(deps)
  const store = await createLoginStore({ repository: deps.repository, cipher, log })
  // The packaged smoke test reads this line: a packaged app never uses the e2e substitutes.
  log.info('password manager ready', {
    encryption: cipher.kind,
    reauth: reauth.kind,
    testSubstitutes: cipher.kind === 'test' || reauth.kind === 'test',
  })
  if (loginEncryptionCheckRequested(deps.hasSwitch, deps.env)) {
    // Never rejects: a failed check is reported as unavailable, and logged above.
    void cipher.availability()
  }

  const choose = async (
    pageId: number,
    show: (uiId: number) => Promise<string | null | undefined>,
  ): Promise<FilePick> => {
    const uiId = deps.windowUiOf(pageId)
    if (uiId === undefined) return 'cancelled'
    try {
      const path = await show(uiId)
      return path === null || path === undefined ? 'cancelled' : { path }
    } catch (error) {
      if (error instanceof DialogAlreadyOpenError) return 'busy'
      throw error
    }
  }
  const files: PasswordFiles = {
    chooseExportPath: (pageId) =>
      choose(pageId, (uiId) =>
        deps.chooseExportPath(uiId, join(deps.downloadsDir, 'Dainamo Passwords.csv')),
      ),
    chooseImportPath: (pageId) => choose(pageId, deps.chooseImportFile),
    // Readable by the user only (0600 on macOS and Linux; Windows ignores the mode, and the
    // file gets the folder's ACL): it holds every password in plain text (D-108).
    writePrivateFile: (path, text) => writeFileAtomic(path, text, 0o600),
    readTextFile: (path, maxBytes) => readTextFile(path, maxBytes, log),
  }

  const manager = createPasswordManager({
    store,
    reauth,
    locate: deps.locate,
    tabIn: deps.tabIn,
    offerToSave: () => deps.settings.get('passwords.offerToSave'),
    emitTab: deps.emitTab,
    emitChanged: deps.emitChanged,
    clipboard: deps.clipboard,
    files,
    log,
  })
  for (const contents of deps.allContents()) manager.attach(contents)
  const stopFollowing = deps.onContentsCreated((contents) => {
    manager.attach(contents)
  })
  registerPasswordHandlers(deps.router, manager)

  return {
    manager,
    authAnswered: (contentsId, request, credentials) => {
      manager.authAnswered(contentsId, request, credentials)
    },
    dispose() {
      stopFollowing()
      return manager.dispose()
    },
  }
}
