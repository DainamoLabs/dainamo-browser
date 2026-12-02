import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAiProviderRepository } from './ai-provider-repository'
import { openDatabase } from './database'
import { MIGRATIONS } from './migrations'
import { openTestDatabase, testLogger } from './testing'

const bytes = (text: string) => new TextEncoder().encode(text)
const provider = (id: string, at: number) => ({
  id,
  kind: 'ollama',
  name: id,
  baseUrl: 'http://127.0.0.1:11434',
  allowPrivateHttp: false,
  at,
})

describe('AI provider repository (migration 013, D-112)', () => {
  it('stores providers in order, with whether a key is set but never the key', async () => {
    const repository = createAiProviderRepository(openTestDatabase())
    await repository.insert(provider('ollama-000000000001', 1))
    await repository.insert(provider('ollama-000000000002', 2))
    expect(
      await repository.setKey(
        'ollama-000000000002',
        { encrypted: bytes('ENC'), origin: 'http://127.0.0.1:11434', hint: 'WXYZ' },
        3,
      ),
    ).toBe(true)
    const rows = await repository.all()
    expect(rows.map((row) => [row.id, row.enabled, row.hasKey, row.keyHint])).toEqual([
      ['ollama-000000000001', true, false, null],
      ['ollama-000000000002', true, true, 'WXYZ'],
    ])
    expect(JSON.stringify(rows)).not.toContain('ENC')
    expect(await repository.key('ollama-000000000002')).toEqual({
      encrypted: bytes('ENC'),
      origin: 'http://127.0.0.1:11434',
    })
  })

  it('keeps exactly one default model: setting one clears every other (D-110)', async () => {
    const repository = createAiProviderRepository(openTestDatabase())
    await repository.insert(provider('ollama-000000000001', 1))
    await repository.insert(provider('ollama-000000000002', 2))
    const state = async () =>
      (await repository.all()).map((row) => [row.isDefault, row.defaultModel])
    expect(await repository.setDefaultModel({ id: 'ollama-000000000001', model: 'a' }, 3)).toBe(
      true,
    )
    expect(await repository.setDefaultModel({ id: 'ollama-000000000002', model: 'b' }, 4)).toBe(
      true,
    )
    expect(await state()).toEqual([
      [false, null],
      [true, 'b'],
    ])
    expect(await repository.setDefaultModel({ id: 'missing', model: 'c' }, 5)).toBe(false)
    expect(await state()).toEqual([
      [false, null],
      [true, 'b'],
    ])
    expect(await repository.setDefaultModel(null, 6)).toBe(true)
    expect(await state()).toEqual([
      [false, null],
      [false, null],
    ])
  })

  it('updates, drops a key on request, and deletes the key with its provider', async () => {
    const repository = createAiProviderRepository(openTestDatabase())
    await repository.insert(provider('ollama-000000000001', 1))
    const key = { encrypted: bytes('K'), origin: 'http://127.0.0.1:11434', hint: null }
    await repository.setKey('ollama-000000000001', key, 2)
    expect(
      await repository.update(
        'ollama-000000000001',
        { baseUrl: 'http://127.0.0.1:9', enabled: false },
        3,
        true,
      ),
    ).toBe(true)
    const [row] = await repository.all()
    expect(row).toMatchObject({
      baseUrl: 'http://127.0.0.1:9',
      enabled: false,
      hasKey: false,
      updatedAt: 3,
    })
    await repository.setKey('ollama-000000000001', key, 4)
    expect(await repository.remove('ollama-000000000001')).toBe(true)
    expect(await repository.key('ollama-000000000001')).toBeUndefined()
    expect(await repository.remove('ollama-000000000001')).toBe(false)
    expect(await repository.update('missing', { name: 'x' }, 5, false)).toBe(false)
    expect(await repository.setKey('missing', key, 5)).toBe(false)
    expect(await repository.clearKey('missing')).toBe(false)
  })

  it('leaves no copy of a removed, replaced or cleared key in the database file or its log', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dainamo-ai-keys-'))
    try {
      const path = join(dir, 'profile.sqlite')
      const db = await openDatabase({ path, migrations: MIGRATIONS, log: testLogger() }, (d) => d)
      const repository = createAiProviderRepository(db)
      const blob = (name: string) => bytes(`${name}-${'x'.repeat(64)}`)
      const origin = 'https://api.example.com'
      for (const id of ['openai-000000000001', 'openai-000000000002', 'openai-000000000003']) {
        await repository.insert({ ...provider(id, 1), kind: 'openai' })
      }
      await repository.setKey(
        'openai-000000000001',
        { encrypted: blob('REMOVED-KEY'), origin, hint: null },
        1,
      )
      await repository.setKey(
        'openai-000000000002',
        { encrypted: blob('REPLACED-KEY'), origin, hint: null },
        1,
      )
      await repository.setKey(
        'openai-000000000003',
        { encrypted: blob('CLEARED-KEY'), origin, hint: null },
        1,
      )
      const onDisk = () =>
        [path, `${path}-wal`]
          .map((file) => (existsSync(file) ? readFileSync(file).toString('latin1') : ''))
          .join('')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      expect(onDisk()).toContain('REPLACED-KEY')

      await repository.remove('openai-000000000001')
      await repository.setKey(
        'openai-000000000002',
        { encrypted: blob('NEW-KEY'), origin, hint: null },
        2,
      )
      await repository.clearKey('openai-000000000003')
      const after = onDisk()
      for (const gone of ['REMOVED-KEY', 'REPLACED-KEY', 'CLEARED-KEY']) {
        expect(after).not.toContain(gone)
      }
      expect(after).toContain('NEW-KEY')
      db.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
