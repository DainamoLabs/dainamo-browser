import { createHash } from 'node:crypto'
import type {
  AuthCredentials,
  AuthRequest,
  LoginAccounts,
  LoginExportOutcome,
  LoginImportOutcome,
  LoginOffer,
  LoginRevealOutcome,
  LoginSummaryState,
  LoginTabState,
  PasswordsStatus,
  TabId,
} from '@shared/ipc/contract'
import { isInsecureLoginOrigin, isLoginOrigin, loginOriginOf } from '@shared/passwords'
import type { Logger } from '../logging'
import { MAX_CSV_BYTES, loginsToCsv, parseLoginCsv } from './login-csv'
import type { LoginStore } from './login-store'
import { createReauthWindow, type Reauthenticator } from './reauth'
import { TabLogins, type LoginContents, type SubmittedLogin } from './tab-logins'

/** Where a tab is: its id, its window's browser UI, and whether the window is private. */
export interface LoginTabLocation {
  readonly tabId: TabId
  readonly uiId: number
  readonly isPrivate: boolean
}

/** A tab of a window, as the browser UI names it. */
export interface LoginTabHandle {
  readonly contentsId: number | undefined
  readonly isPrivate: boolean
  /** The sign-in prompt the tab shows (D-046), if any. */
  authRequest(): AuthRequest | null
  resolveAuth(requestId: number, credentials: AuthCredentials | null): void
}

export interface ClipboardLike {
  writeText(text: string): Promise<void>
  /** Writes `text` marked as concealed where the OS has a marker (concealed-clipboard.ts). */
  writeConcealed(text: string): Promise<void>
  readText(): Promise<string>
  clear(): void
}

/** A file the user picked in a native dialog, or why there is none. */
export type FilePick = { readonly path: string } | 'cancelled' | 'busy'
/** A file's text, or why it could not be read. */
export type FileText = { readonly text: string } | 'too-large' | 'unreadable'

export interface PasswordFiles {
  /** A native dialog for the page's window ('busy' while another one is open there). */
  chooseExportPath(pageId: number): Promise<FilePick>
  chooseImportPath(pageId: number): Promise<FilePick>
  /** Writes `text` readable by the user only, atomically. */
  writePrivateFile(path: string, text: string): Promise<void>
  /** Reads a regular file of at most `maxBytes` as UTF-8. */
  readTextFile(path: string, maxBytes: number): Promise<FileText>
}

export interface PasswordManagerDeps {
  readonly store: LoginStore
  readonly reauth: Reauthenticator
  /** The tab with webContents `contentsId`, if it is one. */
  readonly locate: (contentsId: number) => LoginTabLocation | undefined
  /** Tab `tabId` of the window whose browser UI is `uiId`. */
  readonly tabIn: (uiId: number, tabId: TabId) => LoginTabHandle | undefined
  /** Settings → "Offer to save passwords". */
  readonly offerToSave: () => boolean
  readonly emitTab: (uiId: number, state: LoginTabState) => void
  readonly emitChanged: () => void
  readonly clipboard: ClipboardLike
  readonly files: PasswordFiles
  readonly log: Logger
  readonly now?: () => number
  /** How long a copied password stays on the clipboard. */
  readonly clipboardClearMs?: number
}

/** A copied password is cleared from the clipboard after this, if it is still there. */
export const CLIPBOARD_CLEAR_MS = 30_000
/** An unanswered offer is dropped after this (main forgets its password). */
export const OFFER_TTL_MS = 3 * 60_000
/** A navigation commit this long after an offer appeared ends it. */
const OFFER_KEEP_MS = 5_000

interface Offer extends LoginOffer {
  readonly password: string
  readonly shownAt: number
  readonly timer: ReturnType<typeof setTimeout>
}

let nextOfferId = 1

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

/**
 * The password manager (D17, D-104 to D-109), Electron-free: login capture and offers per
 * tab, filling on the user's action, the HTTP sign-in prompt's saved logins, and
 * dainamo://passwords' list, reveal, copy, edit, export and import. Main decides which origin
 * every request concerns from the tab (its committed page) or the stored login, never from a
 * renderer.
 */
