// Smoke test for the packaged app (dist/, built by `npm run dist:dir` or `npm run dist`).
// Run with `npm run test:packaged`.
//
// Playwright's `_electron` cannot drive a packaged build: it attaches through the Node
// inspector, which the EnableNodeCliInspectArguments fuse disables. So this launches the real
// binary as a user would, with a throwaway `--user-data-dir`, and reads only what the app
// writes anyway: its log file and its profile database. Nothing in the app exists for it.
//
// Three launches:
//   1. plain: the UI loads, the database reaches the latest schema, the app stays up, and
//      SIGTERM quits it cleanly (exit code 0, shutdown logged, no warnings or errors);
//   2. hostile environment: ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect and
//      ELECTRON_RENDERER_URL (the dev-server origin) are set, and the app must ignore all
//      four; a honoured dev-server URL would fail to load the UI. Flipping the RunAsNode or
//      inspect fuse back on makes this fail (checked). The NODE_OPTIONS probe does not tell
//      the fuse's state: Electron also drops most NODE_OPTIONS in packaged apps on its own,
//      so verify-package.ts reads that fuse from the binary instead;
//   3. --no-sandbox: the app must refuse to start (D-036) and never load its UI. On macOS it
//      shows an error dialog first, so the test kills it once the refusal is logged.
//
// Every launch passes --use-mock-keychain (a Chromium switch, used only here) so a rebuilt,
// differently signed app never stops on a macOS keychain prompt for its cookie key.
//
// Quitting: SIGTERM on macOS and Linux; on Windows, which has no such signal, `taskkill`
// without `/F`, which asks the app's windows to close (WM_CLOSE), so the app quits as when
// the user closes its last window. On Linux the plain launch also reads each renderer's
// /proc status: it must run under seccomp-bpf in a PID namespace of its own (Chromium's
// sandbox; Electron reports `sandboxed` on macOS and Windows only).
//
// By default the host's unpacked app in dist/ is tested; `--executable <path>` tests another
// copy of it instead, e.g. the one a deb, NSIS installer or dmg installed (CI does this).
//
// Linux login encryption (D-104): the plain run also checks that, with no keyring, the app
// refuses to save logins although `--password-store=gnome-libsecret` names one (Chromium then
// falls back to its fixed `v10` key). `--login-keyring` runs only the opposite check, for a
// session with an unlocked GNOME Keyring (CI starts one under dbus-run-session): logins are
// encrypted with the keyring's `v11` key.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify, parseArgs } from 'node:util'
import { findPackagedApps, hostAppLabel } from './packaging/packaged-apps.ts'

const root = join(import.meta.dirname, '..')
const STARTUP_TIMEOUT_MS = 30_000
const STAY_UP_MS = 5_000
const QUIT_TIMEOUT_MS = 15_000

interface LogEntry {
  readonly level: string
  readonly scope: string
  readonly message: string
  readonly context?: Readonly<Record<string, unknown>>
}

/** A log entry a run waits for; `context` values must match exactly. */
interface ExpectedLog {
  readonly scope: string
  readonly message: string
  readonly context?: Readonly<Record<string, string | boolean>>
}

