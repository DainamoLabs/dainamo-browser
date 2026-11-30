import { app, type Session } from 'electron'
import { parsePlatform } from '@shared/platform'
import { chromeUserAgent } from '@shared/user-agent'

/** Chrome's user agent for this platform and Chromium version (no Electron or app token). */
export function browserUserAgent(): string {
  return chromeUserAgent(parsePlatform(process.platform), process.versions.chrome)
}

/** Sets the Chrome-compatible user agent app-wide and on the browsing session. */
export function applyUserAgent(browsing: Session): void {
  const userAgent = browserUserAgent()
  app.userAgentFallback = userAgent
  browsing.setUserAgent(userAgent)
}
