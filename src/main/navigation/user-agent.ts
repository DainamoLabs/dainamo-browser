import { parsePlatform } from '@shared/platform'
import { chromeUserAgent } from '@shared/user-agent'

/** Chrome's user agent for this platform and Chromium version (no Electron or app token). */
export function browserUserAgent(): string {
  return chromeUserAgent(parsePlatform(process.platform), process.versions.chrome)
}