interface Launch {
  readonly child: ChildProcess
  readonly profile: string
  output: string
  spawnError: Error | undefined
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

async function logEntries(profile: string): Promise<LogEntry[]> {
  let text: string
  try {
    text = await readFile(join(profile, 'logs', 'main.log'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const lines = text.split('\n')
  // The last line may still be being written; only complete lines are parsed.
  lines.pop()
  return lines.filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as LogEntry)
}

function launch(executable: string, profile: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(executable, [`--user-data-dir=${profile}`, '--use-mock-keychain', ...args], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const launched: Launch = {
    child,
    profile,
    output: '',
    spawnError: undefined,
    exit: new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        resolve({ code, signal })
      })
      // The executable could not be started at all: no 'exit' follows.
      child.once('error', (error) => {
        launched.spawnError = error
        resolve({ code: null, signal: null })
      })
    }),
  }
  const collect = (chunk: Buffer) => {
    launched.output += chunk.toString('utf8')
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  return launched
}

const hasExited = (launched: Launch) =>
  launched.child.exitCode !== null || launched.child.signalCode !== null

async function waitFor(what: string, launched: Launch, check: () => Promise<boolean>) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (launched.spawnError !== undefined)
      throw new Error(`the app could not be started: ${launched.spawnError.message}`)
    if (hasExited(launched)) throw new Error(`the app exited while waiting for ${what}`)
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

const hasLog =
  (profile: string, scope: string, message: string, context: ExpectedLog['context'] = {}) =>
  async () =>
    (await logEntries(profile)).some(
      (entry) =>
        entry.scope === scope &&
        entry.message === message &&
        Object.entries(context).every(([key, value]) => entry.context?.[key] === value),
    )

async function latestSchemaVersion(): Promise<number> {
  const files = await readdir(join(root, 'src', 'main', 'storage', 'migrations'))
  return files.filter((file) => /^\d{3}_.+\.sql$/.test(file)).length
}

function schemaVersion(profile: string): number {
  const db = new DatabaseSync(join(profile, 'profile', 'dainamo.db'), { readOnly: true })
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
    return row?.user_version ?? 0
  } finally {
    db.close()
  }
}

/** Starts the app, checks it came up and stays up, quits it with SIGTERM. */
async function run(
  name: string,
  executable: string,
  options: {
    args?: string[]
    env?: NodeJS.ProcessEnv
    afterStart?: (l: Launch) => string[]
    /** Linux: check each renderer's sandbox through /proc. */
    checkLinuxSandbox?: boolean
    /** Log entries the app must write before it is quit. */
    waitForLogs?: readonly ExpectedLog[]
  },
): Promise<string[]> {
  const profile = await mkdtemp(join(tmpdir(), 'dainamo-smoke-'))
  const failures: string[] = []
  const launched = launch(executable, profile, options.args ?? [], {
    ...process.env,
    ...options.env,
  })
  try {
    await waitFor(
      'the browser UI to load',
      launched,
      hasLog(profile, 'window', 'browser UI loaded'),
    )
    for (const { scope, message, context } of options.waitForLogs ?? []) {
      await waitFor(`"${message}"`, launched, hasLog(profile, scope, message, context))
    }
    const expected = await latestSchemaVersion()
    const version = schemaVersion(profile)
    if (version !== expected) failures.push(`profile schema is v${version}, expected v${expected}`)
    await sleep(STAY_UP_MS)
    if (hasExited(launched)) failures.push(`the app exited within ${STAY_UP_MS} ms of starting`)
    failures.push(...(options.afterStart?.(launched) ?? []))
    if (options.checkLinuxSandbox === true && process.platform === 'linux')
      failures.push(...(await linuxSandboxFindings(launched)))

    await requestQuit(launched)
    const exited = await Promise.race([launched.exit, sleep(QUIT_TIMEOUT_MS).then(() => null)])
    if (exited === null) failures.push(`the app did not quit within ${QUIT_TIMEOUT_MS} ms`)
    else if (exited.code !== 0) failures.push(`the app exited with ${JSON.stringify(exited)}`)

    const entries = await logEntries(profile)
    if (!entries.some((entry) => entry.scope === 'app' && entry.message === 'shutting down'))
      failures.push('the shutdown sequence was not logged')
    for (const entry of entries.filter((e) => e.level === 'warn' || e.level === 'error'))
      failures.push(`logged ${entry.level}: [${entry.scope}] ${entry.message}`)
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error))
  } finally {
    await stop(launched)
    await rm(profile, { recursive: true, force: true })
  }
  return report(name, failures, launched)
}

/**
 * Asks the app to quit the way the OS would. Windows has no SIGTERM (Node's kill() there
 * terminates the process at once), so `taskkill` without `/F` closes its windows instead.
 */
