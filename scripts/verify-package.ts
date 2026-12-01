// Checks the packaged apps in dist/ against the packaging invariants (docs/security.md,
// "Packaged builds"). Run automatically by `npm run dist*` and by `npm run test:packaged`.
// It inspects files only, so it also runs on apps built for another platform. For Windows
// and Linux apps it checks the fuses and the archive; the asar integrity hash electron-builder
// embeds in the Windows exe is not checked. Linux packages (.deb) are unpacked with `ar` and
// `tar` and their desktop entries and install scripts must not disable the sandbox.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { getCurrentFuseWire } from '@electron/fuses'
import { APP_ID } from '../src/shared/project.ts'
import { checkArchive, MAY_BE_UNPACKED, type PackageManifest } from './packaging/archive-rules.ts'
import { listAsar, readAsarFile } from './packaging/asar.ts'
import { forbiddenArtifact, isLaunchFile, sandboxFindings } from './packaging/linux-artifacts.ts'
import { fuseMismatches } from './packaging/fuses.ts'
import { findPackagedApps, type PackagedApp } from './packaging/packaged-apps.ts'
import { NOTICES_FILE } from './third-party-notices.ts'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')

const readManifest = async (path: string) =>
  JSON.parse(await readFile(path, 'utf8')) as PackageManifest

/** Production dependencies and everything they depend on, as installed in node_modules. */
async function productionPackages(): Promise<Set<string>> {
  const found = new Set<string>()
  const visit = async (manifest: PackageManifest) => {
    const names = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })
    for (const name of names) {
      if (found.has(name)) continue
      let dependency: PackageManifest
      try {
        dependency = await readManifest(join(root, 'node_modules', name, 'package.json'))
      } catch (error) {
        // An optional dependency for another platform is not installed (nor packaged).
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      found.add(name)
      await visit(dependency)
    }
  }
  await visit(await readManifest(join(root, 'package.json')))
  return found
}

async function filesUnder(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { recursive: true })
    const files: string[] = []
    for (const entry of entries) {
      if ((await stat(join(dir, entry))).isFile()) files.push(entry.split(sep).join('/'))
    }
    return files
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function checkFuses(app: PackagedApp): Promise<string[]> {
  return fuseMismatches(await getCurrentFuseWire(app.fuseTarget), app.platform)
}

/** A `<key>name</key><string>value</string>` pair from an XML property list. */
function plistString(plist: string, key: string): string | undefined {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist)
  return match?.[1]
}

async function checkMac(app: PackagedApp): Promise<string[]> {
  if (app.infoPlist === undefined) return []
  const failures: string[] = []
  const plist = await readFile(app.infoPlist, 'utf8')
  const id = plistString(plist, 'CFBundleIdentifier')
  if (id !== APP_ID) failures.push(`CFBundleIdentifier is ${String(id)}, expected ${APP_ID}`)
  for (const key of [
    'NSCameraUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSLocationUsageDescription',
    'NSLocationWhenInUseUsageDescription',
  ]) {
    const text = plistString(plist, key) ?? ''
    if (!text.startsWith('Websites you allow')) failures.push(`Info.plist ${key} is not ours`)
  }
  // Listed as a web browser (D-052), and the local network prompt says why.
  if (
    !/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>http<\/string>\s*<string>https<\/string>/.test(
      plist,
    )
  )
    failures.push('Info.plist does not declare the http and https URL schemes')
  if (!plist.includes('<string>public.html</string>'))
    failures.push('Info.plist does not declare the HTML document type')
  if (
    !(plistString(plist, 'NSLocalNetworkUsageDescription') ?? '').startsWith('Websites you visit')
  )
    failures.push('Info.plist NSLocalNetworkUsageDescription is not ours')
  if (!plist.includes('<key>ElectronAsarIntegrity</key>'))
    failures.push('Info.plist lacks ElectronAsarIntegrity (asar integrity cannot be checked)')
  if (process.platform === 'darwin') {
    // The bundle must carry a valid signature (ad hoc when unsigned) or Apple silicon
    // refuses to start it; flipping fuses without re-signing breaks it.
    try {
      await promisify(execFile)('codesign', ['--verify', '--deep', '--strict', app.fuseTarget])
    } catch (error) {
      failures.push(`codesign --verify failed: ${(error as { stderr?: string }).stderr ?? ''}`)
    }
  }
  return failures
}

const run = promisify(execFile)