export function createPasswordManager(deps: PasswordManagerDeps) {
  const { store, log } = deps
  const now = deps.now ?? Date.now
  const tabs = new Map<number, TabLogins>()
  const offers = new Map<number, Offer>()
  const reauthWindow = createReauthWindow(now)
  let clipboardTimer: ReturnType<typeof setTimeout> | undefined
  /** The hash of the password last copied, while it may still be on the clipboard. */
  let copiedHash: string | null = null
  let fileBusy = false

  /** Clears the clipboard if it still holds the password copied last (never anything else). */
  const clearCopied = async () => {
    const copied = copiedHash
    copiedHash = null
    if (copied === null) return
    try {
      if (sha256(await deps.clipboard.readText()) === copied) deps.clipboard.clear()
    } catch (error) {
      log.warn('could not clear a copied password from the clipboard', { error })
    }
  }

  const stateOf = (contentsId: number, tabId: TabId): LoginTabState => {
    const origin = tabs.get(contentsId)?.origin ?? null
    const offer = offers.get(contentsId)
    return {
      tabId,
      origin,
      hasLogins: origin !== null && store.hasLogins(origin),
      offer:
        offer === undefined
          ? null
          : {
              id: offer.id,
              kind: offer.kind,
              origin: offer.origin,
              username: offer.username,
              insecure: offer.insecure,
              reason: offer.reason,
            },
    }
  }

  const publish = (contentsId: number) => {
    const where = deps.locate(contentsId)
    if (where === undefined) return
    try {
      deps.emitTab(where.uiId, stateOf(contentsId, where.tabId))
    } catch (error) {
      log.warn('could not update the password state of a tab', { tabId: where.tabId, error })
    }
  }

  const dropOffer = (contentsId: number, notify = true) => {
    const offer = offers.get(contentsId)
    if (offer === undefined) return
    clearTimeout(offer.timer)
    offers.delete(contentsId)
    if (notify) publish(contentsId)
  }

  const mayCapture = (contentsId: number) => {
    const where = deps.locate(contentsId)
    // Private windows never save (D-051, D-105).
    return where !== undefined && !where.isPrivate && deps.offerToSave()
  }

  /** A login seems to have worked on tab `contentsId`: offer it, or count a known one's use. */
  const submitted = async (contentsId: number, login: SubmittedLogin) => {
    if (!mayCapture(contentsId) || !isLoginOrigin(login.origin)) return
    if (await store.isNeverSaved(login.origin)) return
    const availability = await store.availability()
    let kind: LoginOffer['kind'] = 'unavailable'
    if (availability.available) {
      const known = await store.classify(login.origin, login.username, login.password)
      if (known.kind === 'same') {
        await store.markUsed(known.id)
        return
      }
      kind = known.kind === 'update' ? 'update' : 'save'
    }
    // The tab may have closed or gone private (it cannot) meanwhile.
    if (!tabs.has(contentsId) || !mayCapture(contentsId)) return
    dropOffer(contentsId, false)
    const id = nextOfferId++
    const timer = setTimeout(() => {
      if (offers.get(contentsId)?.id === id) dropOffer(contentsId)
    }, OFFER_TTL_MS)
    offers.set(contentsId, {
      id,
      kind,
      origin: login.origin,
      username: login.username,
      password: login.password,
      insecure: isInsecureLoginOrigin(login.origin),
      reason: availability.available ? null : availability.reason,
      shownAt: now(),
      timer,
    })
    // Who and where, never what.
    log.info('offering to save a login', { contentsId, kind, source: login.source })
    publish(contentsId)
  }

  /** Follows a tab's webContents (called for every webContents; non-tabs do nothing). */
  const attach = (contents: LoginContents) => {
    if (tabs.has(contents.id)) return
    const contentsId = contents.id
    const tab = new TabLogins(contents, {
      mayCapture: () => mayCapture(contentsId),
      submitted: (login) => {
        submitted(contentsId, login).catch((error: unknown) => {
          log.error('could not offer to save a login', { contentsId, error })
        })
      },
      pageChanged: () => {
        publish(contentsId)
      },
      committed: () => {
        const offer = offers.get(contentsId)
        if (offer !== undefined && now() - offer.shownAt > OFFER_KEEP_MS) dropOffer(contentsId)
      },
      log,
    })
    tabs.set(contentsId, tab)
    contents.on('destroyed', () => {
      tab.dispose()
      tabs.delete(contentsId)
      dropOffer(contentsId, false)
      reauthWindow.forget(contentsId)
    })
  }

  /** The tab `tabId` of window `uiId` with its capture, or undefined. */
  const handleOf = (uiId: number, tabId: TabId) => {
    const handle = deps.tabIn(uiId, tabId)
    if (handle?.contentsId === undefined) return undefined
    const logins = tabs.get(handle.contentsId)
    return logins === undefined ? undefined : { handle, contentsId: handle.contentsId, logins }
  }

  /** Re-authenticates the user for page `pageId`, unless it did within the last minute. */
  const reauthenticate = async (pageId: number, reason: string) => {
    if (reauthWindow.isValid(pageId)) return true
    const ok = await deps.reauth.authenticate(reason)
    if (ok) reauthWindow.grant(pageId)
    log.info('re-authentication for passwords', { pageId, ok, kind: deps.reauth.kind })
    return ok
  }

  const emptyImport = {
    reason: null,
    imported: 0,
    duplicates: 0,
    conflicts: 0,
    invalid: 0,
    skipped: 0,
  } as const

  const stopChanges = store.onChange(() => {
    for (const contentsId of tabs.keys()) publish(contentsId)
    deps.emitChanged()
  })

  return {
    attach,

    /** Undefined for a tab not in the window; empty for one without a page (discarded). */
    tabState(uiId: number, tabId: TabId): LoginTabState | undefined {
      if (deps.tabIn(uiId, tabId) === undefined) return undefined
      const tab = handleOf(uiId, tabId)
      return tab === undefined
        ? { tabId, origin: null, hasLogins: false, offer: null }
        : stateOf(tab.contentsId, tabId)
    },

    async resolveOffer(
      uiId: number,
      tabId: TabId,
      offerId: number,
      action: 'save' | 'never' | 'dismiss',
    ): Promise<boolean> {
      const tab = handleOf(uiId, tabId)
      if (tab === undefined) return false
      const offer = offers.get(tab.contentsId)
      if (offer?.id !== offerId) return false
      dropOffer(tab.contentsId)
      if (action === 'never') {
        await store.addNeverSaved(offer.origin)
      } else if (action === 'save' && offer.kind !== 'unavailable') {
        await store.save(offer.origin, offer.username, offer.password)
        log.info('saved a login', { tabId, kind: offer.kind })
      }
      return true
    },

    async accounts(uiId: number, tabId: TabId): Promise<LoginAccounts | undefined> {
      const tab = handleOf(uiId, tabId)
      if (tab === undefined) return undefined
      const origin = tab.logins.origin
      if (origin === null || !store.hasLogins(origin)) {
        return { origin, insecure: origin !== null && isInsecureLoginOrigin(origin), accounts: [] }
      }
      return {
        origin,
        insecure: isInsecureLoginOrigin(origin),
        accounts: await store.accountsFor(origin),
      }
    },

    /**
     * Fills login `loginId` into tab `tabId` (the user picked it in the browser UI): only if
     * its origin is exactly the origin of the tab's committed page (D-106).
     */
    async fill(
      uiId: number,
      tabId: TabId,
      loginId: number,
    ): Promise<'filled' | 'no-field' | 'refused'> {
      const tab = handleOf(uiId, tabId)
      if (tab === undefined) return 'refused'
      const secret = await store.secret(loginId)
      const origin = tab.logins.origin
      if (secret === undefined || origin === null || secret.origin !== origin) {
        log.warn('refused to fill a login into another origin', { tabId })
        return 'refused'
      }
      const answer = await tab.logins.fill(secret.origin, secret.username, secret.password)
      log.info('filled a login', { tabId, answer })
      if (answer === 'filled') {
        // A private window writes nothing to the profile, not even a use count (D-051).
        if (!tab.handle.isPrivate) await store.markUsed(loginId)
        return 'filled'
      }
      return answer === 'no-field' ? 'no-field' : 'refused'
    },

    /** The saved login for the sign-in prompt `requestId` of tab `tabId`, if one fits. */
    async authSaved(
      uiId: number,
      tabId: TabId,
      requestId: number,
    ): Promise<{ id: number; username: string } | null> {
      const handle = deps.tabIn(uiId, tabId)
      const request = handle?.authRequest() ?? null
      if (request?.id !== requestId || request.kind !== 'server') return null
      if (!isLoginOrigin(request.origin) || !store.hasLogins(request.origin)) return null
      const [first] = await store.accountsFor(request.origin)
      return first ?? null
    },

    async authSignIn(
      uiId: number,
      tabId: TabId,
      requestId: number,
      loginId: number,
    ): Promise<boolean> {
      const handle = deps.tabIn(uiId, tabId)
      if (handle === undefined) return false
      const request = handle.authRequest()
      if (request?.kind !== 'server' || request.id !== requestId) return false
      const secret = await store.secret(loginId)
      if (secret?.origin !== request.origin) {
        log.warn('refused a saved login that is missing or for another origin', { tabId })
        return false
      }
      // The prompt may have changed while the login was decrypted.
      if (handle.authRequest()?.id !== requestId) return false
      handle.resolveAuth(requestId, { username: secret.username, password: secret.password })
      // As in fill: no use count from a private window (D-051).
      if (!handle.isPrivate) await store.markUsed(loginId)
      return true
    },

    /** The user signed in to an HTTP prompt with typed credentials: offer them once it works. */
    authAnswered(contentsId: number, request: AuthRequest, credentials: AuthCredentials): void {
      if (request.kind !== 'server') return
      const origin = loginOriginOf(request.origin)
      if (origin === null) return
      tabs.get(contentsId)?.authAnswered(origin, credentials.username, credentials.password)
    },

    async status(): Promise<PasswordsStatus> {
      const availability = await store.availability()
      return {
        available: availability.available,
        reason: availability.available ? null : availability.reason,
        reauth: deps.reauth.kind,
      }
    },

    list: (): Promise<LoginSummaryState[]> => store.list(),

    async reveal(pageId: number, id: number): Promise<LoginRevealOutcome> {
      if (!(await reauthenticate(pageId, 'show a saved password'))) return { outcome: 'denied' }
      const secret = await store.secret(id)
      if (secret === undefined) return { outcome: 'missing' }
      log.info('revealed a saved password', { id })
      return { outcome: 'revealed', password: secret.password }
    },

    async copy(pageId: number, id: number): Promise<'copied' | 'denied' | 'missing'> {
      if (!(await reauthenticate(pageId, 'copy a saved password'))) return 'denied'
      const secret = await store.secret(id)
      if (secret === undefined) return 'missing'
      try {
        await deps.clipboard.writeConcealed(secret.password)
      } catch (error) {
        // The user still gets the copy they asked for, without the marker.
        log.warn('could not mark a copied password as concealed', { error })
        await deps.clipboard.writeText(secret.password)
      }
      // Only a hash stays in memory, to recognise the password on the clipboard later.
      copiedHash = sha256(secret.password)
      clearTimeout(clipboardTimer)
      clipboardTimer = setTimeout(() => {
        clipboardTimer = undefined
        void clearCopied()
      }, deps.clipboardClearMs ?? CLIPBOARD_CLEAR_MS)
      log.info('copied a saved password', { id })
      return 'copied'
    },

    edit: (id: number, changes: { username?: string; password?: string }) =>
      store.edit(id, changes),

    async remove(id: number): Promise<void> {
      await store.remove(id)
    },

    neverSaved: () => store.neverSaved(),

    async removeNeverSaved(origin: string): Promise<void> {
      await store.removeNeverSaved(origin)
    },

    async exportCsv(pageId: number): Promise<LoginExportOutcome> {
      if (fileBusy) return { outcome: 'busy', count: 0 }
      fileBusy = true
      try {
        if (!(await reauthenticate(pageId, 'export your saved passwords'))) {
          return { outcome: 'denied', count: 0 }
        }
        const picked = await deps.files.chooseExportPath(pageId)
        if (picked === 'busy') return { outcome: 'busy', count: 0 }
        if (picked === 'cancelled') return { outcome: 'cancelled', count: 0 }
        const logins = await store.exportAll()
        await deps.files.writePrivateFile(picked.path, loginsToCsv(logins))
        log.info('exported saved passwords', { count: logins.length })
        return { outcome: 'saved', count: logins.length }
      } catch (error) {
        log.error('could not export saved passwords', { error })
        return { outcome: 'failed', count: 0 }
      } finally {
        fileBusy = false
      }
    },

    async importCsv(pageId: number): Promise<LoginImportOutcome> {
      if (fileBusy) return { outcome: 'busy', ...emptyImport }
      fileBusy = true
      try {
        const availability = await store.availability()
        if (!availability.available) return { outcome: 'unavailable', ...emptyImport }
        const picked = await deps.files.chooseImportPath(pageId)
        if (picked === 'busy') return { outcome: 'busy', ...emptyImport }
        if (picked === 'cancelled') return { outcome: 'cancelled', ...emptyImport }
        const read = await deps.files.readTextFile(picked.path, MAX_CSV_BYTES)
        if (read === 'too-large' || read === 'unreadable') {
          return { outcome: 'failed', ...emptyImport, reason: read }
        }
        const parsed = parseLoginCsv(read.text)
        if (!parsed.ok) return { outcome: 'failed', ...emptyImport, reason: parsed.reason }
        const outcome = await store.importLogins(parsed.logins)
        log.info('imported saved passwords', { ...outcome, invalid: parsed.invalid })
        return { outcome: 'imported', reason: null, invalid: parsed.invalid, ...outcome }
      } catch (error) {
        log.error('could not import passwords', { error })
        return { outcome: 'failed', ...emptyImport }
      } finally {
        fileBusy = false
      }
    },

    /** Quitting clears a copied password still on the clipboard. */
    dispose(): Promise<void> {
      stopChanges()
      clearTimeout(clipboardTimer)
      const cleared = clearCopied()
      for (const tab of tabs.values()) tab.dispose()
      tabs.clear()
      for (const offer of offers.values()) clearTimeout(offer.timer)
      offers.clear()
      return cleared
    },
  }
}

export type PasswordManager = ReturnType<typeof createPasswordManager>