async function requestQuit(launched: Launch) {
  if (process.platform !== 'win32') {
    launched.child.kill('SIGTERM')
    return
  }
  const pid = launched.child.pid
  if (pid === undefined) throw new Error('the app has no process id')
  await promisify(execFile)('taskkill', ['/PID', String(pid)])
}

/** A `Name:\tvalue` line of /proc/<pid>/status. */
function statusField(status: string, name: string): string | undefined {
  return new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(status)?.[1]?.trim()
}

/** Reads a /proc file, or undefined when the process ended meanwhile. */
async function readProc(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // A process can exit between listing /proc and reading its files.
    if (code === 'ENOENT' || code === 'ESRCH') return undefined
    throw error
  }
}

/**
 * Linux: every renderer the app started (found through the process tree) must be confined
 * by seccomp-bpf (`Seccomp: 2`) and live in a PID namespace of its own (`NSpid` lists more
 * than one id), which both of Chromium's layer-1 sandboxes (user namespaces or the SUID
 * helper) set up. A renderer started without the sandbox has neither.
 */
async function linuxSandboxFindings(launched: Launch): Promise<string[]> {
  const appPid = launched.child.pid
  if (appPid === undefined) return ['the app has no process id']
  const parents = new Map<number, number>()
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue
    const stat = await readProc(`/proc/${name}/stat`)
    if (stat === undefined) continue
    // `pid (comm) state ppid …`; comm may contain spaces and parentheses.
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    parents.set(Number(name), ppid)
  }
  const descends = (pid: number): boolean => {
    for (let current = parents.get(pid); current !== undefined; current = parents.get(current)) {
      if (current === appPid) return true
      if (current <= 1) return false
    }
    return false
  }
  const findings: string[] = []
  let renderers = 0
  for (const pid of parents.keys()) {
    if (!descends(pid)) continue
    const cmdline = await readProc(`/proc/${pid}/cmdline`)
    // Chromium rewrites the process title of zygote children into one space-separated
    // string, so the switch is matched between NULs or spaces.
    if (cmdline === undefined || !/(^|[\s\0])--type=renderer([\s\0]|$)/.test(cmdline)) continue
    const status = await readProc(`/proc/${pid}/status`)
    if (status === undefined) continue
    renderers++
    const seccomp = statusField(status, 'Seccomp')
    if (seccomp !== '2') findings.push(`renderer ${pid} has Seccomp ${String(seccomp)}, not 2`)
    const ids = (statusField(status, 'NSpid') ?? '').split(/\s+/).filter((id) => id !== '')
    if (ids.length < 2) findings.push(`renderer ${pid} is not in a PID namespace of its own`)
  }
  if (renderers === 0) findings.push('found no renderer process to check the sandbox of')
  return findings
}

/** Kills the app if it is still running (after a failure, or a dialog that waits). */
async function stop(launched: Launch) {
  if (launched.spawnError === undefined && !hasExited(launched)) {
    launched.child.kill('SIGKILL')
    await launched.exit
  }
}

function report(name: string, failures: string[], launched: Launch): string[] {
  if (failures.length > 0) {
    console.error(`✗ ${name}\n${failures.map((f) => `  - ${f}`).join('\n')}`)
    console.error(`  app output:\n${launched.output.replace(/^/gm, '    | ')}`)
  } else {
    console.log(`✓ ${name}`)
  }
  return failures
}

