import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from '../logging'
import type { ImportProcess } from './import-process'
import type { ImportJob } from './protocol'

/** Logged when the import process round trip works (the packaged smoke test waits for it). */
export const IMPORT_CHECK_PASSED = 'import process check passed'

/** The switch that asks for the check… */
export const IMPORT_CHECK_SWITCH = 'dainamo-check-import-process'
/** …and the environment variable that must also be `1` (set by the smoke test only). */
export const IMPORT_CHECK_ENV = 'DAINAMO_SMOKE_IMPORT_CHECK'

/**
 * Whether this launch runs the check: the switch alone is not enough, so a link or a
 * shortcut that passes arbitrary arguments cannot start the import process (D-071).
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
 * Starts the import process on a one-bookmark file of its own and checks the answer (D-071):
 * proof that the process's bundle loads from the packaged app and talks to main. Run only
 * with the `--dainamo-check-import-process` switch and DAINAMO_SMOKE_IMPORT_CHECK=1
 * (scripts/smoke-packaged.ts). It reads
 * and writes nothing but its own job folder, and saves nothing.
 */
export async function checkImportProcess(deps: {
  readonly startProcess: (job: ImportJob) => ImportProcess
  readonly makeTempDir: () => Promise<string>
  readonly removeTempDir: (dir: string) => Promise<void>
  readonly log: Logger
}): Promise<boolean> {
  const dir = await deps.makeTempDir()
  const seen: string[] = []
  try {
    const path = join(dir, 'check.html')
    await writeFile(path, CHECK_FILE)
    const process = deps.startProcess({
      tasks: [{ kind: 'bookmarks', format: 'netscape-html', path }],
      tempDir: dir,
      maxItems: 10,
      maxDepth: 2,
      maxVisits: 1,
      since: 0,
      until: Date.now(),
    })
    try {
      for (;;) {
        const message = await process.receive()
        seen.push(
          message.type === 'bookmarks' ? `bookmarks:${String(message.nodes.length)}` : message.type,
        )
        if (message.type === 'done' || message.type === 'exited') break
        process.next()
      }
    } finally {
      process.kill()
    }
  } finally {
    await deps.removeTempDir(dir)
  }
  const passed = seen.join(',') === 'bookmarks:1,bookmarks-end,done'
  if (passed) deps.log.info(IMPORT_CHECK_PASSED)
  else deps.log.error('import process check failed', { messages: seen })
  return passed
}
