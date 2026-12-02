import { describe, expect, it } from 'vitest'
import { FAKE_MODELS_ENV, testModelRegistry } from './test-models'

describe('e2e fake models (D-119)', () => {
  it('are never used by a packaged build', () => {
    for (const value of ['local', 'remote', 'none', 'no-default']) {
      expect(testModelRegistry({ [FAKE_MODELS_ENV]: value }, true)).toBeUndefined()
    }
  })

  it('are used by unpackaged builds only when asked for', () => {
    expect(testModelRegistry({}, false)).toBeUndefined()
    expect(testModelRegistry({ [FAKE_MODELS_ENV]: '1' }, false)).toBeUndefined()
    expect(testModelRegistry({ [FAKE_MODELS_ENV]: 'none' }, false)?.providers()).toEqual([])
    const local = testModelRegistry({ [FAKE_MODELS_ENV]: 'local' }, false)
    expect(local?.providers().map((provider) => [provider.id, provider.location])).toEqual([
      ['fake-local', 'local'],
      ['fake-cloud', 'remote'],
    ])
    expect(local?.defaultModel()).toEqual({ providerId: 'fake-local', modelId: 'fake-small' })
    const noDefault = testModelRegistry({ [FAKE_MODELS_ENV]: 'no-default' }, false)
    expect(noDefault?.providers()).toHaveLength(2)
    expect(noDefault?.defaultModel()).toBeNull()
    expect(testModelRegistry({ [FAKE_MODELS_ENV]: 'remote' }, false)?.defaultModel()).toEqual({
      providerId: 'fake-cloud',
      modelId: 'fake-large',
    })
  })
})
