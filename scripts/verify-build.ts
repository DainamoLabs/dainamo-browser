// Post-build checks for invariants a bundler config change could silently break.
// Run automatically by `npm run build`.
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const out = join(import.meta.dirname, '..', 'out')
const failures: string[] = []

// 1. Sandboxed preloads must be single, self-contained CommonJS files.
const preloadDir = join(out, 'preload')
const preloads = (await readdir(preloadDir)).filter((f) => !f.endsWith('.map'))
for (const expected of ['chrome.cjs', 'internal.cjs']) {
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

// 2. Every bundled UI page carries the production CSP.
for (const page of ['chrome', 'internal']) {
  const html = await readFile(join(out, 'renderer', page, 'index.html'), 'utf8')
  if (!html.includes('http-equiv="Content-Security-Policy"')) {
    failures.push(`renderer/${page}/index.html has no Content-Security-Policy`)
  }
}

if (failures.length > 0) {
  console.error('Build verification failed:\n' + failures.map((f) => `  - ${f}`).join('\n'))
  process.exit(1)
}
console.log('Build verification passed.')
