import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { browserUi, launchApp, type LaunchedApp } from './support/launch'

// The import sandbox (D-087, D-089): the app's own self-check, as the packaged smoke test
// runs it. It imports a bookmark file and a Firefox database with a write-ahead log through
// the sandbox, then tries fetch, XHR, WebSocket, an image, a module import, a beacon, a
// file:// read, a new window and a navigation from inside the sandbox's page against a
// local server, looks for Node and IPC names, and makes a request through the sandbox's
// session from main. The CSP stops most in-page attempts first; the session request and
// the zero connection count are what show the request blocking and the proxy hold.

interface LogEntry {
  readonly level: string
  readonly scope: string
  readonly message: string
  readonly context?: { readonly outcomes?: Record<string, unknown> }
}

let launched: LaunchedApp

test.afterEach(async () => {
  await launched.close()
})

const entries = async (): Promise<LogEntry[]> => {
  let text: string
  try {
    text = await readFile(join(launched.userDataDir, 'logs', 'main.log'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const lines = text.split('\n')
  // The last line may still be being written.
  lines.pop()
  return lines.map((line) => JSON.parse(line) as LogEntry)
}

test('parses in a sandbox with no file system, network or Node access', async () => {
  launched = await launchApp({
    args: ['--dainamo-check-import-process'],
    env: { DAINAMO_SMOKE_IMPORT_CHECK: '1' },
  })
  await browserUi(launched.app)
  const done = async () =>
    (await entries()).filter(
      (entry) =>
        entry.scope === 'import' &&
        (entry.message.startsWith('import process check') ||
          entry.message.startsWith('import sandbox isolation check')),
    )
  await expect.poll(async () => (await done()).length, { timeout: 30_000 }).toBe(2)
  const [imported, isolated] = await done()
  expect(imported?.message).toBe('import process check passed')
  expect(isolated?.context?.outcomes).toEqual({
    fetch: 'refused',
    xhr: 'refused',
    websocket: 'refused',
    image: 'refused',
    module: 'refused',
    // sendBeacon says only whether it queued the beacon; the connection count decides.
    beacon: expect.stringMatching(/^(queued|not queued)$/),
    file: 'refused',
    window: 'refused',
    navigation: 'refused',
    node: [],
    bridge: [],
    session: 'blocked',
    connections: 0,
  })
  expect(isolated?.message).toBe('import sandbox isolation check passed')
  // Nothing is left of the sandbox once the checks end.
  expect(
    await launched.app.evaluate(
      ({ webContents }) =>
        webContents
          .getAllWebContents()
          .filter((contents) => contents.getURL().startsWith('dainamo://import-sandbox/')).length,
    ),
  ).toBe(0)
})

test('without the environment variable the switch does nothing', async () => {
  launched = await launchApp({ args: ['--dainamo-check-import-process'] })
  await browserUi(launched.app)
  await launched.app.close()
  expect(
    (await entries())
      .filter((entry) => entry.message.includes('check passed'))
      .map((e) => e.message),
  ).toEqual([])
})
