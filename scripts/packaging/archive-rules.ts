// What a packaged app.asar may and must contain (checked by scripts/verify-package.ts).
import type { AsarFile } from './asar.ts'

export interface PackageManifest {
  readonly productName?: string
  readonly main?: string
  readonly dependencies?: Record<string, string>
  readonly optionalDependencies?: Record<string, string>
}

/** Files the app cannot start without. */
export const REQUIRED_FILES = [
  'package.json',
  'out/main/index.js',
  'out/preload/chrome.cjs',
  'out/preload/internal.cjs',
  'out/preload/import-sandbox.cjs',
  'out/renderer/chrome/index.html',
  'out/renderer/internal/index.html',
  // The filter engine built from the bundled lists (D-095).
  'out/main/adblock/engine.bin',
]

/** Files matched by pattern (hashed names): the import sandbox's script (D-087). */
export const REQUIRED_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  {
    name: 'the import sandbox (out/main/chunks/import-sandbox-*.js)',
    pattern: /^out\/main\/chunks\/import-sandbox-[0-9a-f]+\.js$/,
  },
  {
    name: 'the filter list parser (out/main/chunks/filter-parser-*.js)',
    pattern: /^out\/main\/chunks\/filter-parser-[0-9a-f]+\.js$/,
  },
]

/** Unpacked next to the archive on purpose (asarUnpack in electron-builder.config.ts). */
export const MAY_BE_UNPACKED = /^node_modules\/sqlite-vec[^/]*\//

/** `node_modules/zod/…` → `zod`; `node_modules/@scope/pkg/…` → `@scope/pkg`. */
export function packageOf(path: string): string | undefined {
  const parts = path.split('/')
  if (parts[0] !== 'node_modules' || parts[1] === undefined) return undefined
  return parts[1].startsWith('@') ? `${parts[1]}/${parts[2] ?? ''}` : parts[1]
}

/**
 * Problems with an archive's file list: missing entry points or production dependencies, and
 * anything beyond the build output, `package.json` and production dependencies (sources,
 * tests, docs, source maps, development packages) or unpacked outside the asarUnpack pattern.
 * `manifest` is the package.json packed in the archive.
 */
export function checkArchive(
  files: readonly AsarFile[],
  allowed: ReadonlySet<string>,
  manifest: PackageManifest,
): string[] {
  const failures: string[] = []
  const paths = new Set(files.map((file) => file.path))
  for (const required of REQUIRED_FILES) {
    if (!paths.has(required)) failures.push(`app.asar lacks ${required}`)
  }
  for (const { name, pattern } of REQUIRED_PATTERNS) {
    if (!files.some((entry) => pattern.test(entry.path) && !entry.unpacked))
      failures.push(`app.asar lacks ${name}`)
  }
  if (manifest.main !== './out/main/index.js' && manifest.main !== 'out/main/index.js')
    failures.push(`package.json main is ${String(manifest.main)}`)
  for (const name of allowed) {
    if (!paths.has(`node_modules/${name}/package.json`))
      failures.push(`app.asar lacks the production dependency ${name}`)
  }

  const strays = new Set<string>()
  for (const { path, unpacked } of files) {
    // Source maps, TypeScript sources and anything outside the build output stay out.
    if (path.endsWith('.map')) strays.add(path)
    const pkg = packageOf(path)
    if (pkg !== undefined) {
      if (!allowed.has(pkg)) strays.add(`node_modules/${pkg} (not a production dependency)`)
    } else if (path !== 'package.json' && !path.startsWith('out/')) {
      strays.add(path)
    } else if (/\.(ts|tsx)$/.test(path)) {
      strays.add(path)
    }
    if (unpacked && !MAY_BE_UNPACKED.test(path)) failures.push(`${path} is outside app.asar`)
  }
  for (const stray of [...strays].slice(0, 20)) failures.push(`app.asar must not contain ${stray}`)
  if (strays.size > 20) failures.push(`… and ${strays.size - 20} more unexpected files`)
  return failures
}
