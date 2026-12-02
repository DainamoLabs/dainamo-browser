import { describe, expect, it } from 'vitest'
import { testFilterListUrls, testFilterRules } from './test-overrides'

const URLS =
  'easylist=http://127.0.0.1:4100/easylist.txt,easyprivacy=http://127.0.0.1:4100/easyprivacy.txt'

describe('e2e filter overrides (D-099)', () => {
  it('reads test rules in unpackaged builds only, bounded', () => {
    const env = { DAINAMO_E2E_FILTER_RULES: '||tracker.test^' }
    expect(testFilterRules(env, false)).toBe('||tracker.test^')
    expect(testFilterRules(env, true)).toBeUndefined()
    expect(testFilterRules({}, false)).toBeUndefined()
    expect(
      testFilterRules({ DAINAMO_E2E_FILTER_RULES: 'x'.repeat(16 * 1024 + 1) }, false),
    ).toBeUndefined()
  })

  it('reads loopback list URLs for both lists in unpackaged builds only', () => {
    expect(testFilterListUrls({ DAINAMO_E2E_FILTER_LIST_URLS: URLS }, false)).toEqual(
      new Map([
        ['easylist', 'http://127.0.0.1:4100/easylist.txt'],
        ['easyprivacy', 'http://127.0.0.1:4100/easyprivacy.txt'],
      ]),
    )
    expect(testFilterListUrls({ DAINAMO_E2E_FILTER_LIST_URLS: URLS }, true)).toBeUndefined()
  })

  it.each([
    'easylist=http://127.0.0.1:4100/easylist.txt',
    'easylist=https://evil.example/x,easyprivacy=http://127.0.0.1:1/y',
    'easylist=http://localhost:1/x,easyprivacy=http://127.0.0.1:1/y',
    'other=http://127.0.0.1:1/x,easyprivacy=http://127.0.0.1:1/y',
    'easylist,easyprivacy',
    'easylist=http://127.0.0.1:1/x?y,easyprivacy=http://127.0.0.1:1/y',
  ])('refuses %s', (value) => {
    expect(testFilterListUrls({ DAINAMO_E2E_FILTER_LIST_URLS: value }, false)).toBeUndefined()
  })
})
