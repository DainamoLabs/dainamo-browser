import { describe, expect, it } from 'vitest'
import {
  cleanHubConfigName,
  cleanHubReason,
  HUB_REFRESH_MAX_READS,
  HUB_REFRESH_MS,
  hubConfirmText,
  hubControlProblem,
  hubRefreshStep,
  hubUpstreamLocation,
  isHubConfigId,
  MAX_HUB_CONFIG_NAME_LENGTH,
  MAX_HUB_REASON_LENGTH,
} from './llm-hub'

describe('LLM Hub text (P2-5, D-131)', () => {
  it.each([
    ['3f2b9a1c-7d4e-4b8a-9c1d-2e3f4a5b6c7d', true],
    ['qwen-7b_q4.k_m', true],
    ['.', false],
    ['..', false],
    ['a/b', false],
    ['..%2f', false],
    ['a b', false],
    ['', false],
    ['x'.repeat(129), false],
    ['\u202eevil', false],
    // Literal route segments of the hub under /api/configs/.
    ['export', false],
    ['import', false],
    ['exports', true],
  ])('accepts %j as a config id: %s', (id, valid) => {
    expect(isHubConfigId(id)).toBe(valid)
  })

  it("keeps only the text before the colon of the hub's messages that end in a path", () => {
    expect(cleanHubReason('Model file does not exist: /Users/me/models/secret-project.gguf')).toBe(
      'Model file does not exist',
    )
    expect(cleanHubReason('MMProj file does not exist: C:\\Users\\Jo Smith\\mm.gguf')).toBe(
      'MMProj file does not exist',
    )
  })

  it.each([
    ["error: failed to open '~/llm/x.gguf' (errno 2)", "error: failed to open '…' (errno 2)"],
    ['cannot open C:\\Users\\me\\models\\m.gguf now', 'cannot open … now'],
    // Spaces inside a path: up to a known extension, or the end of the line.
    [
      'failed to load /Users/John Smith/models/llama 3.gguf, aborting',
      'failed to load …, aborting',
    ],
    ['cannot open C:\\Users\\John Smith\\models\\big model.gguf', 'cannot open …'],
    ['no access to /Users/John Smith/models dir', 'no access to …'],
    ['read \\\\nas\\share\\models\\q.gguf failed', 'read … failed'],
    ['bad config {/etc/llmhub/x.json}', 'bad config {…}'],
    ['bad path <C:/models/x.gguf>', 'bad path <…>'],
    ['open file:///home/me/m.gguf: denied', 'open …: denied'],
    ['open %USERPROFILE%\\models\\m.gguf now', 'open … now'],
    ['open $HOME/models/m.gguf now', 'open … now'],
    ['open ${HOME}/models/m.gguf now', 'open … now'],
    ['open ./models/m.gguf and ../other.bin too', 'open … and … too'],
    // An invisible character before the slash does not hide the path.
    ['failed to open \u200b/Users/me/secret.gguf', 'failed to open …'],
    ['failed to open \u2066/Users/me/secret.gguf\u2069', 'failed to open …'],
    // Each line is redacted on its own; the lines are joined.
    ['loading /Users/me/a b/m.gguf\nsrv done', 'loading … srv done'],
    // Not paths.
    ['Port 127.0.0.1:8080 is already in use.', 'Port 127.0.0.1:8080 is already in use.'],
    ['42 tokens/s and/or more', '42 tokens/s and/or more'],
  ])('redacts the paths in %j', (text, shown) => {
    expect(cleanHubReason(text)).toBe(shown)
  })

  it('removes bidi, zero-width and control characters and bounds the length', () => {
    expect(cleanHubReason('CUDA\u202e error\u200b\n\tout of memory')).toBe(
      'CUDA error out of memory',
    )
    const long = cleanHubReason('x'.repeat(100_000))
    expect(long).toHaveLength(MAX_HUB_REASON_LENGTH)
    expect(long?.endsWith('…')).toBe(true)
    expect(cleanHubReason(' \u200b ')).toBeNull()
  })

  it.each([
    ['127.0.0.1', 'local'],
    ['127.0.0.2', 'local'],
    ['LOCALHOST', 'local'],
    ['::1', 'local'],
    ['0.0.0.0', 'local'],
    ['::', 'local'],
    ['', 'local'],
    ['192.168.1.4', 'remote'],
    ['fe80::1', 'remote'],
    ['gpu.lan', 'remote'],
    ['example.com', 'remote'],
    ['x'.repeat(256), 'remote'],
  ])('places a config whose host is %j as %s', (host, location) => {
    expect(hubUpstreamLocation(host)).toBe(location)
  })

  it('re-reads while focused and visible, pauses otherwise, and stops after about 5 minutes', () => {
    expect(hubRefreshStep({ reads: 0, focused: true, visible: true })).toBe('read')
    expect(hubRefreshStep({ reads: 3, focused: false, visible: true })).toBe('pause')
    expect(hubRefreshStep({ reads: 3, focused: true, visible: false })).toBe('pause')
    expect(hubRefreshStep({ reads: HUB_REFRESH_MAX_READS - 1, focused: true, visible: true })).toBe(
      'read',
    )
    expect(hubRefreshStep({ reads: HUB_REFRESH_MAX_READS, focused: true, visible: true })).toBe(
      'expire',
    )
    expect(hubRefreshStep({ reads: HUB_REFRESH_MAX_READS, focused: false, visible: true })).toBe(
      'expire',
    )
    const minutes = (HUB_REFRESH_MAX_READS * HUB_REFRESH_MS) / 60_000
    expect(minutes).toBeGreaterThanOrEqual(4.5)
    expect(minutes).toBeLessThanOrEqual(5.5)
  })

  it('words the confirmations, saying when an answer streams', () => {
    expect(hubConfirmText('Qwen', 'start', false)).toBe(
      'Start Qwen? This loads the model into memory or the GPU.',
    )
    expect(hubConfirmText('Qwen', 'restart', false)).toMatch(/^Restart Qwen\?/)
    expect(hubConfirmText('Qwen', 'restart', true)).toMatch(
      /^An answer is streaming from Qwen\. Restart it anyway\?/,
    )
    expect(hubConfirmText('Qwen', 'stop', true)).toBe(
      'An answer is streaming from Qwen. Stop it anyway?',
    )
  })

  it('cleans names and falls back to the id', () => {
    expect(cleanHubConfigName('\u202eQwen\u2066 7B', 'id-1')).toBe('Qwen 7B')
    expect(cleanHubConfigName('\u200b', 'id-1')).toBe('id-1')
    expect(cleanHubConfigName('n'.repeat(10_000), 'id-1')).toHaveLength(MAX_HUB_CONFIG_NAME_LENGTH)
  })

  it('words the outcomes of a control that did not happen', () => {
    expect(hubControlProblem({ outcome: 'done' })).toBeNull()
    expect(
      hubControlProblem({ outcome: 'needs-confirmation', confirmation: 'a', streaming: false }),
    ).toBeNull()
    expect(hubControlProblem({ outcome: 'too-soon' })).toMatch(/moment/)
    expect(hubControlProblem({ outcome: 'refused', reason: 'Port in use' })).toBe(
      'LLM Hub refused: Port in use',
    )
    expect(hubControlProblem({ outcome: 'error', message: 'Couldn’t reach it.' })).toBe(
      'Couldn’t reach it.',
    )
  })
})
