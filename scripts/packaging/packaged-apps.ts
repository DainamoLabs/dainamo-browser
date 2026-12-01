// Locates the unpacked apps electron-builder leaves in dist/ (before they are wrapped in a
// dmg, zip, installer or AppImage), for scripts/verify-package.ts and smoke-packaged.ts.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PackagedPlatform } from './fuses.ts'

/** linux.executableName in electron-builder.config.ts. */
export const LINUX_EXECUTABLE = 'dainamo-browser'

export interface PackagedApp {
  readonly platform: PackagedPlatform
  /** The dist/ subdirectory, e.g. `mac-arm64` or `linux-unpacked`. */
  readonly label: string
  /** The program to launch. */
  readonly executable: string
  /** What @electron/fuses reads: the `.app` bundle on macOS, otherwise the executable. */
  readonly fuseTarget: string
  /** The directory holding app.asar. */
  readonly resources: string
  /** macOS only. */
  readonly infoPlist?: string
}

/** Every unpacked app in `distDir`, for any platform electron-builder produced. */
export async function findPackagedApps(
  distDir: string,
  productName: string,
): Promise<PackagedApp[]> {
  let entries: string[]
  try {
    entries = await readdir(distDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const apps: PackagedApp[] = []
  for (const label of entries.sort()) {
    const dir = join(distDir, label)
    if (/^mac(-[a-z0-9]+)?$/.test(label)) {
      const bundle = join(dir, `${productName}.app`)
      apps.push({
        platform: 'darwin',
        label,
        executable: join(bundle, 'Contents', 'MacOS', productName),
        fuseTarget: bundle,
        resources: join(bundle, 'Contents', 'Resources'),
        infoPlist: join(bundle, 'Contents', 'Info.plist'),
      })
    } else if (/^win(-[a-z0-9]+)?-unpacked$/.test(label)) {
      const executable = join(dir, `${productName}.exe`)
      apps.push({
        platform: 'win32',
        label,
        executable,
        fuseTarget: executable,
        resources: join(dir, 'resources'),
      })
    } else if (/^linux(-[a-z0-9]+)?-unpacked$/.test(label)) {
      const executable = join(dir, LINUX_EXECUTABLE)
      apps.push({
        platform: 'linux',
        label,
        executable,
        fuseTarget: executable,
        resources: join(dir, 'resources'),
      })
    }
  }
  return apps
}

/** The dist/ directory electron-builder uses for the host's own platform and architecture. */
export function hostAppLabel(platform: NodeJS.Platform, arch: string): string | undefined {
  switch (platform) {
    case 'darwin':
      return arch === 'arm64' ? 'mac-arm64' : 'mac'
    case 'win32':
      return arch === 'x64' ? 'win-unpacked' : `win-${arch}-unpacked`
    case 'linux':
      return arch === 'x64' ? 'linux-unpacked' : `linux-${arch}-unpacked`
    default:
      return undefined
  }
}
