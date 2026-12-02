import { describe, expect, it } from 'vitest'
import { endpointOriginOf, PROVIDER_PRESETS, type ProviderKind } from '@shared/ai-providers'
import { createOsCipher, createTestCipher, type LoginCipher } from '../passwords/login-cipher'
import { createAiProviderRepository } from '../storage/ai-provider-repository'
import { openTestDatabase } from '../storage/testing'
import { createProviderStore, type ProviderStore } from './provider-store'

const KEY = 'sk-proj-abcdefghijklmnop1234'

/** The key as the provider's own adapter asks for it (bound to its current origin). */
const keyOf = (store: ProviderStore, id: string) =>
  store.apiKey(id, endpointOriginOf(store.get(id)?.baseUrl ?? ''))

function logStub() {
  const lines: string[] = []
  const write = (message: string, context?: unknown) => {
    lines.push(`${message} ${JSON.stringify(context ?? {})}`)
  }
  return { lines, info: write, warn: write, error: write }
}

async function storeWith(cipher: LoginCipher = createTestCipher(), db = openTestDatabase()) {
  let next = 0
  const log = logStub()
  const store = await createProviderStore({
    repository: createAiProviderRepository(db),
    cipher,
    fixedBaseUrl: (kind: ProviderKind) => PROVIDER_PRESETS[kind].defaultBaseUrl,
    newId: (kind) => `${kind}-${(next++).toString(16).padStart(12, '0')}`,
    now: () => 1000,
    log,
  })
  return { store, log, db }
}

/** safeStorage on Linux with the given backend (as in the password manager's tests). */
function linuxCipher(backend: string) {
  return createOsCipher(
    {
      isAsyncEncryptionAvailable: () => Promise.resolve(true),
      encryptStringAsync: (text) => Promise.resolve(Buffer.from(`v11${text}`)),
      decryptStringAsync: (data) =>
        Promise.resolve({ result: data.toString().slice(3), shouldReEncrypt: false }),
      getSelectedStorageBackend: () => backend,
    },
    'linux',
  )
}

