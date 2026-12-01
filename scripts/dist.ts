// Packages the app with electron-builder, then checks the result (scripts/verify-package.ts).
// Used by `npm run dist*`, which build `out/` first. Extra arguments go to electron-builder,
// e.g. `npm run dist:mac -- --universal` or `npm run dist:mac -- --x64`.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const forwarded = process.argv.slice(2)

// Nothing is ever published from here (electron-builder.config.ts sets `publish: null`).
if (forwarded.some((arg) => arg === '-p' || arg.startsWith('--publish'))) {
  console.error('scripts/dist.ts never publishes; remove the --publish argument.')
  process.exit(1)
}

const run = (args: string[]) =>
  spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }).status ?? 1

const built = run([
  join(root, 'node_modules', 'electron-builder', 'cli.js'),
  '--config',
  'electron-builder.config.ts',
  '--publish',
  'never',
  ...forwarded,
])
if (built !== 0) process.exit(built)
process.exit(run([join(root, 'scripts', 'verify-package.ts')]))
