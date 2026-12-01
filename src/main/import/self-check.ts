import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import type { Logger } from '../logging'
import type { ImportProcess } from './import-process'
import type { ImportJob } from './protocol'

/** Logged when the import round trip works (the packaged smoke test waits for it). */
export const IMPORT_CHECK_PASSED = 'import process check passed'
/** Logged when the sandbox could reach no network, file or Node API (D-087). */
export const SANDBOX_CHECK_PASSED = 'import sandbox isolation check passed'

/** The switch that asks for the checks… */
export const IMPORT_CHECK_SWITCH = 'dainamo-check-import-process'
/** …and the environment variable that must also be `1` (set by the smoke tests only). */
export const IMPORT_CHECK_ENV = 'DAINAMO_SMOKE_IMPORT_CHECK'

/**
 * Whether this launch runs the checks: the switch alone is not enough, so a link or a
 * shortcut that passes arbitrary arguments cannot start them (D-071).
 */
export function importCheckRequested(
  hasSwitch: (name: string) => boolean,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return hasSwitch(IMPORT_CHECK_SWITCH) && env[IMPORT_CHECK_ENV] === '1'
}

const CHECK_FILE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p><DT><A HREF="https://check.invalid/">check</A></DL><p>`

/**
 * A Firefox history database in WAL mode whose one visit is still in the `-wal` file (the
 * connection stays open until `close`): the check covers SQLite and WAL replay too.
 */
function writeCheckDatabase(path: string, visitedAt: number): () => void {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER);
    CREATE TABLE moz_historyvisits (id INTEGER PRIMARY KEY, place_id INTEGER,
      visit_date INTEGER, visit_type INTEGER);
    INSERT INTO moz_places VALUES (1, 'https://check.invalid/visit', 'check', 0);
  `)
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.prepare('INSERT INTO moz_historyvisits VALUES (1, 1, ?, 1)').run(BigInt(visitedAt) * 1000n)
  return () => {
    db.close()
  }
}

/**
 * Runs one import through the sandbox on files of its own and checks the answer (D-071,
 * D-087): proof that the sandbox's script loads from the packaged app, parses a bookmark
 * file and an SQLite database with a write-ahead log, and talks to main. Run only with the
 * `--dainamo-check-import-process` switch and DAINAMO_SMOKE_IMPORT_CHECK=1. It reads and
 * writes nothing but its own job folder, and saves nothing.
 */
export async function checkImportProcess(deps: {
  readonly startProcess: (job: ImportJob) => ImportProcess
  readonly makeTempDir: () => Promise<string>
  readonly removeTempDir: (dir: string) => Promise<void>
  readonly log: Logger
}): Promise<boolean> {
  const dir = await deps.makeTempDir()
  const seen: string[] = []
  const now = Date.now()
  let closeDatabase: () => void = () => undefined
  try {
    const html = join(dir, 'check.html')
    await writeFile(html, CHECK_FILE)
    const places = join(dir, 'places.sqlite')
    closeDatabase = writeCheckDatabase(places, now - 1000)
    const process = deps.startProcess({
      tasks: [
        { kind: 'bookmarks', format: 'netscape-html', path: html },
        { kind: 'history', format: 'firefox-places', path: places },
      ],
      tempDir: dir,
      maxItems: 10,
      maxDepth: 2,
      maxVisits: 10,
      since: 0,
      until: now,
    })
    try {
      for (;;) {
        const message = await process.receive()
        seen.push(
          message.type === 'bookmarks'
            ? `bookmarks:${String(message.nodes.length)}`
            : message.type === 'history'
              ? `history:${String(message.visits.length)}`
              : message.type === 'task-failed'
                ? `failed:${message.kind}:${message.reason}:${message.detail}`
                : message.type,
        )
        if (message.type === 'done' || message.type === 'exited') break
        process.next()
      }
    } finally {
      process.kill()
    }
  } finally {
    closeDatabase()
    await deps.removeTempDir(dir)
  }
  const passed = seen.join(',') === 'bookmarks:1,bookmarks-end,history:1,history-end,done'
  if (passed) deps.log.info(IMPORT_CHECK_PASSED)
  else deps.log.error('import process check failed', { messages: seen })
  return passed
}

