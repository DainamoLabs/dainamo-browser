import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import {
  MessageChannelMain,
  session,
  WebContentsView,
  type MessagePortMain,
  type Session,
  type WebContents,
} from 'electron'
import { IMPORT_SANDBOX_PORT_CHANNEL } from '@shared/import'
import { INTERNAL_SCHEME } from '@shared/internal-url'
import type { ContentsRole } from '../app/contents-registry'
import type { Logger } from '../logging'
import { secureWebPreferences } from '../security/web-preferences'
import type { SandboxLike } from './import-process'
import { onceUntilFailure } from './once-until-failure'
import type { ToSandbox } from './protocol'

/**
 * The import sandbox (D-087): a hidden WebContentsView, OS-sandboxed like every renderer,
 * that parses import files from bytes main hands it over a MessagePort. Its session is its
 * own, in memory, and serves exactly two resources (its page and its script); every other
 * request it makes is cancelled, it gets no permission, and its proxy points nowhere.
 */

/** In memory (no `persist:`): nothing it does is stored. */
export const IMPORT_SANDBOX_PARTITION = 'dainamo-import-sandbox'
export const IMPORT_SANDBOX_HOST = 'import-sandbox'
export const IMPORT_SANDBOX_URL = `${INTERNAL_SCHEME}://${IMPORT_SANDBOX_HOST}/`
const SCRIPT_URL = `${IMPORT_SANDBOX_URL}import-sandbox.js`

/**
 * Its page runs one script of its own and compiles SQLite's WebAssembly; it may connect,
 * frame, submit, embed or load nothing (and the session cancels any request anyway).
 */
