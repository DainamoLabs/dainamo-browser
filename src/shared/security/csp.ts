/**
 * Content-Security-Policies for Dainamo's own pages (docs/security.md).
 * Production policies are sent as response headers by the dainamo:// protocol handler.
 */

const productionDirectives = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  // Script-injection sinks (innerHTML, eval-like APIs) throw unless given Trusted Types.
  "require-trusted-types-for 'script'",
]

export const PRODUCTION_CSP = productionDirectives.join('; ')

/**
 * Development-only policy, injected as a <meta> tag by the Vite dev server. It loosens
 * script/style rules for HMR and React Fast Refresh and allows the HMR websocket.
 */
export function developmentCsp(devServerOrigin: string): string {
  const ws = devServerOrigin.replace(/^http/, 'ws')
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${devServerOrigin} ${ws}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ')
}
