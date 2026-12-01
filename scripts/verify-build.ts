// Post-build checks for invariants a bundler config change could silently break.
// Run automatically by `npm run build`.
import { readFile, readdir } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'
import ts from 'typescript'
import { bundledPackages, NOTICES_FILE, renderNotices } from './third-party-notices.ts'
import { BUNDLED_PACKAGES_FILE } from './vite/bundled-packages.ts'

const out = join(import.meta.dirname, '..', 'out')
const failures: string[] = []

// 1. Sandboxed preloads must be single, self-contained CommonJS files.
const preloadDir = join(out, 'preload')
const preloads = (await readdir(preloadDir)).filter(
  (f) => !f.endsWith('.map') && f !== BUNDLED_PACKAGES_FILE,
)
for (const expected of ['chrome.cjs', 'internal.cjs', 'suggestions.cjs', 'import-sandbox.cjs']) {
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

// 5. The import sandbox (D-087) runs one self-contained script that main serves to a hidden,
//    sandboxed renderer. It must import nothing at all (no Node, no Electron, no other
//    chunk: it runs in a page with no file system or network), use none of the Node globals
//    main's build could leave in it, and no other chunk may sit next to main's bundle.
const sandboxRefs = [...mainCode.matchAll(/["']\.\/chunks\/(import-sandbox-[0-9a-f]+\.js)["']/g)]
const chunks = (await readdir(join(out, 'main', 'chunks')).catch(() => [] as string[])).filter(
  (file) => !file.endsWith('.map'),
)
const sandboxFile = sandboxRefs[0]?.[1]
if (sandboxRefs.length !== 1 || sandboxFile === undefined) {
  failures.push(
    'main/index.js must refer to exactly one import sandbox bundle (chunks/import-sandbox-*.js)',
  )
} else if (!chunks.includes(sandboxFile)) {
  failures.push(`main/chunks/${sandboxFile} is missing`)
} else {
  const sandboxCode = await readFile(join(out, 'main', 'chunks', sandboxFile), 'utf8')
  const found = moduleLinksAndNodeNames(sandboxCode)
  if (found.length > 0) {
    failures.push(
      `main/chunks/${sandboxFile} has ${found.join(', ')}; the import sandbox may import nothing and runs in a renderer without Node`,
    )
  }
}
const strayChunks = chunks.filter((file) => file !== sandboxFile)
if (strayChunks.length > 0) {
  failures.push(`unexpected main chunks: ${strayChunks.join(', ')} (main must stay one bundle)`)
}

/**
 * Imports, exports (but the empty `export {}` of an ES module), `import()` and `require()`
 * calls, and uses of Node's `Buffer`, `__dirname` and `__filename`, read from a script's
 * syntax tree (comments and strings do not count).
 */
function moduleLinksAndNodeNames(code: string): string[] {
  const nodeGlobals = new Set(['Buffer', '__dirname', '__filename'])
  const source = ts.createSourceFile('bundle.js', code, ts.ScriptTarget.Latest, true)
  const found = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) found.add('an import')
    else if (ts.isExportAssignment(node)) found.add('an export')
    else if (ts.isExportDeclaration(node)) {
      const empty =
        node.moduleSpecifier === undefined &&
        node.exportClause !== undefined &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length === 0
      if (!empty) found.add('an export')
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) found.add('import()')
      if (ts.isIdentifier(node.expression) && node.expression.text === 'require')
        found.add('require()')
    } else if (ts.isIdentifier(node) && nodeGlobals.has(node.text)) {
      const parent = node.parent
      const isName =
        (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
        parent.name === node
      if (!isName) found.add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...found]
}

// 6. THIRD_PARTY_NOTICES.md names every package this build bundled, with its license, and
//    nothing else (D-088).
{
  const expected = await renderNotices(await bundledPackages(out))
  const actual = await readFile(join(out, '..', NOTICES_FILE), 'utf8').catch(() => '')
  if (actual !== expected)
    failures.push(
      `${NOTICES_FILE} does not match the packages this build bundled; run \`npm run notices\``,
    )
}

if (failures.length > 0) {
  console.error('Build verification failed:\n' + failures.map((f) => `  - ${f}`).join('\n'))
  process.exit(1)
}
console.log('Build verification passed.')