export const IMPORT_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ')

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Dainamo Import</title><script type="module" src="/import-sandbox.js"></script></head><body></body></html>`

const HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': IMPORT_SANDBOX_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

/**
 * Where the session's proxy points: a closed local port. Requests the session's request
 * blocking does not see (connection preconnects, WebRTC through the proxy) go nowhere.
 */
export const IMPORT_SANDBOX_PROXY = 'http://127.0.0.1:9'

/** The only requests the sandbox may make: its page and its script, served by main. */
export function sandboxRequestAllowed(url: string): boolean {
  return url === IMPORT_SANDBOX_URL || url === SCRIPT_URL
}

/** Requests blocked per sandbox webContents (-1: made by main through the session). */
const blocked = new Map<number, number>()

/** How many requests the sandbox `contentsId` made that were blocked; forgets them. */
function takeBlockedCount(contentsId: number): number {
  const count = blocked.get(contentsId) ?? 0
  blocked.delete(contentsId)
  return count
}

let configure: (() => Promise<Session>) | null = null

/**
 * The sandbox's session, set up once per run of the app (sessions live until it quits); a
 * setup that failed is tried again by the next import.
 */
export function importSandboxSession(scriptPath: string, log: Logger): Promise<Session> {
  configure ??= onceUntilFailure(() => setUpSession(scriptPath, log))
  return configure()
}

async function setUpSession(scriptPath: string, log: Logger): Promise<Session> {
  const target = session.fromPartition(IMPORT_SANDBOX_PARTITION)
  // Every request but the two below is cancelled before it leaves the browser process,
  // whatever the page (or a compromised renderer) does: fetch, XHR, WebSocket, images,
  // file:// URLs, navigations. The first one per sandbox is logged; the count at its exit.
  target.webRequest.onBeforeRequest((details, callback) => {
    const allowed = sandboxRequestAllowed(details.url)
    if (!allowed) {
      const id = details.webContentsId ?? -1
      const count = (blocked.get(id) ?? 0) + 1
      blocked.set(id, count)
      if (count === 1)
        log.info('blocked a request from the import sandbox', {
          scheme: schemeOf(details.url),
        })
    }
    callback({ cancel: !allowed })
  })
  // After a failed setup, the handler of the earlier try is replaced.
  if (target.protocol.isProtocolHandled(INTERNAL_SCHEME)) target.protocol.unhandle(INTERNAL_SCHEME)
  target.protocol.handle(INTERNAL_SCHEME, async (request) => {
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    if (request.url === IMPORT_SANDBOX_URL)
      return new Response(PAGE, { headers: { ...HEADERS, 'Content-Type': 'text/html' } })
    if (request.url === SCRIPT_URL) {
      try {
        return new Response(new Uint8Array(await readFile(scriptPath)), {
          headers: { ...HEADERS, 'Content-Type': 'text/javascript' },
        })
      } catch (error) {
        log.error('could not read the import sandbox script', { error })
        return new Response(null, { status: 500 })
      }
    }
    return new Response(null, { status: 404 })
  })
  target.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })
  target.setPermissionCheckHandler(() => false)
  target.setDevicePermissionHandler(() => false)
  target.on('will-download', (event) => {
    event.preventDefault()
  })
  target.setSpellCheckerEnabled(false)
  await target.setProxy({
    mode: 'fixed_servers',
    proxyRules: IMPORT_SANDBOX_PROXY,
    // Loopback addresses go through the proxy too (they bypass it by default).
    proxyBypassRules: '<-loopback>',
  })
  return target
}

const schemeOf = (url: string) => url.slice(0, Math.max(0, url.indexOf(':'))).slice(0, 20)

export interface SandboxViewDeps {
  /** The sandbox's bundle (`out/main/chunks/import-sandbox-<hash>.js`). */
  readonly scriptPath: string
  /** The sandbox's preload: it only hands the page its port. */
  readonly preloadPath: string
  readonly register: (contents: WebContents, role: ContentsRole) => void
  readonly log: Logger
}

/** An open sandbox, as the import host uses it, plus its webContents (for the check). */
export interface SandboxView extends SandboxLike {
  readonly contents: WebContents
}

/**
 * Opens one import sandbox: a new renderer process (its session is used by nothing else)
 * that is closed on `kill`, when its port closes, or when it crashes or fails to load.
 */
export function openImportSandbox(deps: SandboxViewDeps): SandboxView {
  const { log } = deps
  const events = new EventEmitter()
  const view = new WebContentsView({
    webPreferences: secureWebPreferences({
      preload: deps.preloadPath,
      partition: IMPORT_SANDBOX_PARTITION,
    }),
  })
  const contents = view.webContents
  const contentsId = contents.id
  deps.register(contents, 'import-sandbox')
  // No WebRTC traffic outside the (dead) proxy, and nothing it could play is heard.
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.setAudioMuted(true)
  let port: MessagePortMain | null = null
  let gone = false

  const exit = (reason: string) => {
    if (gone) return
    gone = true
    port?.close()
    port = null
    // Through `view`: this closure keeps the view alive while the sandbox is in use. A
    // WebContentsView in no window that nothing references is garbage-collected, and its
    // webContents destroyed with it, midway through a long import.
    if (!view.webContents.isDestroyed()) view.webContents.close()
    const count = takeBlockedCount(contentsId)
    if (count > 0) log.info('the import sandbox made requests that were blocked', { count })
    events.emit('exit', reason)
  }

  contents.once('did-finish-load', () => {
    if (gone) return
    const channel = new MessageChannelMain()
    port = channel.port1
    channel.port1.on('message', (event) => {
      if (!gone) events.emit('message', event.data)
    })
    channel.port1.on('close', () => {
      exit('port closed')
    })
    channel.port1.start()
    contents.postMessage(IMPORT_SANDBOX_PORT_CHANNEL, null, [channel.port2])
    events.emit('spawn')
  })
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    // Closing the sandbox while its page loads aborts the load: not a failure.
    if (!isMainFrame || gone) return
    log.error('the import sandbox page did not load', { code })
    exit('load failed')
  })
  contents.on('render-process-gone', (_event, details) => {
    exit(details.reason)
  })
  contents.once('destroyed', () => {
    exit('destroyed')
  })

  // A renderer that hangs (a parser stuck in a loop) answers nothing: stop it rather than
  // wait for the idle timeout.
  contents.on('unresponsive', () => {
    if (gone) return
    log.warn('the import sandbox stopped responding; closing it')
    exit('unresponsive')
  })

  importSandboxSession(deps.scriptPath, log)
    .then(async () => {
      // Cancelled while the session was set up.
      if (gone) return
      await contents.loadURL(IMPORT_SANDBOX_URL)
    })
    .catch((error: unknown) => {
      // Closed while loading (cancel, quit): the aborted load is expected.
      if (gone) return
      log.error('could not start the import sandbox', { error })
      exit('start failed')
    })

  const sandbox: SandboxView = {
    contents,
    postMessage(message: ToSandbox) {
      port?.postMessage(message)
    },
    kill() {
      exit('killed')
    },
    on(event: 'message' | 'exit' | 'spawn', listener: (value: never) => void) {
      events.on(event, listener as (value: unknown) => void)
      return sandbox
    },
  }
  return sandbox
}