/** Starts the app with --no-sandbox: it must log its refusal and never load the UI. */
async function refusesNoSandbox(executable: string): Promise<string[]> {
  const name = 'refuses to run with --no-sandbox'
  const profile = await mkdtemp(join(tmpdir(), 'dainamo-smoke-'))
  const failures: string[] = []
  const launched = launch(executable, profile, ['--no-sandbox'], process.env)
  try {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    while (!launched.output.includes('refusing to start with the sandbox disabled')) {
      if (launched.spawnError !== undefined || hasExited(launched) || Date.now() > deadline) {
        failures.push('the app did not log that it refuses to start')
        break
      }
      await sleep(100)
    }
    // Give a wrongly started app time to load its UI before checking it did not.
    await sleep(2_000)
    if (await hasLog(profile, 'window', 'browser UI loaded')())
      failures.push('the browser UI loaded without the sandbox')
    if (hasExited(launched) && launched.child.exitCode === 0)
      failures.push('the app exited with code 0')
  } finally {
    await stop(launched)
    await rm(profile, { recursive: true, force: true })
  }
  return report(name, failures, launched)
}

const { values: cli } = parseArgs({
  options: { executable: { type: 'string' }, 'login-keyring': { type: 'boolean' } },
})

async function hostApp(): Promise<string> {
  const label = hostAppLabel(process.platform, process.arch)
  const { productName } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
    productName: string
  }
  const app = (await findPackagedApps(join(root, 'dist'), productName)).find(
    (candidate) => candidate.label === label,
  )
  if (app === undefined || !existsSync(app.executable)) {
    console.error(
      `No packaged app for this host in dist/${String(label)}. Run \`npm run dist:dir\`.`,
    )
    process.exit(1)
  }
  return app.executable
}

const executable = cli.executable ?? (await hostApp())
if (!existsSync(executable)) {
  console.error(`No app at ${executable}.`)
  process.exit(1)
}
console.log(`Smoke-testing ${executable}`)

/**
 * The Linux login-encryption check (D-104): the app encrypts a probe value at startup and logs
 * what Chromium's encryptor used. `keyring`: whether this session has an unlocked keyring.
 */
function loginEncryptionCheck(keyring: boolean): Promise<string[]> {
  return run(
    keyring
      ? 'encrypts logins with the unlocked keyring (Linux)'
      : 'refuses to save logins without a keyring, even when one is named (Linux)',
    executable,
    {
      args: ['--dainamo-check-login-encryption', '--password-store=gnome-libsecret'],
      env: { DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK: '1' },
      waitForLogs: [
        {
          scope: 'passwords',
          message: 'login encryption checked',
          context: keyring
            ? { available: true, backend: 'gnome_libsecret', encryptionTag: 'v11' }
            : {
                available: false,
                reason: 'no-keyring',
                backend: 'gnome_libsecret',
                encryptionTag: 'v10',
              },
        },
      ],
    },
  )
}

if (cli['login-keyring'] === true) {
  if (process.platform !== 'linux') {
    console.error('--login-keyring is for Linux.')
    process.exit(1)
  }
  const keyringFailures = await loginEncryptionCheck(true)
  if (keyringFailures.length > 0) process.exit(1)
  console.log('Login encryption check with a keyring passed.')
  process.exit(0)
}

const failures = await run('starts, stays up and quits cleanly', executable, {
  checkLinuxSandbox: true,
})

if (process.platform === 'linux') failures.push(...(await loginEncryptionCheck(false)))

// The ad and tracker blocker's engine (D-095) is built from the bundled lists at build time
// and loaded from the archive; the e2e tests' rule and list overrides (D-099) are ignored by
// a packaged app.
failures.push(
  ...(await run('loads the bundled filter engine, ignoring test overrides', executable, {
    env: {
      DAINAMO_E2E_FILTER_RULES: '||example.com^',
      DAINAMO_E2E_FILTER_LIST_URLS:
        'easylist=http://127.0.0.1:9/easylist.txt,easyprivacy=http://127.0.0.1:9/easyprivacy.txt',
    },
    waitForLogs: [
      { scope: 'adblock', message: 'filter engine loaded', context: { source: 'bundled' } },
    ],
  })),
)

