import { describe, expect, it } from 'vitest'
import {
  isSensitiveKey,
  MAX_DEPTH,
  MAX_STRING_LENGTH,
  redact,
  REDACTED,
  redactString,
  urlForLog,
} from './redact'

// Fake secrets are assembled at runtime so secret scanners don't flag this file.
const fake = {
  openai: `sk-${'a1B2c3D4'.repeat(4)}`,
  anthropic: `sk-ant-api03-${'Xy9_Zw8-'.repeat(5)}`,
  openaiProject: `sk-proj-${'Qw3rTy'.repeat(6)}`,
  google: `AIza${'S'.repeat(20)}${'y-_9'.repeat(3)}abc`,
  aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
  jwt: 'eyJ' + 'hbGciOiJIUzI1NiJ9.eyJ' + 'zdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl_-x',
  github: `ghp_${'R4nd0mT0k3n'.repeat(3)}`,
  githubPat: `github_pat_${'11ABCDEFG0'.repeat(3)}`,
}

describe('isSensitiveKey', () => {
  it.each([
    'password',
    'Password',
    'userPassword',
    'passwd',
    'pass',
    'secret',
    'clientSecret',
    'client_secret',
    'token',
    'access_token',
    'refresh_token',
    'id_token',
    'accessToken',
    'tokenCount',
    'apiKey',
    'api_key',
    'api-key',
    'x-api-key',
    'APIKEY',
    'authorization',
    'Authorization',
    'auth',
    'cookie',
    'Cookie',
    'set-cookie',
    'credential',
    'credentials',
    'privateKey',
    'private_key',
    'sessionId',
    'session_id',
    'SESSIONID',
    'username',
    'userName',
    'user_name',
  ])('treats %s as sensitive', (key) => {
    expect(isSensitiveKey(key)).toBe(true)
  })

  it.each([
    'sessions',
    'passive',
    'compass',
    'passenger',
    'author',
    'keyboard',
    'key',
    'title',
    'url',
    'sessionCount',
    'bypassCache',
  ])('does not treat %s as sensitive', (key) => {
    expect(isSensitiveKey(key)).toBe(false)
  })
})

describe('redact: keys', () => {
  it('redacts values under sensitive keys regardless of type', () => {
    expect(
      redact({
        password: 'hunter2',
        apiKey: 12345,
        headers: { Authorization: 'whatever', cookie: ['a=b'], 'x-api-key': { nested: 1 } },
        credentials: null,
      }),
    ).toEqual({
      password: REDACTED,
      apiKey: REDACTED,
      headers: { Authorization: REDACTED, cookie: REDACTED, 'x-api-key': REDACTED },
      credentials: REDACTED,
    })
  })

  it('redacts a sign-in answer whole, and its fields on their own (D-046)', () => {
    const answer = { tabId: 2, requestId: 5, credentials: { username: 'alice', password: 'pw' } }
    expect(redact(answer)).toEqual({ tabId: 2, requestId: 5, credentials: REDACTED })
    expect(redact({ ...answer.credentials, realm: 'Intranet' })).toEqual({
      username: REDACTED,
      password: REDACTED,
      realm: 'Intranet',
    })
  })

  it('keeps ordinary keys whose names merely contain a sensitive fragment', () => {
    const input = { sessions: 3, passive: true, compass: 'north', passenger: 'Ann' }
    expect(redact(input)).toEqual(input)
  })

  it('redacts sensitive keys inside nested objects and arrays', () => {
    expect(
      redact({
        providers: [
          { name: 'a', token: 't' },
          { name: 'b', settings: { secret: 's' } },
        ],
      }),
    ).toEqual({
      providers: [
        { name: 'a', token: REDACTED },
        { name: 'b', settings: { secret: REDACTED } },
      ],
    })
  })

  it('redacts sensitive string keys of a Map', () => {
    expect(
      redact(
        new Map<string, unknown>([
          ['token', 'abc'],
          ['tabId', 4],
        ]),
      ),
    ).toEqual({
      token: REDACTED,
      tabId: 4,
    })
  })
})

