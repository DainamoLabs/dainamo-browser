import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IMPORT_BOOKMARK_CHUNK, IMPORT_VISIT_CHUNK } from '@shared/import'
import { testLogger } from '../../storage/testing'
import type { ImportJob, ResultMessage, FromSandbox } from '../protocol'
import { inMemoryImport } from '../sandbox-testing'
import { encodeBplist, safariFolder, safariLeaf } from './bplist-testing'
import { writeChromeHistory, writeFirefoxPlaces } from './fixtures-testing'
import { serveImportPort, type PortLike } from './port-session'
import { runImportJob } from './run-job'

let dir: string
let temp: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dainamo-job-'))
  temp = join(dir, 'job')
  await mkdir(temp)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const NOW = Date.UTC(2026, 11, 1, 12)
const DAY = 24 * 60 * 60 * 1000

const job = (tasks: ImportJob['tasks'], overrides: Partial<ImportJob> = {}): ImportJob => ({
  tasks,
  tempDir: temp,
  maxItems: 100_000,
  maxDepth: 18,
  maxVisits: 250_000,
  since: NOW - 90 * DAY,
  until: NOW,
  ...overrides,
})

/**
 * Runs a job through main's host and file reading and the sandbox's code (D-087) and
 * returns what the sandbox sent (main checks each message against the protocol). `sent`
 * collects every message the sandbox posted, `read` requests included.
 */
const run = async (value: ImportJob, sent: FromSandbox[] = []) => {
  const spy = (port: PortLike): PortLike => ({
    get onmessage() {
      return port.onmessage
    },
    set onmessage(listener) {
      port.onmessage = listener
    },
    postMessage(message) {
      sent.push(message)
      port.postMessage(message)
    },
    close: () => {
      port.close()
    },
  })
  const process = inMemoryImport(value, testLogger(), {
    serve: (port) => {
      serveImportPort(spy(port))
    },
  })
  const messages: (ResultMessage | { type: 'exited' })[] = []
  try {
    for (;;) {
      const message = await process.receive()
      messages.push(message)
      if (message.type === 'done' || message.type === 'exited') break
      process.next()
    }
  } finally {
    process.kill()
  }
  return messages
}

