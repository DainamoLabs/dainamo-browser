// Post-build checks for invariants a bundler config change could silently break.
// Run automatically by `npm run build`.
import { readFile, readdir } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'

const out = join(import.meta.dirname, '..', 'out')
const failures: string[] = []

// 1. Sandboxed preloads must be single, self-contained CommonJS files.
const preloadDir = join(out, 'preload')
const preloads = (await readdir(preloadDir)).filter((f) => !f.endsWith('.map'))
for (const expected of ['chrome.cjs', 'internal.cjs', 'suggestions.cjs']) {
  if (!preloads.includes(expected)) failures.push(`missing preload ${expected}`)
}
for (const file of preloads) {
  if (!file.endsWith('.cjs')) {
    failures.push(`unexpected preload output ${file} (shared chunks break sandboxed preloads)`)
    continue
  }
  const code = await readFile(join(preloadDir, file), 'utf8')
  const requires = [...code.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? '')
  const disallowed = requires.filter((id) => id !== 'electron')
  if (disallowed.length > 0) {
    failures.push(
      `${file} requires ${disallowed.join(', ')}; sandboxed preloads may only require "electron"`,
    )
  }
  if (/^\s*(import|export)\s/m.test(code)) failures.push(`${file} contains ES module syntax`)
}

// 2. Preloads must not bundle the IPC contract's runtime (zod): they import types only.
for (const file of preloads.filter((f) => f.endsWith('.cjs'))) {
  const code = await readFile(join(preloadDir, file), 'utf8')
  if (/\bZodError\b|\bzod\b/.test(code))
    failures.push(`${file} bundles zod; import the contract with "import type"`)
}

// 3. Pages are served from dainamo://<host>/<route>, so asset URLs must be absolute.
for (const page of ['chrome', 'internal', 'suggestions']) {
  const html = await readFile(join(out, 'renderer', page, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1] ?? '')
  const relative = refs.filter((ref) => !ref.startsWith('/assets/'))
  if (relative.length > 0) {
    failures.push(`renderer/${page}/index.html has non-absolute asset URLs: ${relative.join(', ')}`)
  }
  if (html.includes('http-equiv="Content-Security-Policy"')) {
    failures.push(
      `renderer/${page}/index.html has a CSP meta tag; production CSP is a response header`,
    )
  }
}

// 4. The packaged app ships no node_modules (D-036): the main bundle may import only
//    Electron and Node built-ins (electron-vite's `?modulePath` helper imports a bare
//    `path`); libraries must be bundled into it.
const importsOf = (code: string) => [
  ...new Set(
    [
      ...code.matchAll(
        /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm,
      ),
    ].map((m) => m[1] ?? ''),
  ),
]
const mainCode = await readFile(join(out, 'main', 'index.js'), 'utf8')
const external = importsOf(mainCode).filter(
  (id) => !id.startsWith('.') && id !== 'electron' && !isBuiltin(id),
)
if (external.length > 0) {
  failures.push(
    `main/index.js imports ${external.join(', ')}; bundle it (externalizeDeps) or use a node: specifier`,
  )
}

// 5. The import process (D-071) is one self-contained bundle that main starts by path. It
//    may load only Node's file, path and SQLite modules (no Electron, no network, no child
//    processes), and no shared chunk may sit next to it.
const workerRefs = [...mainCode.matchAll(/["']\.\/chunks\/(import-worker-[0-9a-f]+\.js)["']/g)]
const chunks = (await readdir(join(out, 'main', 'chunks')).catch(() => [] as string[])).filter(
  (file) => !file.endsWith('.map'),
)
const workerFile = workerRefs[0]?.[1]
if (workerRefs.length !== 1 || workerFile === undefined) {
  failures.push(
    'main/index.js must start exactly one import process bundle (chunks/import-worker-*.js)',
  )
} else if (!chunks.includes(workerFile)) {
  failures.push(`main/chunks/${workerFile} is missing`)
} else {
  const allowedInWorker = new Set(['node:fs', 'node:fs/promises', 'node:path', 'node:sqlite'])
  const workerCode = await readFile(join(out, 'main', 'chunks', workerFile), 'utf8')
  const refused = importsOf(workerCode).filter((id) => !allowedInWorker.has(id))
  if (refused.length > 0) {
    failures.push(
      `main/chunks/${workerFile} imports ${refused.join(', ')}; the import process may load only ${[...allowedInWorker].join(', ')}`,
    )
  }
}
const strayChunks = chunks.filter((file) => file !== workerFile)
if (strayChunks.length > 0) {
  failures.push(`unexpected main chunks: ${strayChunks.join(', ')} (main must stay one bundle)`)
}

if (failures.length > 0) {
  console.error('Build verification failed:\n' + failures.map((f) => `  - ${f}`).join('\n'))
  process.exit(1)
}
console.log('Build verification passed.')
