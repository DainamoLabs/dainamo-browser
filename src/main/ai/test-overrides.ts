import { PROVIDER_PRESETS, type ProviderKind } from '@shared/ai-providers'

/** The kinds whose address is fixed (the cloud providers): only these can be redirected. */
const FIXED_KINDS = (Object.keys(PROVIDER_PRESETS) as ProviderKind[]).filter(
  (kind) => !PROVIDER_PRESETS[kind].baseUrlEditable,
)

/**
 * e2e only: `DAINAMO_E2E_AI_ENDPOINTS`, `kind=url` pairs (comma-separated) that send a cloud
 * provider's requests to a local fixture server speaking its wire format instead of the
 * company's address (D-114). Only cloud kinds and only `http://127.0.0.1:<port>/…` URLs are
 * accepted, and only in unpackaged builds, like the other `DAINAMO_E2E_*` overrides.
 */
export function testProviderEndpoints(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): ReadonlyMap<ProviderKind, string> | undefined {
  if (isPackaged) return undefined
  const value = env.DAINAMO_E2E_AI_ENDPOINTS
  if (value === undefined || value === '' || value.length > 2048) return undefined
  const endpoints = new Map<ProviderKind, string>()
  for (const pair of value.split(',')) {
    const [kind, url] = pair.split('=', 2).map((part) => part.trim())
    if (kind === undefined || url === undefined) return undefined
    if (!(FIXED_KINDS as readonly string[]).includes(kind)) return undefined
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}(\/[\w.-]+)*$/.test(url)) return undefined
    endpoints.set(kind as ProviderKind, url)
  }
  return endpoints.size > 0 ? endpoints : undefined
}