describe('runImportJob in the import sandbox (D-071, D-087)', () => {
  it('sends a bookmark file as pre-order nodes in chunks, then the counts', async () => {
    const rows = Array.from(
      { length: IMPORT_BOOKMARK_CHUNK + 10 },
      (_, index) => `<DT><A HREF="https://e${String(index)}.example/">${String(index)}</A>`,
    )
    const path = join(dir, 'bookmarks.html')
    await writeFile(
      path,
      `<DL><p><DT><H3>Folder</H3><DL><p>${rows.join('\n')}</DL><p><DT><A HREF="file:///x">x</A></DL>`,
    )
    const messages = await run(job([{ kind: 'bookmarks', format: 'netscape-html', path }]))
    expect(messages.map((message) => message.type)).toEqual([
      'bookmarks',
      'bookmarks',
      'bookmarks-end',
      'done',
    ])
    const nodes = messages.flatMap((message) => (message.type === 'bookmarks' ? message.nodes : []))
    expect(nodes).toHaveLength(IMPORT_BOOKMARK_CHUNK + 11)
    expect(nodes[0]).toEqual({ id: 1, parent: 0, title: 'Folder' })
    expect(nodes[1]).toEqual({ id: 2, parent: 1, title: '0', url: 'https://e0.example/' })
    expect(messages[2]).toEqual({ type: 'bookmarks-end', invalid: 1, truncated: false })
  })

  it("reads Safari's plist and Chrome's JSON", async () => {
    const plist = join(dir, 'Bookmarks.plist')
    await writeFile(
      plist,
      encodeBplist({
        Children: [safariFolder('BookmarksBar', [safariLeaf('https://s.example/', 'S')])],
      }),
    )
    const json = join(dir, 'Bookmarks')
    await writeFile(
      json,
      JSON.stringify({
        roots: {
          bookmark_bar: { children: [{ type: 'url', name: 'C', url: 'https://c.example/' }] },
        },
      }),
    )
    const messages = await run(
      job([
        { kind: 'bookmarks', format: 'safari-plist', path: plist },
        { kind: 'bookmarks', format: 'chrome-json', path: json },
      ]),
    )
    const nodes = messages.flatMap((message) => (message.type === 'bookmarks' ? message.nodes : []))
    expect(nodes.map((node) => node.url ?? node.title)).toEqual([
      'Favorites',
      'https://s.example/',
      'Bookmarks bar',
      'https://c.example/',
    ])
  })

  it('sends visits in chunks, newest first, and stops at the visit limit', async () => {
    const path = join(dir, 'History')
    writeChromeHistory(
      path,
      Array.from({ length: IMPORT_VISIT_CHUNK + 5 }, (_, index) => ({
        url: index === 0 ? 'chrome://settings/' : `https://e${String(index)}.example/`,
        title: `T‮${String(index)}`,
        at: NOW - index * 1000,
      })),
    )
    const messages = await run(
      job([{ kind: 'history', format: 'chrome-history', path }], {
        maxVisits: IMPORT_VISIT_CHUNK + 3,
      }),
    )
    expect(messages.map((message) => message.type)).toEqual([
      'history',
      'history',
      'history-end',
      'done',
    ])
    const sent = messages.flatMap((message) => (message.type === 'history' ? message.visits : []))
    expect(sent).toHaveLength(IMPORT_VISIT_CHUNK + 3)
    // Titles cleaned (bidi controls removed), URLs normalised, non-web pages counted.
    expect(sent[0]).toEqual({
      url: 'https://e1.example/',
      title: 'T1',
      visitedAt: NOW - 1000,
      typed: false,
    })
    expect(messages[2]).toEqual({ type: 'history-end', invalid: 1, truncated: true })
  })

  it('sends at most maxVisits visits when all are valid', async () => {
    const path = join(dir, 'History')
    writeChromeHistory(
      path,
      Array.from({ length: 12 }, (_, index) => ({
        url: `https://e${String(index)}.example/`,
        title: '',
        at: NOW - index * 1000,
      })),
    )
    const messages = await run(
      job([{ kind: 'history', format: 'chrome-history', path }], { maxVisits: 10 }),
    )
    const sent = messages.flatMap((message) => (message.type === 'history' ? message.visits : []))
    expect(sent.map((visit) => visit.url)).toEqual(
      Array.from({ length: 10 }, (_, index) => `https://e${String(index)}.example/`),
    )
    expect(messages.at(-2)).toEqual({ type: 'history-end', invalid: 0, truncated: true })
  })

  it('reads a Firefox database once for bookmarks and history and deletes the copy', async () => {
    const path = join(dir, 'places.sqlite')
    // Firefox still running: the visit is only in places.sqlite-wal.
    const close = writeFirefoxPlaces(
      path,
      {
        toolbar: [{ title: 'A', url: 'https://a.example/' }],
        visits: [{ url: 'https://a.example/', title: 'A', at: NOW - 5 }],
      },
      { wal: true },
    )
    const sent: FromSandbox[] = []
    try {
      const messages = await run(
        job([
          { kind: 'bookmarks', format: 'firefox-places', path },
          { kind: 'history', format: 'firefox-places', path },
        ]),
        sent,
      )
      expect(messages.map((message) => message.type)).toEqual([
        'bookmarks',
        'bookmarks-end',
        'history',
        'history-end',
        'done',
      ])
    } finally {
      close()
    }
    expect(sent.filter((message) => message.type === 'read')).toEqual([
      { type: 'read', source: 0, again: false },
    ])
    expect(await readdir(temp)).toEqual([])
  })

  it('reports a failed task and goes on with the next', async () => {
    const garbage = join(dir, 'Bookmarks.plist')
    await writeFile(garbage, 'bplist00 but not really')
    const history = join(dir, 'History')
    writeChromeHistory(history, [{ url: 'https://a.example/', title: 'A', at: NOW - 5 }])
    const messages = await run(
      job([
        { kind: 'bookmarks', format: 'safari-plist', path: garbage },
        { kind: 'history', format: 'chrome-history', path: history },
      ]),
    )
    expect(messages).toEqual([
      expect.objectContaining({ type: 'task-failed', kind: 'bookmarks', reason: 'invalid' }),
      expect.objectContaining({ type: 'history' }),
      { type: 'history-end', invalid: 0, truncated: false },
      { type: 'done' },
    ])
    // Main could not read the source: the sandbox reports main's reason.
    expect(
      await run(
        job([{ kind: 'history', format: 'safari-history', path: join(dir, 'missing.db') }]),
      ),
    ).toEqual([
      expect.objectContaining({ type: 'task-failed', kind: 'history', reason: 'not-found' }),
      { type: 'done' },
    ])
  })

  it('reports a database the sandbox has no memory for as no-memory, not too-large', async () => {
    const sent: unknown[] = []
    await runImportJob(
      {
        tasks: [{ kind: 'history', format: 'firefox-places', source: 0 }],
        maxItems: 10,
        maxDepth: 5,
        maxVisits: 10,
        since: 0,
        until: NOW,
      },
      {
        send: (message) => {
          sent.push(message)
          return Promise.resolve()
        },
        // Main announces a 3 GB database: more than WebAssembly's heap can hold.
        read: (_source, _again, sinkFor) => {
          sinkFor('database', 3 * 1024 ** 3)
          return Promise.resolve()
        },
      },
    )
    expect(sent).toEqual([
      expect.objectContaining({ type: 'task-failed', kind: 'history', reason: 'no-memory' }),
      { type: 'done' },
    ])
  })

  it('reports a database of the wrong browser as invalid', async () => {
    const path = join(dir, 'History')
    writeChromeHistory(path, [])
    const messages = await run(job([{ kind: 'history', format: 'firefox-places', path }]))
    expect(messages[0]).toMatchObject({ type: 'task-failed', reason: 'invalid' })
  })
})
