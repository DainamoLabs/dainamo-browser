// Post-build checks for invariants a bundler config change could silently break.
// Run automatically by `npm run build`.
import { readFile, readdir } from 'node:fs/promises'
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
//    Electron and Node built-ins; libraries must be bundled into it.
const mainCode = await readFile(join(out, 'main', 'index.js'), 'utf8')
const mainImports = [
  ...mainCode.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm,
  ),
].map((m) => m[1] ?? '')
const external = mainImports.filter(
  (id) => !id.startsWith('.') && id !== 'electron' && !id.startsWith('node:'),
)
if (external.length > 0) {
  failures.push(
    `main/index.js imports ${[...new Set(external)].join(', ')}; bundle it (externalizeDeps) or use a node: specifier`,
  )
}

if (failures.length > 0) {
  console.error('Build verification failed:\n' + failures.map((f) => `  - ${f}`).join('\n'))
  process.exit(1)
}
console.log('Build verification passed.')
