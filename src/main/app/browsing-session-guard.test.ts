import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Keeps every protection of the tabs' sessions in `setupBrowsingSession()` (D-049): a handler
 * installed on the regular session anywhere else would silently miss private windows.
 */
const MAIN = join(import.meta.dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : []
  })
}

const files = sources(MAIN).map((path) => ({
  name: relative(MAIN, path).split('\\').join('/'),
  text: readFileSync(path, 'utf8'),
}))

const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length

describe('the tabs’ sessions are configured in one place', () => {
  it('hands the regular session only to setupBrowsingSession', () => {
    for (const { name, text } of files) {
      if (name === 'app/sessions.ts') continue
      const uses = count(text, /\bbrowsingSession\(\)/g)
      const setups = count(text, /setupBrowsingSession\(\s*browsingSession\(\)/g)
      expect({ name, uses }).toEqual({ name, uses: setups })
    }
  })

  it('opens private partitions only to set them up or clear them', () => {
    for (const { name, text } of files) {
      if (name === 'app/sessions.ts') continue
      const uses = count(text, /\bfromPartition\(/g)
      const allowed =
        count(text, /setupBrowsingSession\(\s*session\.fromPartition\(partition\)/g) +
        count(text, /sessionOf: \(partition\) => session\.fromPartition\(partition\)/g) +
        // The import sandbox's own in-memory partition, never a tab's (D-087).
        count(text, /session\.fromPartition\(IMPORT_SANDBOX_PARTITION\)/g) +
        // Filter list downloads' own in-memory partition, never a tab's (D-096).
        count(text, /session\.fromPartition\(FILTER_LISTS_PARTITION\)/g) +
        // Model providers' own in-memory partition, never a tab's (D-112).
        count(text, /session\.fromPartition\(AI_PROVIDERS_PARTITION\)/g)
      expect({ name, uses }).toEqual({ name, uses: allowed })
    }
  })

  it('keeps the import sandbox’s partition apart from the tabs’ (D-087)', () => {
    const view = files.find(({ name }) => name === 'import/sandbox-view.ts')
    // In memory (no `persist:` prefix), and not a private window's partition name.
    expect(view?.text).toMatch(/IMPORT_SANDBOX_PARTITION = 'dainamo-import-sandbox'\n/)
  })

  it('keeps the filter list downloads’ partition apart from the tabs’ (D-096)', () => {
    const setup = files.find(({ name }) => name === 'adblock/setup.ts')
    expect(setup?.text).toMatch(/FILTER_LISTS_PARTITION = 'dainamo-filter-lists'\n/)
  })

  it('keeps the model providers’ partition apart from the tabs’ (D-112)', () => {
    const setup = files.find(({ name }) => name === 'ai/setup.ts')
    expect(setup?.text).toMatch(/AI_PROVIDERS_PARTITION = 'dainamo-ai-providers'\n/)
  })

  it('installs session handlers only from the modules setupBrowsingSession uses', () => {
    const installers = new Set([
      'app/browsing-session-setup.ts',
      'permissions/permission-handlers.ts',
      'protocols/internal-protocol.ts',
      'security/request-gate.ts',
      'security/spellcheck.ts',
      // Denies everything to the browser UI's default session.
      'security/permissions.ts',
      // Locks down the import sandbox's own partition, which no tab uses (D-087).
      'import/sandbox-view.ts',
    ])
    const sessionApi =
      /\.(setPermissionRequestHandler|setPermissionCheckHandler|setDevicePermissionHandler|setUserAgent|setSpellCheckerLanguages|setSpellCheckerEnabled|setDisplayMediaRequestHandler|setCertificateVerifyProc|setProxy)\(|\.on\('will-download'|\bwebRequest\.on[A-Z]|\bprotocol\.handle\(/g
    const offenders = files
      .filter(({ name }) => !installers.has(name))
      .filter(({ text }) => count(text, sessionApi) > 0)
      .map(({ name }) => name)
    expect(offenders).toEqual([])
  })
})