describe('redact: strings', () => {
  it.each(Object.entries(fake))('removes %s-style tokens', (_kind, secret) => {
    const result = redactString(`before ${secret} after`)
    expect(result).not.toContain(secret)
    expect(result).toBe(`before ${REDACTED} after`)
  })

  it('removes Bearer and Basic credentials', () => {
    expect(redactString('Authorization: Bearer abc.DEF-123_xyz~+/=')).toBe(
      `Authorization: Bearer ${REDACTED}`,
    )
    expect(redactString('Authorization: Basic dXNlcjpwYXNzd29yZA==')).toBe(
      `Authorization: Basic ${REDACTED}`,
    )
  })

  it('removes URL userinfo', () => {
    expect(redactString('fetching https://alice:s3cret@example.com/path')).toBe(
      `fetching https://${REDACTED}@example.com/path`,
    )
    expect(redactString('postgres://user@db.local:5432/app')).toBe(
      `postgres://${REDACTED}@db.local:5432/app`,
    )
  })

  it('drops the query and fragment of every absolute URL in a string', () => {
    expect(
      redactString(
        "ERR_NAME_NOT_RESOLVED (-105) loading 'https://clinic.example/search?q=diagnosis#top'",
      ),
    ).toBe("ERR_NAME_NOT_RESOLVED (-105) loading 'https://clinic.example/search'")
    expect(redactString('see wss://a.example/s?id=1 and blob:https://b.example/u#x')).toBe(
      'see wss://a.example/s and blob:https://b.example/u',
    )
    expect(redact(new Error("failed loading 'https://a.example/p?q=secret'"))).toMatchObject({
      message: "failed loading 'https://a.example/p'",
    })
  })

  it('redacts sensitive query parameters (outside absolute URLs) and keeps the others', () => {
    const url =
      '/v1/x?page=2&api_key=abc&token=def&key=ghi&password=jkl' +
      '&access_token=mno&auth=pqr&sig=stu&signature=vwx&lang=en#frag'
    expect(redactString(url)).toBe(
      '/v1/x?page=2' +
        `&api_key=${REDACTED}&token=${REDACTED}&key=${REDACTED}&password=${REDACTED}` +
        `&access_token=${REDACTED}&auth=${REDACTED}&sig=${REDACTED}&signature=${REDACTED}` +
        '&lang=en#frag',
    )
  })

  it('redacts sensitive form-encoded parameters', () => {
    expect(redactString('grant_type=refresh_token&refresh_token=abc&client_id=app')).toBe(
      `grant_type=refresh_token&refresh_token=${REDACTED}&client_id=app`,
    )
  })

  it('redacts sensitive pairs inside serialized JSON', () => {
    expect(redactString('body: {"user":"ann","password":"p\\"w","apiKey":"k"}')).toBe(
      `body: {"user":"ann","password":"${REDACTED}","apiKey":"${REDACTED}"}`,
    )
  })

  it('leaves ordinary text alone', () => {
    const text = 'Loaded https://example.com/search in 120ms (sk-short), page=2'
    expect(redactString(text)).toBe(text)
  })

  it('scrubs strings nested anywhere in a value', () => {
    expect(redact({ list: [`Bearer ${fake.jwt}`], note: fake.openai })).toEqual({
      list: [`Bearer ${REDACTED}`],
      note: REDACTED,
    })
  })

  it('truncates long strings with a suffix', () => {
    const result = redactString('x'.repeat(MAX_STRING_LENGTH + 123))
    expect(result).toBe(`${'x'.repeat(MAX_STRING_LENGTH)}…[truncated 123 chars]`)
  })

  it('scrubs before truncating so secrets at the cut are not leaked', () => {
    const result = redactString(`${'x'.repeat(MAX_STRING_LENGTH - 10)} ${fake.openai}`)
    expect(result).not.toContain(fake.openai.slice(0, 10))
  })
})

describe('redact: errors', () => {
  it('serializes errors with a scrubbed message, stack and cause', () => {
    const cause = new TypeError(`bad key ${fake.github}`)
    const error = new Error(`request to https://u:p@host/x?token=abc failed`, { cause })
    const result = redact(error) as Record<string, unknown>

    expect(result.name).toBe('Error')
    expect(result.message).toBe(`request to https://${REDACTED}@host/x?token=${REDACTED} failed`)
    expect(typeof result.stack).toBe('string')
    expect(JSON.stringify(result)).not.toContain('token=abc')
    expect(result.cause).toMatchObject({ name: 'TypeError', message: `bad key ${REDACTED}` })
  })

  it('keeps useful own properties such as code, redacting sensitive ones', () => {
    const error = Object.assign(new Error('nope'), { code: 'ENOENT', accessToken: 'abc' })
    expect(redact(error)).toMatchObject({ code: 'ENOENT', accessToken: REDACTED })
  })
})