// The password manager (D17) encrypts with the OS (safeStorage) and re-authenticates with the
// OS in a packaged app: the e2e substitutes (D-109) are ignored. Nothing touches the keychain
// at startup, so this needs no unlocked keychain.
failures.push(
  ...(await run('uses the OS encryption for passwords, ignoring test substitutes', executable, {
    env: {
      DAINAMO_E2E_FAKE_SAFE_STORAGE: '1',
      DAINAMO_E2E_REAUTH: 'allow',
      // Model providers' keys use the same cipher; cloud providers keep their real addresses
      // (D-114): the e2e fixture endpoints are ignored.
      DAINAMO_E2E_AI_ENDPOINTS: 'openai=http://127.0.0.1:9/v1',
    },
    waitForLogs: [
      {
        scope: 'passwords',
        message: 'password manager ready',
        context: { encryption: 'os', testSubstitutes: false },
      },
      {
        scope: 'ai',
        message: 'model connections ready',
        context: { encryption: 'os', testEndpoints: false },
      },
    ],
  })),
)

// The chat (P2-2) talks to the models the user set up: the e2e tests' fake models (D-119)
// and research budget (D-149) are ignored by a packaged app.
failures.push(
  ...(await run('ignores the fake chat models of the e2e tests', executable, {
    env: { DAINAMO_E2E_FAKE_MODELS: 'local', DAINAMO_E2E_RESEARCH_BUDGET: '300' },
    waitForLogs: [
      {
        scope: 'chat',
        message: 'chat ready',
        context: { fakeModels: false, researchBudget: false },
      },
    ],
  })),
)

// Screen sharing (D18) offers the real screens and windows: the e2e tests' fake sources
// (D-159) are ignored by a packaged app.
failures.push(
  ...(await run('ignores the fake screen sources of the e2e tests', executable, {
    env: { DAINAMO_E2E_SCREEN_SOURCES: 'fake' },
    waitForLogs: [
      { scope: 'screen-share', message: 'screen sharing ready', context: { testSources: false } },
    ],
  })),
)

// The import sandbox (D-071, D-087) is a hidden renderer running a separate bundle main
// serves from the archive: it must load from the packaged app, parse a bookmark file and an
// SQLite database with a write-ahead log, and answer main; and from inside it, fetch, XHR,
// WebSocket, images, module imports, beacons and file:// reads must all fail, with no Node
// API in sight (the switch with the environment variable runs both checks on files of the
// app's own; the switch alone does nothing).
failures.push(
  ...(await run(
    'imports through the OS-sandboxed import renderer of the packaged app',
    executable,
    {
      args: ['--dainamo-check-import-process'],
      env: { DAINAMO_SMOKE_IMPORT_CHECK: '1' },
      waitForLogs: [
        { scope: 'import', message: 'import process check passed' },
        { scope: 'import', message: 'import sandbox isolation check passed' },
      ],
    },
  )),
)

// A file NODE_OPTIONS would load into the main process if the fuse allowed it.
const probeDir = await mkdtemp(join(tmpdir(), 'dainamo-smoke-probe-'))
try {
  const injected = join(probeDir, 'injected')
  const preload = join(probeDir, 'inject.cjs')
  await writeFile(preload, `require('node:fs').writeFileSync(${JSON.stringify(injected)}, 'x')\n`)
  failures.push(
    ...(await run(
      'ignores ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect and a dev server',
      executable,
      {
        args: ['--inspect=127.0.0.1:0'],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          NODE_OPTIONS: `--require ${preload}`,
          // Nothing listens there: the UI would never load from it.
          ELECTRON_RENDERER_URL: 'http://127.0.0.1:9/',
        },
        afterStart: (launched) => [
          ...(existsSync(injected) ? ['NODE_OPTIONS --require ran code in the app'] : []),
          ...(/Debugger listening/i.test(launched.output) ? ['--inspect opened a debugger'] : []),
        ],
      },
    )),
  )
} finally {
  await rm(probeDir, { recursive: true, force: true })
}

failures.push(...(await refusesNoSandbox(executable)))

if (failures.length > 0) process.exit(1)
console.log('Packaged smoke test passed.')
