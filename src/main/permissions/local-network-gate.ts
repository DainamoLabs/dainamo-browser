import type { SitePermission } from '@shared/permissions'
import { originOf } from '@shared/url-origin'
import { urlForLog, type Logger } from '../logging'
import type { SitePermissionService } from '../services/site-permissions'
import type { PromptingTab } from './permission-handlers'
import {
  evaluateLocalNetworkRequest,
  type AddressSpaceOf,
  type LocalNetworkBlockReason,
} from './local-network-policy'

const LOCAL_NETWORK: readonly SitePermission[] = ['local-network']

/** The parts of a tab's webContents the gate uses (structurally Electron's `WebContents`). */
export interface GateContents {
  readonly id: number
  /** The committed top-level URL. */
  getURL(): string
  isDestroyed(): boolean
  on(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
  off(event: 'did-navigate' | 'destroyed', listener: () => void): unknown
}

/** What the gate reads of Electron's `onBeforeRequest` details. */
export interface GateRequest {
  readonly url: string
  readonly method: string
  readonly resourceType: string
  readonly initiatorOrigin?: string
  readonly webContents?: GateContents
}

export interface LocalNetworkGateDeps {
  readonly decisions: Pick<SitePermissionService, 'decision' | 'remember'>
  /** The tab whose webContents is `contentsId`; undefined for anything that is not a tab. */
  readonly tabOf: (contentsId: number) => Pick<PromptingTab, 'requestPermission'> | undefined
  /** Address classification; the default classifies by name and address literal. */
  readonly spaceOf?: AddressSpaceOf
  readonly log: Logger
}

export interface LocalNetworkGate {
  /** Decides a request; `done(true)` cancels it. May wait for the user's answer. */
  check(request: GateRequest, done: (cancel: boolean) => void): void
  /** Cancels requests waiting for an answer and stops watching tabs. */
  dispose(): void
}

/** What the gate remembers about the document a tab shows (reset when it navigates). */
interface DocumentState {
  /** Origins already asked about during this page load: never asked twice. */
  readonly asked: Set<string>
  /** A prompt from this gate is showing in the tab. */
  pending: boolean
  /** Block reasons already logged for this page load (a page can send thousands). */
  readonly logged: Set<LocalNetworkBlockReason>
  readonly stop: () => void
}

/**
 * Local network access in a tabs' session (D-060, D-061): applies
 * `evaluateLocalNetworkRequest` to every http(s) and ws(s) request and asks in the tab when
 * the policy says so. At most one prompt per page load per origin: the request that raised
 * it waits for the answer (Allow lets it through, Block or dismissal cancels it), requests
 * made while it shows are cancelled, and once asked, the page is not asked again until it
 * navigates. Answers are remembered like other site permissions (D-032).
 */
export function createLocalNetworkGate(deps: LocalNetworkGateDeps): LocalNetworkGate {
  const documents = new Map<number, DocumentState>()
  const waiting = new Set<(cancel: boolean) => void>()
  let disposed = false
  let loggedOutsideTabs = false

  const documentOf = (contents: GateContents): DocumentState => {
    const existing = documents.get(contents.id)
    if (existing !== undefined) return existing
    const reset = () => {
      const current = documents.get(contents.id)
      if (current === undefined) return
      current.asked.clear()
      current.logged.clear()
    }
    const destroyed = () => {
      documents.get(contents.id)?.stop()
    }
    contents.on('did-navigate', reset)
    contents.on('destroyed', destroyed)
    const state: DocumentState = {
      asked: new Set(),
      pending: false,
      logged: new Set(),
      stop: () => {
        documents.delete(contents.id)
        contents.off('did-navigate', reset)
        contents.off('destroyed', destroyed)
      },
    }
    documents.set(contents.id, state)
    return state
  }

  const logBlocked = (
    request: GateRequest,
    reason: LocalNetworkBlockReason,
    document: DocumentState | undefined,
  ) => {
    if (document === undefined) {
      if (loggedOutsideTabs) return
      loggedOutsideTabs = true
    } else {
      if (document.logged.has(reason)) return
      document.logged.add(reason)
    }
    deps.log.info('blocked a local network request', {
      reason,
      url: urlForLog(request.url),
      resourceType: request.resourceType,
      initiator:
        request.initiatorOrigin === undefined ? undefined : originOf(request.initiatorOrigin),
    })
  }

  return {
    check(request, done) {
      const contents =
        request.webContents !== undefined && !request.webContents.isDestroyed()
          ? request.webContents
          : undefined
      const verdict = evaluateLocalNetworkRequest(
        {
          url: request.url,
          method: request.method,
          resourceType: request.resourceType,
          initiatorOrigin: request.initiatorOrigin,
          topUrl: contents?.getURL(),
        },
        (origin) => deps.decisions.decision(origin, 'local-network'),
        deps.spaceOf,
      )
      if (verdict.kind === 'allow') {
        done(false)
        return
      }
      const tab = contents === undefined ? undefined : deps.tabOf(contents.id)
      const document =
        contents === undefined || tab === undefined ? undefined : documentOf(contents)
      if (verdict.kind === 'block') {
        logBlocked(request, verdict.reason, document)
        done(true)
        return
      }
      if (disposed || tab === undefined || document === undefined) {
        logBlocked(request, 'no-tab', document)
        done(true)
        return
      }
      // One prompt per page load and origin; nothing gets through while one is showing.
      if (document.pending || document.asked.has(verdict.origin)) {
        done(true)
        return
      }
      document.asked.add(verdict.origin)
      document.pending = true
      waiting.add(done)
      const settle = (cancel: boolean) => {
        document.pending = false
        if (!waiting.delete(done)) return
        done(cancel)
      }
      tab.requestPermission(verdict.origin, LOCAL_NETWORK).then(
        (answer) => {
          if (answer === 'busy') {
            // Another prompt (geolocation, …) was showing: this origin was never asked, so a
            // later request may ask once that one is answered.
            document.asked.delete(verdict.origin)
            settle(true)
            return
          }
          if (answer !== 'dismissed') {
            deps.decisions
              .remember(verdict.origin, LOCAL_NETWORK, answer)
              .catch((error: unknown) => {
                deps.log.error('a local network decision was not stored', { answer, error })
              })
          }
          settle(answer !== 'allow')
        },
        (error: unknown) => {
          deps.log.error('local network prompt failed', { error })
          settle(true)
        },
      )
    },

    dispose() {
      disposed = true
      for (const done of waiting) done(true)
      waiting.clear()
      for (const state of [...documents.values()]) state.stop()
    },
  }
}