describe('provider store (D-112)', () => {
  it('adds a provider with its preset address and name; nothing is contacted', async () => {
    const { store } = await storeWith()
    const added = await store.add({ kind: 'ollama', allowPrivateHttp: false })
    expect(added).toMatchObject({
      outcome: 'added',
      provider: {
        kind: 'ollama',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434',
        enabled: true,
        network: 'this-device',
        location: 'local',
        hasKey: false,
      },
    })
  })

  it('applies the address policy: https anywhere, http only here or on confirmed LAN', async () => {
    const { store } = await storeWith()
    const add = (baseUrl: string, allowPrivateHttp = false) =>
      store.add({ kind: 'openai-compatible', baseUrl, allowPrivateHttp })
    expect(await add('http://models.example.com/v1')).toEqual({
      outcome: 'invalid-url',
      reason: 'insecure',
    })
    expect(await add('http://192.168.1.20:8080/v1')).toEqual({
      outcome: 'invalid-url',
      reason: 'needs-confirmation',
    })
    expect(await add('http://192.168.1.20:8080/v1', true)).toMatchObject({
      provider: { network: 'local-network', location: 'remote', allowPrivateHttp: true },
    })
    expect(await add('https://models.example.com/v1/')).toMatchObject({
      provider: { baseUrl: 'https://models.example.com/v1', network: 'internet' },
    })
    expect(await add('file:///etc/passwd')).toMatchObject({ reason: 'unsupported' })
  })

  it('keeps a cloud provider’s address fixed, whatever is asked', async () => {
    const { store } = await storeWith()
    const added = await store.add({
      kind: 'openai',
      baseUrl: 'https://evil.example/v1',
      allowPrivateHttp: false,
    })
    expect(added).toMatchObject({ provider: { baseUrl: 'https://api.openai.com/v1' } })
    if (added.outcome !== 'added') throw new Error('not added')
    await store.update(added.provider.id, { baseUrl: 'https://evil.example/v1' })
    expect(store.get(added.provider.id)?.baseUrl).toBe('https://api.openai.com/v1')
  })

  it('stores a key encrypted, shows only its last four characters, never logs it', async () => {
    const { store, log, db } = await storeWith()
    const added = await store.add({ kind: 'anthropic', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    const id = added.provider.id
    expect(await store.setKey(id, KEY)).toEqual({ outcome: 'saved' })
    expect(store.get(id)).toMatchObject({ hasKey: true, keyHint: '1234' })
    expect(JSON.stringify(store.list())).not.toContain(KEY)
    expect(await keyOf(store, id)).toBe(KEY)
    const raw = db.prepare('SELECT key_encrypted FROM ai_provider_keys').get()
    expect(new TextDecoder().decode(raw?.key_encrypted as Uint8Array)).not.toContain(KEY)
    expect(log.lines.join('\n')).not.toContain(KEY)
  })

  it('refuses keys that are not key-shaped and keys for kinds without one', async () => {
    const { store } = await storeWith()
    const openai = await store.add({ kind: 'openai', allowPrivateHttp: false })
    const ollama = await store.add({ kind: 'ollama', allowPrivateHttp: false })
    if (openai.outcome !== 'added' || ollama.outcome !== 'added') throw new Error('not added')
    expect(await store.setKey(openai.provider.id, 'has space')).toEqual({ outcome: 'invalid' })
    expect(await store.setKey(openai.provider.id, 'a\r\nb')).toEqual({ outcome: 'invalid' })
    expect(await store.setKey(ollama.provider.id, KEY)).toEqual({ outcome: 'not-needed' })
    expect(await store.setKey('missing', KEY)).toEqual({ outcome: 'missing' })
  })

  it('refuses to store a key on Linux without a keyring (D17)', async () => {
    const { store, db } = await storeWith(linuxCipher('basic_text'))
    expect(await store.keyStorage()).toMatchObject({ available: false, reason: 'no-keyring' })
    const added = await store.add({ kind: 'gemini', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    expect(await store.setKey(added.provider.id, KEY)).toEqual({
      outcome: 'unavailable',
      reason: 'no-keyring',
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_provider_keys').get()?.n).toBe(0)
    const { store: withKeyring } = await storeWith(linuxCipher('gnome_libsecret'))
    expect(await withKeyring.keyStorage()).toMatchObject({ available: true })
  })

  it('binds a key to its origin: moving the provider elsewhere deletes it', async () => {
    const { store } = await storeWith()
    const added = await store.add({
      kind: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      allowPrivateHttp: false,
    })
    if (added.outcome !== 'added') throw new Error('not added')
    const id = added.provider.id
    await store.setKey(id, KEY)
    // Same origin, another path: the key stays.
    expect(await store.update(id, { baseUrl: 'http://127.0.0.1:1234/api/v1' })).toMatchObject({
      keyRemoved: false,
    })
    expect(await keyOf(store, id)).toBe(KEY)
    // Another origin: the key goes.
    expect(await store.update(id, { baseUrl: 'https://models.example.com/v1' })).toMatchObject({
      outcome: 'updated',
      keyRemoved: true,
      provider: { hasKey: false },
    })
    expect(await keyOf(store, id)).toBeNull()
  })

  it('never returns a key stored for another origin', async () => {
    const { store, db } = await storeWith()
    const added = await store.add({ kind: 'lmstudio', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    await store.setKey(added.provider.id, KEY)
    db.prepare("UPDATE ai_provider_keys SET key_origin = 'https://elsewhere.example'").run()
    expect(await keyOf(store, added.provider.id)).toBeNull()
  })

  it('reports a key it cannot decrypt as such, without the key', async () => {
    const cipher = createTestCipher()
    const broken: LoginCipher = { ...cipher, decrypt: () => Promise.reject(new Error('bad')) }
    const { store } = await storeWith(broken)
    const added = await store.add({ kind: 'openai', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    await store.setKey(added.provider.id, KEY)
    await expect(keyOf(store, added.provider.id)).rejects.toMatchObject({
      code: 'unauthorized',
      message: expect.stringContaining('decrypt') as string,
    })
  })

  it('sets one default model, removes it with its provider, and notifies', async () => {
    const { store } = await storeWith()
    let changes = 0
    const unsubscribe = store.onChange(() => {
      changes += 1
    })
    const a = await store.add({ kind: 'ollama', allowPrivateHttp: false })
    const b = await store.add({ kind: 'lmstudio', allowPrivateHttp: false })
    if (a.outcome !== 'added' || b.outcome !== 'added') throw new Error('not added')
    expect(await store.setDefaultModel({ providerId: a.provider.id, modelId: 'llama3.2:3b' })).toBe(
      true,
    )
    expect(await store.setDefaultModel({ providerId: b.provider.id, modelId: 'qwen' })).toBe(true)
    // Exactly one default: the earlier provider's model was cleared.
    expect(store.list().map((p) => [p.isDefault, p.defaultModel])).toEqual([
      [false, null],
      [true, 'qwen'],
    ])
    expect(await store.setDefaultModel({ providerId: 'missing', modelId: 'x' })).toBe(false)
    expect(await store.setDefaultModel({ providerId: a.provider.id, modelId: 'a\nb' })).toBe(false)
    expect(await store.remove(b.provider.id)).toBe(true)
    expect(store.list().some((p) => p.isDefault)).toBe(false)
    expect(changes).toBeGreaterThanOrEqual(5)
    unsubscribe()
  })

  it('cleans names and bumps the revision when the connection changes', async () => {
    const { store } = await storeWith()
    const added = await store.add({
      kind: 'ollama',
      name: '  My\u202e box\u0000 ',
      allowPrivateHttp: false,
    })
    if (added.outcome !== 'added') throw new Error('not added')
    expect(added.provider.name).toBe('My box')
    const id = added.provider.id
    await store.update(id, { name: 'Renamed' })
    expect(store.get(id)?.revision).toBe(0)
    await store.update(id, { enabled: false })
    expect(store.get(id)).toMatchObject({ enabled: false, revision: 1 })
  })

  it('clears the default with null', async () => {
    const { store } = await storeWith()
    const a = await store.add({ kind: 'ollama', allowPrivateHttp: false })
    if (a.outcome !== 'added') throw new Error('not added')
    await store.setDefaultModel({ providerId: a.provider.id, modelId: 'm' })
    expect(await store.setDefaultModel(null)).toBe(true)
    expect(store.list()).toMatchObject([{ isDefault: false, defaultModel: null }])
  })

  it('asks again for plain http when the host changes (L2)', async () => {
    const { store } = await storeWith()
    const added = await store.add({
      kind: 'lmstudio',
      baseUrl: 'http://192.168.1.20:1234/v1',
      allowPrivateHttp: true,
    })
    if (added.outcome !== 'added') throw new Error('not added')
    const id = added.provider.id
    // Same host, another path: the confirmation still holds.
    expect(await store.update(id, { baseUrl: 'http://192.168.1.20:1234/api/v1' })).toMatchObject({
      outcome: 'updated',
      provider: { allowPrivateHttp: true },
    })
    // Another host: refused until confirmed for it.
    expect(await store.update(id, { baseUrl: 'http://192.168.1.30:1234/v1' })).toEqual({
      outcome: 'invalid-url',
      reason: 'needs-confirmation',
    })
    expect(
      await store.update(id, { baseUrl: 'http://192.168.1.30:1234/v1', allowPrivateHttp: true }),
    ).toMatchObject({ outcome: 'updated', provider: { allowPrivateHttp: true } })
    // Moving to this device drops the confirmation; moving back needs a new one.
    await store.update(id, { baseUrl: 'http://127.0.0.1:1234/v1' })
    expect(store.get(id)?.allowPrivateHttp).toBe(false)
    expect(await store.update(id, { baseUrl: 'http://192.168.1.30:1234/v1' })).toMatchObject({
      reason: 'needs-confirmation',
    })
  })

  it('gives a key only to its own origin (L8)', async () => {
    const { store } = await storeWith()
    const added = await store.add({ kind: 'openai', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    await store.setKey(added.provider.id, KEY)
    expect(await store.apiKey(added.provider.id, 'https://api.openai.com')).toBe(KEY)
    expect(await store.apiKey(added.provider.id, 'https://evil.example')).toBeNull()
    expect(await store.apiKey(added.provider.id, null)).toBeNull()
  })

  it('persists across a restart (a new store on the same database)', async () => {
    const db = openTestDatabase()
    const { store } = await storeWith(createTestCipher(), db)
    const added = await store.add({ kind: 'openai', allowPrivateHttp: false })
    if (added.outcome !== 'added') throw new Error('not added')
    await store.setKey(added.provider.id, KEY)
    const { store: again } = await storeWith(createTestCipher(), db)
    expect(again.list()).toMatchObject([{ id: added.provider.id, hasKey: true, keyHint: '1234' }])
    expect(await keyOf(again, added.provider.id)).toBe(KEY)
  })
})
