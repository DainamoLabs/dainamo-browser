// Builds the filter engine the app ships (D-095): the bundled lists in resources/filter-lists/
// are parsed at build time and written as out/main/adblock/engine.bin, so a first launch
// loads a ready engine (a few milliseconds) instead of parsing about 3.6 MB of rules in main.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import {
  buildEngine,
  currentEngineVersion,
  encodeEngineFile,
} from '../../src/main/adblock/engine-file.ts'
import { checkList, FILTER_LISTS } from '../../src/main/adblock/filter-lists.ts'

/** The bundled lists and their manifest, relative to the repository root. */
export const FILTER_LISTS_DIR = 'resources/filter-lists'
export const LISTS_MANIFEST = 'lists.json'

/** The engine file in main's output folder (out/main/…, inside app.asar when packaged). */
export const ENGINE_ASSET = 'adblock/engine.bin'

/** What `npm run lists:update` records about the lists it wrote. */
export interface BundledListsManifest {
  /** ISO 8601. */
  readonly fetchedAt: string
  readonly lists: {
    readonly id: string
    readonly file: string
    readonly url: string
    readonly version: string
    readonly rules: number
    /** Of the text with LF line endings (a checkout may convert them). */
    readonly sha256: string
  }[]
}

/** SHA-256 of a list's text with LF line endings, hex. */
export function listDigest(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex')
}

/**
 * Reads the bundled lists, checks them against the manifest and the app's own list checks,
 * and returns the engine file built from them.
 */
export async function buildBundledEngine(root: string): Promise<Uint8Array> {
  const directory = join(root, FILTER_LISTS_DIR)
  const manifest = JSON.parse(
    await readFile(join(directory, LISTS_MANIFEST), 'utf8'),
  ) as BundledListsManifest
  const texts: string[] = []
  for (const source of FILTER_LISTS) {
    const entry = manifest.lists.find((list) => list.id === source.id)
    if (entry === undefined) throw new Error(`${LISTS_MANIFEST} lacks ${source.id}`)
    const text = (await readFile(join(directory, source.file), 'utf8')).replace(/\r\n/g, '\n')
    if (listDigest(text) !== entry.sha256)
      throw new Error(`${source.file} does not match ${LISTS_MANIFEST}; run npm run lists:update`)
    const check = checkList(source, text)
    if (!check.ok) throw new Error(`${source.file} failed its check: ${check.reason}`)
    if (check.version !== entry.version)
      throw new Error(
        `${source.file} is version ${check.version}, ${LISTS_MANIFEST} says ${entry.version}`,
      )
    texts.push(text)
  }
  const fetchedAt = Date.parse(manifest.fetchedAt)
  if (!Number.isFinite(fetchedAt)) throw new Error(`${LISTS_MANIFEST} has no valid fetchedAt`)
  const engine = buildEngine(texts).serialize()
  return encodeEngineFile(
    {
      format: 1,
      engineVersion: currentEngineVersion(),
      source: 'bundled',
      lists: manifest.lists.map(({ id, version }) => ({ id, version })),
      listsFetchedAt: fetchedAt,
    },
    engine,
  )
}

/** Emits `ENGINE_ASSET` into main's build output. Built once per process (watch mode). */
export function filterEnginePlugin(root: string): Plugin {
  let built: Promise<Uint8Array> | undefined
  return {
    name: 'dainamo:filter-engine',
    async generateBundle(_options, bundle) {
      // Only main's own bundle: builds nested in it (`?modulePath`) share its plugins.
      const isMain = Object.values(bundle).some(
        (output) => output.type === 'chunk' && output.isEntry && output.fileName === 'index.js',
      )
      if (!isMain) return
      built ??= buildBundledEngine(root)
      this.emitFile({ type: 'asset', fileName: ENGINE_ASSET, source: await built })
    },
  }
}
