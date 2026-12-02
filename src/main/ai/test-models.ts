import type { ModelRegistry } from './model-registry-types'
import { createE2eModelRegistry } from './testing/fake-registry'

/** The environment variable that swaps in the e2e tests' fake models (D-119). */
export const FAKE_MODELS_ENV = 'DAINAMO_E2E_FAKE_MODELS'

/**
 * e2e only: `DAINAMO_E2E_FAKE_MODELS=local|remote|no-default|none` replaces the model
 * registry with deterministic fake providers (`local`: a local default model, `remote`: a
 * remote default one, `no-default`: no default; both are listed) or with none, so the chat
 * runs without a model server or an API key. Read only in unpackaged builds, like `DAINAMO_E2E_FAKE_SAFE_STORAGE` (D-109).
 */
export function testModelRegistry(
  env: Readonly<Record<string, string | undefined>>,
  isPackaged: boolean,
): ModelRegistry | undefined {
  if (isPackaged) return undefined
  const value = env[FAKE_MODELS_ENV]
  if (value === 'local' || value === 'remote' || value === 'none' || value === 'no-default') {
    return createE2eModelRegistry(value)
  }
  return undefined
}
