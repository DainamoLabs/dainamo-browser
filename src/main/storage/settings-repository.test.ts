import { describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/settings/schema'
import { createSettingsService } from '../services/settings'
import { InvalidSettingError, createSettingsRepository } from './settings-repository'
import { openTestDatabase, testLogger } from './testing'

const setup = () => {
  const db = openTestDatabase()
  const log = testLogger()
  return { db, log, repo: createSettingsRepository(db, log, () => 1000) }
}

describe('settings repository', () => {
  it('returns defaults for an empty profile', async () => {
    await expect(setup().repo.getAll()).resolves.toEqual(defaultSettings())
  })

  it('round-trips every kind of value', async () => {
    const { db, log, repo } = setup()
    await repo.set('search.engine', {
      kind: 'custom',
      name: 'Kagi',
      template: 'https://kagi.com/search?q=%s',
    })
    await repo.set('startup.behavior', 'restore')
    await repo.set('newTab.showShortcuts', false)
    await repo.set('downloads.directory', '/Users/me/Downloads')
    // A second repository on the same database stands in for the next launch.
    const reloaded = await createSettingsRepository(db, log).getAll()
    expect(reloaded).toEqual({
      ...defaultSettings(),
      'search.engine': { kind: 'custom', name: 'Kagi', template: 'https://kagi.com/search?q=%s' },
      'startup.behavior': 'restore',
      'newTab.showShortcuts': false,
      'downloads.directory': '/Users/me/Downloads',
    })
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('rejects invalid values and stores nothing', async () => {
    const { db, repo } = setup()
    await expect(
      repo.set('search.engine', { kind: 'custom', name: 'X', template: 'javascript:%s' }),
    ).rejects.toThrow(InvalidSettingError)
    // @ts-expect-error -- invalid on purpose: values from IPC are untyped at runtime
    await expect(repo.set('startup.behavior', 'explode')).rejects.toThrow(InvalidSettingError)
    expect(db.prepare('SELECT * FROM settings').all()).toEqual([])
  })

  it('falls back per key, and logs, when stored values are corrupt or invalid', async () => {
    const { db, log, repo } = setup()
    const insert = db.prepare('INSERT INTO settings VALUES (?, ?, 1)')
    insert.run('search.engine', '{not json')
    insert.run('startup.behavior', '"sometimes"')
    insert.run('newTab.showShortcuts', 'false')
    insert.run('removed.in.an.old.version', '1')

    const settings = await repo.getAll()
    expect(settings['search.engine']).toEqual(defaultSettings()['search.engine'])
    expect(settings['startup.behavior']).toBe('new-tab')
    expect(settings['newTab.showShortcuts']).toBe(false)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('invalid stored setting'), {
      key: 'search.engine',
      reason: 'not valid JSON',
    })
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('invalid stored setting'),
      expect.objectContaining({ key: 'startup.behavior' }),
    )
    expect(log.warn).toHaveBeenCalledTimes(2)
  })

  it('does not let stored JSON pollute prototypes or add keys', async () => {
    const { db, repo } = setup()
    db.prepare('INSERT INTO settings VALUES (?, ?, 1)').run('__proto__', '{"polluted":true}')
    db.prepare('INSERT INTO settings VALUES (?, ?, 1)').run(
      'search.engine',
      '{"kind":"preset","id":"google","__proto__":{"polluted":true}}',
    )
    const settings = await repo.getAll()
    expect(Object.keys(settings).sort()).toEqual(Object.keys(defaultSettings()).sort())
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(settings['search.engine']).toEqual(defaultSettings()['search.engine'])
  })

  it('resets a key to its default', async () => {
    const { repo } = setup()
    await repo.set('appearance.theme', 'light')
    await repo.reset('appearance.theme')
    expect((await repo.getAll())['appearance.theme']).toBe('dark')
  })
})

describe('settings service', () => {
  it('serves the loaded settings synchronously and notifies on change', async () => {
    const { log, repo } = setup()
    await repo.set('search.engine', { kind: 'preset', id: 'brave' })
    const service = await createSettingsService(repo, log)
    expect(service.get('search.engine')).toEqual({ kind: 'preset', id: 'brave' })

    const seen: string[] = []
    const off = service.onChange((key, settings) => {
      seen.push(`${key}=${JSON.stringify(settings[key])}`)
    })
    await service.set('newTab.showWallpaper', true)
    await service.reset('search.engine')
    off()
    await service.set('newTab.showWallpaper', false)
    expect(seen).toEqual([
      'newTab.showWallpaper=true',
      'search.engine={"kind":"preset","id":"duckduckgo"}',
    ])
    expect(service.current()['newTab.showWallpaper']).toBe(false)
  })

  it('keeps the old value when a write is rejected', async () => {
    const { log, repo } = setup()
    const service = await createSettingsService(repo, log)
    await expect(
      // @ts-expect-error -- invalid on purpose
      service.set('appearance.theme', 'neon'),
    ).rejects.toThrow(InvalidSettingError)
    expect(service.get('appearance.theme')).toBe('dark')
  })

  it('hands out frozen settings', async () => {
    const { log, repo } = setup()
    const service = await createSettingsService(repo, log)
    const engine = service.get('search.engine') as { id: string }
    expect(() => {
      engine.id = 'google'
    }).toThrow(TypeError)
    expect(Object.isFrozen(service.current())).toBe(true)
  })

  it('rejects keys that are not settings', async () => {
    const { repo } = setup()
    for (const key of ['__proto__', 'constructor', 'nope']) {
      // @ts-expect-error -- untyped keys from IPC
      await expect(repo.set(key, 1)).rejects.toThrow(InvalidSettingError)
      // @ts-expect-error -- untyped keys from IPC
      await expect(repo.reset(key)).rejects.toThrow(InvalidSettingError)
    }
  })
})
