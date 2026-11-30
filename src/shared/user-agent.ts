import type { Platform } from './platform'

/**
 * A user agent identical to Chrome's reduced UA string on the same platform and major
 * version. Electron's default adds `Electron/x` and the app name, which some sites
 * block or treat as an unsupported browser.
 */
export function chromeUserAgent(platform: Platform, chromeVersion: string): string {
  const major = chromeVersion.split('.')[0] ?? '0'
  return `Mozilla/5.0 (${platformToken(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

function platformToken(platform: Platform): string {
  switch (platform) {
    case 'darwin':
      // Frozen by Chrome's UA reduction, whatever the actual macOS version.
      return 'Macintosh; Intel Mac OS X 10_15_7'
    case 'win32':
      return 'Windows NT 10.0; Win64; x64'
    case 'linux':
      return 'X11; Linux x86_64'
  }
}
