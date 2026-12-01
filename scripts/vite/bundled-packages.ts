// Records which npm packages end up in each bundle, so scripts/verify-build.ts can check
// that THIRD_PARTY_NOTICES.md names every one of them (D-088).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

/** The file each target's build writes into its output folder (left out of the app). */
export const BUNDLED_PACKAGES_FILE = '.bundled-packages.json'

/** `@scope/name` or `name` of a module id inside node_modules, or null. */
export function packageOfModule(id: string): string | null {
  const path = id.split('\\').join('/').replace(/^\0/, '').split('?')[0] ?? ''
  const at = path.lastIndexOf('/node_modules/')
  if (at < 0) return null
  const [first, second] = path.slice(at + '/node_modules/'.length).split('/')
  if (first === undefined || first === '') return null
  if (first.startsWith('@')) return second === undefined ? null : `${first}/${second}`
  return first
}

/**
 * Writes the packages bundled into a target (main, preload, renderer) to
 * `BUNDLED_PACKAGES_FILE` in its output folder. Builds made inside the target's build (the
 * import sandbox's `?modulePath` bundle) and preloads built one by one share this plugin
 * instance, so the file lists them all.
 */
export function bundledPackagesPlugin(): Plugin {
  const names = new Set<string>()
  return {
    name: 'dainamo:bundled-packages',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        for (const id of Object.keys(output.modules)) {
          const name = packageOfModule(id)
          if (name !== null) names.add(name)
        }
      }
    },
    writeBundle(options) {
      if (options.dir === undefined) return
      mkdirSync(options.dir, { recursive: true })
      writeFileSync(
        join(options.dir, BUNDLED_PACKAGES_FILE),
        `${JSON.stringify([...names].sort())}\n`,
      )
    },
  }
}
