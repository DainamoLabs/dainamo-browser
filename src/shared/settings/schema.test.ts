import { describe, expect, it } from 'vitest'
import {
  SETTINGS,
  SETTING_KEYS,
  defaultSettings,
  isSettingKey,
  resolveSearchEngine,
} from './schema'

describe('settings schema', () => {
  it('has defaults that pass their own schemas', () => {
    for (const key of SETTING_KEYS) {
      expect(SETTINGS[key].schema.safeParse(SETTINGS[key].default).success, key).toBe(true)
    }
  })

  it('returns independent default objects', () => {
    const a = defaultSettings()
    const b = defaultSettings()
    expect(a).toEqual(b)
    expect(a['search.engine']).not.toBe(b['search.engine'])
  })

  it('recognises only known keys', () => {
    expect(isSettingKey('search.engine')).toBe(true)
    expect(isSettingKey('toString')).toBe(false)
    expect(isSettingKey('__proto__')).toBe(false)
  })

  it('validates search engines', () => {
    const { schema } = SETTINGS['search.engine']
    expect(schema.safeParse({ kind: 'preset', id: 'google' }).success).toBe(true)
    expect(schema.safeParse({ kind: 'preset', id: 'altavista' }).success).toBe(false)
    expect(
      schema.safeParse({ kind: 'custom', name: 'Kagi', template: 'https://kagi.com/search?q=%s' })
        .success,
    ).toBe(true)
    expect(
      schema.safeParse({ kind: 'custom', name: 'X', template: 'javascript:alert(%s)' }).success,
    ).toBe(false)
    expect(
      schema.safeParse({ kind: 'custom', name: ' ', template: 'https://a.example/?q=%s' }).success,
    ).toBe(false)
    expect(schema.safeParse({ kind: 'preset', id: 'google', extra: 1 }).success).toBe(false)
  })

  it('resolves search engines', () => {
    expect(resolveSearchEngine({ kind: 'preset', id: 'bing' }).name).toBe('Bing')
    expect(
      resolveSearchEngine({ kind: 'custom', name: 'Kagi', template: 'https://kagi.com/?q=%s' }),
    ).toEqual({ id: 'custom', name: 'Kagi', template: 'https://kagi.com/?q=%s' })
  })
})