describe('redact: structure', () => {
  it('replaces cycles but keeps shared references', () => {
    const shared = { id: 1 }
    const node: Record<string, unknown> = { a: shared, b: shared }
    node.self = node
    expect(redact(node)).toEqual({ a: { id: 1 }, b: { id: 1 }, self: '[Circular]' })
  })

  it('replaces error cause cycles', () => {
    const error = new Error('loop')
    error.cause = error
    expect(redact(error)).toMatchObject({ message: 'loop', cause: '[Circular]' })
  })

  it(`stops at ${MAX_DEPTH} levels of nesting`, () => {
    let value: Record<string, unknown> = { leaf: true }
    for (let i = 0; i < MAX_DEPTH + 2; i++) value = { child: value }
    let walked = redact(value)
    let levels = 0
    while (typeof walked === 'object' && walked !== null && 'child' in walked) {
      walked = walked.child
      levels++
    }
    expect(levels).toBe(MAX_DEPTH)
    expect(walked).toBe('[MaxDepth]')
  })

  it('converts non-JSON values', () => {
    const fn = (): number => 1
    expect(
      redact({
        when: new Date('2026-01-02T03:04:05.000Z'),
        big: 10n,
        set: new Set([1, 'two']),
        map: new Map<unknown, unknown>([[1, 'one']]),
        fn,
        sym: Symbol('s'),
        missing: undefined,
        nan: Number.NaN,
        bytes: new Uint8Array(4),
        list: [undefined, fn],
      }),
    ).toEqual({
      when: '2026-01-02T03:04:05.000Z',
      big: '10',
      set: [1, 'two'],
      map: [[1, 'one']],
      nan: 'NaN',
      bytes: '[Uint8Array 4 bytes]',
      list: [null, '[Function]'],
    })
  })

  it('returns a JSON-safe copy without mutating the input', () => {
    const input = { password: 'x', nested: { ok: 1 } }
    const result = redact(input)
    expect(input.password).toBe('x')
    expect(result).not.toBe(input)
    expect(JSON.parse(JSON.stringify(result))).toEqual(result)
  })

  it('handles primitives at the top level', () => {
    expect(redact(undefined)).toBeUndefined()
    expect(redact(null)).toBeNull()
    expect(redact(42)).toBe(42)
    expect(redact(fake.aws)).toBe(REDACTED)
  })
})

describe('security review regressions', () => {
  it('redacts tokens in URL fragments (OAuth implicit flow)', () => {
    const out = redactString('https://app.example/cb#access_token=ya29.SECRET&token_type=Bearer')
    expect(out).not.toContain('ya29.SECRET')
    expect(redactString('https://x.example/#id_token=abc.def.ghi')).not.toContain('abc.def.ghi')
  })

  it.each(['code', 'sid', 'session', 'otp', 'ticket', 'api%5Fkey'])(
    'redacts the %s parameter',
    (name) => {
      expect(redactString(`/cb?${name}=SECRETVALUE&page=2`)).toBe(`/cb?${name}=[REDACTED]&page=2`)
    },
  )

  it('redacts Slack tokens and webhook URLs', () => {
    expect(redactString('token xoxb-1234567890-abcdefghij')).not.toContain('xoxb-1234567890')
    expect(redactString('https://hooks.slack.com/services/T000/B000/XXXXSECRET')).not.toContain(
      'XXXXSECRET',
    )
  })
})

describe('model provider secrets (P2-1)', () => {
  it('redacts provider key headers and keeps the API version', () => {
    expect(
      redact({
        headers: {
          authorization: `Bearer ${fake.openaiProject}`,
          'x-api-key': fake.anthropic,
          'x-goog-api-key': fake.google,
          'anthropic-version': '2026-10-21',
        },
      }),
    ).toEqual({
      headers: {
        authorization: REDACTED,
        'x-api-key': REDACTED,
        'x-goog-api-key': REDACTED,
        'anthropic-version': '2026-10-21',
      },
    })
  })

  it.each([
    ['openai', fake.openai],
    ['openaiProject', fake.openaiProject],
    ['anthropic', fake.anthropic],
    ['google', fake.google],
  ])('redacts a %s key in text and in errors', (_name, secret) => {
    expect(redactString(`invalid key ${secret} (Authorization: Bearer ${secret})`)).not.toContain(
      secret,
    )
    expect(JSON.stringify(redact({ error: new Error(`401 for ${secret}`) }))).not.toContain(secret)
  })
})

describe('urlForLog', () => {
  it('keeps origin and path only', () => {
    expect(urlForLog('https://user:pw@example.com:8443/a/b?token=x#frag')).toBe(
      'https://example.com:8443/a/b',
    )
    expect(urlForLog('dainamo://settings/search?q=1')).toBe('dainamo://settings/search')
  })

  it('reduces opaque and unparseable URLs', () => {
    expect(urlForLog('data:text/html,<script>secret</script>')).toBe('data:…')
    expect(urlForLog('javascript:alert(1)')).toBe('javascript:…')
    expect(urlForLog('not a url')).toBe('[unparseable URL]')
  })
})
