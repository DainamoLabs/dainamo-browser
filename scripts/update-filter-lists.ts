// Refreshes the filter lists bundled with the app (D-096): downloads EasyList and EasyPrivacy
// from their canonical URLs, checks them as the app checks its own downloads, and writes them
// with their versions to resources/filter-lists/. Run with `npm run lists:update`, review the
// diff, and commit; the next build parses them into the shipped engine
// (scripts/vite/filter-engine.ts).
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkList, FILTER_LISTS, MAX_LIST_BYTES } from '../src/main/adblock/filter-lists.ts'
import {
  FILTER_LISTS_DIR,
  LISTS_MANIFEST,
  listDigest,
  type BundledListsManifest,
} from './vite/filter-engine.ts'

const root = join(import.meta.dirname, '..')
const directory = join(root, FILTER_LISTS_DIR)

async function download(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  const text = await response.text()
  if (text.length > MAX_LIST_BYTES) throw new Error(`${url}: larger than ${MAX_LIST_BYTES} bytes`)
  return text.replace(/\r\n/g, '\n')
}

const manifest: BundledListsManifest = { fetchedAt: new Date().toISOString(), lists: [] }
const texts = new Map<string, string>()
for (const source of FILTER_LISTS) {
  const text = await download(source.url)
  const check = checkList(source, text)
  if (!check.ok) throw new Error(`${source.url} failed its check: ${check.reason}`)
  texts.set(source.file, text)
  manifest.lists.push({
    id: source.id,
    file: source.file,
    url: source.url,
    version: check.version,
    rules: check.rules,
    sha256: listDigest(text),
  })
  console.log(`${source.title} ${check.version}: ${check.rules} rules`)
}
await mkdir(directory, { recursive: true })
for (const [file, text] of texts) await writeFile(join(directory, file), text)
await writeFile(join(directory, LISTS_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`Wrote ${FILTER_LISTS_DIR}/.`)