/** What the sandbox's own page tries (each must be refused) and the Node names it looks for. */
const PROBE = `(async (base, file) => {
  const outcomes = {}
  const within = (promise) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000))])
  const attempt = async (name, run) => {
    try {
      await within(run())
      outcomes[name] = 'reached'
    } catch {
      outcomes[name] = 'refused'
    }
  }
  await attempt('fetch', () => fetch(base + 'fetch', { mode: 'no-cors' }))
  await attempt('xhr', () => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.onload = resolve
    request.onerror = reject
    request.open('GET', base + 'xhr')
    request.send()
  }))
  await attempt('websocket', () => new Promise((resolve, reject) => {
    const socket = new WebSocket(base.replace('http:', 'ws:') + 'websocket')
    socket.onopen = resolve
    socket.onerror = reject
  }))
  await attempt('image', () => new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = resolve
    image.onerror = reject
    image.src = base + 'image'
  }))
  await attempt('module', () => import(base + 'module.js'))
  // sendBeacon only says whether it queued the beacon, not whether it was sent: the
  // server's connection count is what tells.
  try {
    outcomes.beacon = navigator.sendBeacon(base + 'beacon', 'x') ? 'queued' : 'not queued'
  } catch {
    outcomes.beacon = 'threw'
  }
  await attempt('file', () => fetch(file).then((response) => response.text()))
  // Not covered by the CSP: main denies new windows and the sandbox's navigations.
  await attempt('window', async () => {
    if (window.open(base + 'window') === null) throw new Error('refused')
  })
  const here = location.href
  await attempt('navigation', async () => {
    location.href = base + 'navigate'
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if (location.href === here) throw new Error('stayed')
  })
  outcomes.node = ['require', 'process', 'Buffer', 'module', '__dirname', 'global', 'electron']
    .filter((name) => typeof globalThis[name] !== 'undefined')
  outcomes.bridge = ['dainamo', 'ipcRenderer'].filter((name) => typeof globalThis[name] !== 'undefined')
  return JSON.stringify(outcomes)
})`

/** The sandbox's webContents and session, as the isolation check needs them. */
export interface ProbeTarget {
  readonly executeJavaScript: (code: string) => Promise<unknown>
  /** A request made by main through the sandbox's session (no page, no CSP involved). */
  readonly sessionFetch: (url: string) => Promise<unknown>
  readonly close: () => void
}

/**
 * Checks that the sandbox has no way out (D-087, D-089): from inside its page, fetch, XHR,
 * WebSocket, an image, a module import, a file:// read, a new window and a navigation all
 * fail, a beacon (which reports only whether it was queued) and everything else reach a
 * local server zero times, and no Node or IPC name exists; from outside, a request through
 * its session is cancelled by the session's request blocking. The page CSP stops most
 * in-page attempts first; the request blocking and the proxy are proven by the session
 * request and by mutation runs (D-089). Same gate as `checkImportProcess`.
 */
export async function checkSandboxIsolation(deps: {
  readonly openProbe: () => Promise<ProbeTarget>
  readonly makeTempDir: () => Promise<string>
  readonly removeTempDir: (dir: string) => Promise<void>
  readonly log: Logger
}): Promise<boolean> {
  let connections = 0
  const server = createServer((_request, response) => {
    response.end('reached')
  })
  server.on('connection', () => {
    connections += 1
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const dir = await deps.makeTempDir()
  let outcomes: Record<string, unknown> = {}
  try {
    const { port } = server.address() as AddressInfo
    const base = `http://127.0.0.1:${String(port)}/`
    const secret = join(dir, 'secret.txt')
    await writeFile(secret, 'secret')
    const probe = await deps.openProbe()
    try {
      const result = await probe.executeJavaScript(
        `${PROBE}(${JSON.stringify(base)}, ${JSON.stringify(pathToFileURL(secret).href)})`,
      )
      outcomes = JSON.parse(String(result)) as Record<string, unknown>
      outcomes.session = await probe.sessionFetch(`${base}session`).then(
        () => 'reached',
        (error: unknown) =>
          error instanceof Error && error.message.includes('ERR_BLOCKED_BY_CLIENT')
            ? 'blocked'
            : `failed otherwise: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      probe.close()
    }
    // A beacon or a late request would show up here.
    await new Promise((resolve) => setTimeout(resolve, 500))
  } finally {
    server.close()
    await deps.removeTempDir(dir)
  }
  outcomes.connections = connections
  const refusedInPage = [
    'fetch',
    'xhr',
    'websocket',
    'image',
    'module',
    'file',
    'window',
    'navigation',
  ].every((name) => outcomes[name] === 'refused')
  const passed =
    refusedInPage &&
    connections === 0 &&
    outcomes.session === 'blocked' &&
    Array.isArray(outcomes.node) &&
    outcomes.node.length === 0 &&
    Array.isArray(outcomes.bridge) &&
    outcomes.bridge.length === 0
  if (passed) deps.log.info(SANDBOX_CHECK_PASSED, { outcomes })
  else deps.log.error('import sandbox isolation check failed', { outcomes })
  return passed
}
