// Packaging configuration (docs/development.md, "Building and packaging"). Run through the
// npm scripts: `npm run dist:dir` (unpacked app) and `npm run dist` / `dist:mac|win|linux`,
// which go through scripts/dist.ts.
//
// Builds are unsigned on macOS and Windows unless DAINAMO_SIGN=1 (D-035). Linux packages
// are never signed. Never publishes anything.
import { join } from 'node:path'
import { flipFuses } from '@electron/fuses'
import type { AfterPackContext, Configuration } from 'electron-builder'
import { fuseConfigFor, isPackagedPlatform } from './scripts/packaging/fuses.ts'
import { LINUX_EXECUTABLE } from './scripts/packaging/packaged-apps.ts'
import { APP_ID, PROJECT_URL } from './src/shared/project.ts'

/** Opt-in signing: DAINAMO_SIGN=1 with electron-builder's CSC_* / APPLE_* variables. */
const signing = process.env.DAINAMO_SIGN === '1'

/**
 * Info.plist usage descriptions. macOS shows them when a site the user allowed first asks
 * for the device (D-032). Electron's own Info.plist has generic texts for Bluetooth and
 * system audio capture; they are replaced with accurate ones (keys cannot be removed here).
 */
const MAC_USAGE_DESCRIPTIONS = {
  NSCameraUsageDescription: 'Websites you allow can use your camera.',
  NSMicrophoneUsageDescription: 'Websites you allow can use your microphone.',
  NSLocationUsageDescription: 'Websites you allow can use your location.',
  NSLocationWhenInUseUsageDescription: 'Websites you allow can use your location.',
  // No select-bluetooth-device handler: Electron cancels every Web Bluetooth request.
  NSBluetoothAlwaysUsageDescription: 'Dainamo Browser does not give websites Bluetooth access.',
  NSBluetoothPeripheralUsageDescription: 'Dainamo Browser does not give websites Bluetooth access.',
  // Screen sharing (D18) uses Dainamo's own picker and needs no usage text (macOS has none
  // for screen recording); system audio is never captured (D-155), so this text stays.
  NSAudioCaptureUsageDescription:
    'Dainamo Browser does not let websites record audio from other apps.',
  // macOS 15+ asks before a web page reaches the local network (MISSING_FEATURES.md, "Local
  // network access"); this is what the prompt says.
  NSLocalNetworkUsageDescription:
    'Websites you visit can connect to devices on your local network, such as a router.',
} as const

/**
 * What makes macOS list Dainamo as a web browser (D-052): it opens http and https links, and
 * can view HTML documents. The document type ranks as Alternate, so installing Dainamo never
 * takes HTML files over; opening a local file is refused (file: URLs are not openable).
 */
const MAC_BROWSER_TYPES = {
  CFBundleURLTypes: [{ CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'] }],
  CFBundleDocumentTypes: [
    {
      CFBundleTypeName: 'HTML document',
      CFBundleTypeRole: 'Viewer',
      LSHandlerRank: 'Alternate',
      LSItemContentTypes: ['public.html', 'public.xhtml'],
    },
  ],
} as const

/** The Electron binary inside the unpacked app, where the fuses live. */
function electronBinary(context: AfterPackContext): string {
  const { productFilename } = context.packager.appInfo
  switch (context.electronPlatformName) {
    case 'darwin':
    case 'mas':
      return join(context.appOutDir, `${productFilename}.app`)
    case 'win32':
      return join(context.appOutDir, `${productFilename}.exe`)
    default:
      return join(context.appOutDir, LINUX_EXECUTABLE)
  }
}

/**
 * Flips the fuses (docs/security.md, "Packaged builds"). afterPack runs after the app is
 * assembled and before electron-builder signs it, so a real signature covers the flipped
 * binary. This uses the project's own @electron/fuses (strict mode) rather than
 * electron-builder's `electronFuses` option, whose bundled copy is older and cannot vary the
 * asar integrity fuse per platform.
 */
async function applyFuses(context: AfterPackContext): Promise<void> {
  const platform = context.electronPlatformName
  if (!isPackagedPlatform(platform)) throw new Error(`no fuse table for platform ${platform}`)
  await flipFuses(electronBinary(context), fuseConfigFor(platform))
}

const config: Configuration = {
  appId: APP_ID,
  productName: 'Dainamo Browser',
  copyright: 'Copyright © 2026 Dainamo Labs',
  directories: { output: 'dist', buildResources: 'build' },
  // The deb's Homepage field (src/shared/project.ts).
  extraMetadata: { homepage: PROJECT_URL },
  // Only the electron-vite output (no source maps) and the manifest. Every library is
  // bundled into out/ and listed in devDependencies, so no node_modules ship (D-036).
  // The build's lists of bundled packages (D-088) stay out.
  files: ['out/**/*', '!**/*.map', '!out/*/.bundled-packages.json', 'package.json'],
  // The licenses of the bundled third-party code (D-088), next to app.asar where
  // electron-builder puts no other file; scripts/verify-package.ts checks it is there.
  extraResources: [{ from: 'THIRD_PARTY_NOTICES.md', to: 'THIRD_PARTY_NOTICES.md' }],
  asar: true,
  // sqlite-vec (Phase 5, D-004) ships a loadable library that SQLite must open from disk.
  // It is not a dependency yet, so this pattern matches nothing today.
  asarUnpack: ['**/node_modules/sqlite-vec*/**'],
  // No native Node addons: node:sqlite is built into Electron.
  npmRebuild: false,
  artifactName: '${name}-${version}-${os}-${arch}.${ext}',
  publish: null,
  forceCodeSigning: signing,
  afterPack: applyFuses,

  mac: {
    target: ['dmg', 'zip'],
    category: 'public.app-category.productivity',
    icon: 'resources/icons/icon.png',
    // Unsigned unless opted in: `null` also stops electron-builder from picking up any
    // development certificate in the local keychain. The fuse step signs the bundle ad hoc.
    ...(signing ? {} : { identity: null }),
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // Notarizes only when signing and Apple credentials (APPLE_*) are set.
    notarize: signing,
    extendInfo: { ...MAC_USAGE_DESCRIPTIONS, ...MAC_BROWSER_TYPES },
  },
  dmg: { writeUpdateInfo: false },

  win: {
    target: ['nsis'],
    icon: 'resources/icons/icon.png',
    // Unsigned unless opted in, as on macOS: without this electron-builder signs whenever it
    // finds a certificate (CSC_LINK, WIN_CSC_LINK). Resources (icon, metadata, the asar
    // integrity hash) are still written into the exe.
    signExecutable: signing,
  },
  nsis: { differentialPackage: false },

  linux: {
    // deb only (D-036): electron-builder's AppImage adds --no-sandbox to its desktop entry
    // and to its launcher whenever user namespaces are unavailable. AppImage returns once it
    // can be built without that fallback.
    target: ['deb'],
    executableName: LINUX_EXECUTABLE,
    icon: 'resources/icons',
    category: 'Network',
    synopsis: 'An open-source, AI-first desktop web browser',
    maintainer: 'Dainamo Labs',
    // The desktop entry's MimeType: web links (D-052). Unverified: the deb was never installed.
    mimeTypes: ['x-scheme-handler/http', 'x-scheme-handler/https'],
  },
}

export default config