/** Unpacks a .deb (an `ar` archive of tarballs) and checks its launch files (D-036). */
async function checkDeb(deb: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'dainamo-deb-'))
  try {
    await run('ar', ['x', deb], { cwd: dir })
    const extracted = join(dir, 'contents')
    await run('mkdir', ['-p', extracted])
    for (const tarball of (await readdir(dir)).filter((name) => /^(control|data)\.tar/.test(name)))
      await run('tar', ['-xf', join(dir, tarball), '-C', extracted])
    const launchFiles = (await filesUnder(extracted)).filter(isLaunchFile)
    if (!launchFiles.some((path) => path.endsWith('.desktop')))
      return [`${relative(root, deb)}: no desktop entry found (could not inspect the package)`]
    const files = await Promise.all(
      launchFiles.map(async (path) => ({
        path,
        text: await readFile(join(extracted, path), 'utf8'),
      })),
    )
    return sandboxFindings(relative(root, deb), files)
  } catch (error) {
    return [`${relative(root, deb)}: could not unpack it with ar and tar: ${String(error)}`]
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Installers and loose launch files in dist/ (not inside the unpacked apps). */
async function checkLinuxArtifacts(): Promise<string[]> {
  const failures: string[] = []
  for (const name of await readdir(dist)) {
    const forbidden = forbiddenArtifact(name)
    if (forbidden !== undefined) failures.push(forbidden)
    if (name.endsWith('.deb')) failures.push(...(await checkDeb(join(dist, name))))
  }
  // Staging directories electron-builder may leave behind (AppImage, desktop entries).
  const loose = (await filesUnder(dist)).filter(
    (path) => !path.includes('.app/') && !path.includes('-unpacked/') && isLaunchFile(path),
  )
  const files = await Promise.all(
    loose.map(async (path) => ({ path, text: await readFile(join(dist, path), 'utf8') })),
  )
  failures.push(...sandboxFindings('dist', files))
  return failures
}

/** The third-party notices ship next to app.asar, as in the repository (D-088). */
async function checkNotices(app: PackagedApp): Promise<string[]> {
  const shipped = await readFile(join(app.resources, NOTICES_FILE), 'utf8').catch(
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    },
  )
  if (shipped === null) return [`${NOTICES_FILE} is missing from the app's resources`]
  if (shipped !== (await readFile(join(root, NOTICES_FILE), 'utf8')))
    return [`${NOTICES_FILE} in the app differs from the repository's`]
  return []
}

const packedManifest = async (archive: string) =>
  JSON.parse((await readAsarFile(archive, 'package.json')).toString('utf8')) as PackageManifest

const { productName } = await readManifest(join(root, 'package.json'))
if (productName === undefined) throw new Error('package.json has no productName')
const apps = await findPackagedApps(dist, productName)
if (apps.length === 0) {
  console.error('No packaged app in dist/. Run `npm run dist:dir` (or `npm run dist`) first.')
  process.exit(1)
}

const allowed = await productionPackages()
let failed = false
for (const app of apps) {
  const archive = join(app.resources, 'app.asar')
  const files = await listAsar(archive)
  const unpackedDir = await filesUnder(join(app.resources, 'app.asar.unpacked'))
  const failures = [
    ...(await checkFuses(app)),
    ...checkArchive(files, allowed, await packedManifest(archive)),
    ...unpackedDir
      .filter((path) => !MAY_BE_UNPACKED.test(path))
      .map((path) => `app.asar.unpacked must not contain ${path}`),
    ...(app.platform === 'darwin' ? await checkMac(app) : []),
    ...(await checkNotices(app)),
  ]
  const where = relative(root, app.fuseTarget)
  if (failures.length > 0) {
    failed = true
    console.error(`✗ ${where}\n${failures.map((failure) => `  - ${failure}`).join('\n')}`)
  } else {
    console.log(`✓ ${where}: fuses, ${files.length} archived files, no strays`)
  }
}
const linuxFailures = await checkLinuxArtifacts()
if (linuxFailures.length > 0) {
  failed = true
  console.error(`✗ Linux packages\n${linuxFailures.map((failure) => `  - ${failure}`).join('\n')}`)
} else if ((await readdir(dist)).some((name) => name.endsWith('.deb'))) {
  console.log('✓ .deb packages: no launch file disables the sandbox')
}
if (failed) process.exit(1)
console.log('Package verification passed.')
