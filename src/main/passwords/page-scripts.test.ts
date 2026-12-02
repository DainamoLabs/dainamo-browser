import { runInNewContext, Script } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  CAPTURE_INSTALL_SCRIPT,
  CAPTURE_PEEK_SCRIPT,
  CAPTURE_TAKE_SCRIPT,
  CHOOSE_LOGIN_FUNCTION,
  capturedLoginAnswer,
  fillAnswer,
  fillScript,
  LOGIN_FORM_SHOWN_SCRIPT,
} from './page-scripts'
import { fakeDocument, runPageScript, type FakeDocument } from './page-testing'

interface Field {
  readonly kind: 'password' | 'text'
  readonly value: string
  readonly autocomplete?: string
}

/** The page-side chooser, run as the page scripts run it (a plain function, no imports). */
function chooseLogin(fields: readonly Field[], remembered?: string): unknown {
  return runInNewContext(`(${CHOOSE_LOGIN_FUNCTION})(fields, remembered)`, {
    fields,
    remembered,
  })
}

const text = (value: string, autocomplete = ''): Field => ({ kind: 'text', value, autocomplete })
const password = (value: string, autocomplete = ''): Field => ({
  kind: 'password',
  value,
  autocomplete,
})

describe('choosing the login from a form (capture heuristics)', () => {
  it('takes the password and the nearest text field before it', () => {
    expect(chooseLogin([text('search me'), text('alice'), password('pw')])).toEqual({
      username: 'alice',
      password: 'pw',
      isNew: false,
    })
  })

  it('prefers a field marked username or email', () => {
    expect(chooseLogin([text('a@x.example', 'email'), text('Alice'), password('pw')])).toEqual({
      username: 'a@x.example',
      password: 'pw',
      isNew: false,
    })
  })

  it('ignores empty fields and one-time codes', () => {
    expect(chooseLogin([text('alice'), text(''), password('123456', 'one-time-code')])).toBeNull()
    expect(chooseLogin([text('alice'), password('')])).toBeNull()
    expect(chooseLogin([text('alice'), text('9876', 'one-time-code'), password('pw')])).toEqual({
      username: 'alice',
      password: 'pw',
      isNew: false,
    })
  })

  it('takes the new password of a change form', () => {
    expect(
      chooseLogin([
        text('alice'),
        password('old', 'current-password'),
        password('new', 'new-password'),
        password('new', 'new-password'),
      ]),
    ).toEqual({ username: 'alice', password: 'new', isNew: true })
    // Unmarked: two equal last fields are a new password and its confirmation.
    expect(chooseLogin([text('bob'), password('new2'), password('new2')])).toEqual({
      username: 'bob',
      password: 'new2',
      isNew: true,
    })
    // Unmarked and different: the first is the current password.
    expect(chooseLogin([text('bob'), password('a'), password('b')])).toEqual({
      username: 'bob',
      password: 'a',
      isNew: false,
    })
  })

  it('uses the user name typed earlier on a two-step sign-in', () => {
    expect(chooseLogin([password('pw')], 'carol')).toEqual({
      username: 'carol',
      password: 'pw',
      isNew: false,
    })
    expect(chooseLogin([password('pw')])).toEqual({ username: '', password: 'pw', isNew: false })
  })
})

describe('page script answers are validated', () => {
  const valid = {
    origin: 'https://a.example',
    username: 'a',
    password: 'p',
    isNew: false,
    gone: false,
  }

  it('accepts a well-formed login', () => {
    expect(capturedLoginAnswer(valid)).toEqual(valid)
  })

  it.each([
    null,
    'x',
    42,
    {},
    { ...valid, password: '' },
    { ...valid, password: 7 },
    { ...valid, username: 'u'.repeat(1025) },
    { ...valid, password: 'p'.repeat(4097) },
    { ...valid, origin: 'o'.repeat(301) },
    { ...valid, isNew: 'no' },
    { ...valid, gone: undefined },
  ])('refuses %j', (value) => {
    expect(capturedLoginAnswer(value)).toBeNull()
  })

  it('knows the fill outcomes only', () => {
    expect(fillAnswer('filled')).toBe('filled')
    expect(fillAnswer('wrong-origin')).toBe('wrong-origin')
    expect(fillAnswer('ok')).toBeNull()
    expect(fillAnswer({})).toBeNull()
  })
})

/** A minimal document for the fill script: inputs in order, on `origin`. */
function runFill(document: FakeDocument, origin: string, user: string, pw: string) {
  return runPageScript(fillScript(origin, user, pw), document)
}

const A = 'https://a.example'
const values = (doc: FakeDocument) => doc.inputs.map((input) => input.value)

describe('page scripts', () => {
  it('are valid JavaScript', () => {
    for (const script of [
      CAPTURE_INSTALL_SCRIPT,
      CAPTURE_PEEK_SCRIPT,
      CAPTURE_TAKE_SCRIPT,
      LOGIN_FORM_SHOWN_SCRIPT,
    ]) {
      expect(() => new Script(script)).not.toThrow()
    }
  })

  it('fill the user name and password, as data, with input events', () => {
    const hostile = `'); globalThis.pwned = 1; ('\u2028</script>"\\\``
    const document = fakeDocument({ origin: A, inputs: ['search', 'email', 'password'] })
    expect(runFill(document, A, hostile, `${hostile}pw`)).toBe('filled')
    expect(values(document)).toEqual(['', hostile, `${hostile}pw`])
    expect(document.inputs[2]?.events).toEqual(['input', 'change'])
  })

  it('fill nothing in a document of another origin', () => {
    for (const other of ['http://a.example', 'https://a.example:444', 'https://b.a.example']) {
      const document = fakeDocument({ origin: other, inputs: ['text', 'password'] })
      expect(runFill(document, A, 'u', 'p')).toBe('wrong-origin')
      expect(values(document)).toEqual(['', ''])
    }
  })

  it('fill nothing in a document whose origin is opaque, whatever its URL', () => {
    // A `Content-Security-Policy: sandbox` page of a.example: its URL is a.example's, its
    // script is not a.example's.
    const document = fakeDocument({ origin: 'null', urlOrigin: A, inputs: ['text', 'password'] })
    expect(runFill(document, A, 'u', 'p')).toBe('wrong-origin')
    expect(values(document)).toEqual(['', ''])
    const detached = { ...fakeDocument({ origin: A, inputs: ['password'] }), defaultView: null }
    expect(runFill(detached, A, 'u', 'p')).toBe('wrong-origin')
  })

  it('say when there is no password field', () => {
    const document = fakeDocument({ origin: A, inputs: ['text'] })
    expect(runFill(document, A, 'u', 'p')).toBe('no-field')
    expect(document.inputs[0]?.value).toBe('')
  })

  it('fill a same-origin frame, never a frame of another origin or an opaque one', () => {
    const foreign = fakeDocument({ origin: 'https://evil.example', inputs: ['text', 'password'] })
    const sandboxed = fakeDocument({ origin: 'null', urlOrigin: A, inputs: ['text', 'password'] })
    const own = fakeDocument({ origin: A, inputs: ['text', 'password'] })
    // The foreign and sandboxed frames come first: the script must skip them, not stop.
    const top = fakeDocument({ origin: A, inputs: ['search'], frames: [foreign, sandboxed, own] })
    expect(runFill(top, A, 'u', 'p')).toBe('filled')
    expect(values(own)).toEqual(['u', 'p'])
    expect(values(foreign)).toEqual(['', ''])
    expect(values(sandboxed)).toEqual(['', ''])
    expect(values(top)).toEqual([''])
  })

  it('fill the focused field through same-origin frames only', () => {
    const own = fakeDocument({ origin: A, inputs: ['password'] })
    const second = fakeDocument({ origin: A, inputs: ['text', 'password'] })
    const top = fakeDocument({ origin: A, frames: [own, second] })
    // The user's focus is in the second frame: its form is filled, not the first one.
    top.activeElement = top.frames[1] ?? null
    second.activeElement = second.inputs[1] ?? null
    expect(runFill(top, A, 'u', 'p')).toBe('filled')
    expect(values(second)).toEqual(['u', 'p'])
    expect(values(own)).toEqual([''])

    // Focus in a frame of another origin is not followed; the page's own field is filled.
    const foreign = fakeDocument({ origin: 'https://evil.example', inputs: ['password'] })
    foreign.activeElement = foreign.inputs[0] ?? null
    const page = fakeDocument({ origin: A, inputs: ['password'], frames: [foreign] })
    page.activeElement = page.frames[0] ?? null
    expect(runFill(page, A, 'u', 'p')).toBe('filled')
    expect(values(page)).toEqual(['p'])
    expect(values(foreign)).toEqual([''])
  })

  it('ignore document.domain: a relaxed sibling subdomain frame is still another origin', () => {
    // b.a.example and a.example both set document.domain = 'a.example': each can read the
    // other's document, yet their origins (window.origin) stay their own.
    const sibling = fakeDocument({ origin: 'https://b.a.example', inputs: ['text', 'password'] })
    sibling.activeElement = sibling.inputs[1] ?? null
    const top = fakeDocument({ origin: A, frames: [sibling] })
    top.activeElement = top.frames[0] ?? null
    expect(runFill(top, A, 'u', 'p')).toBe('no-field')
    expect(values(sibling)).toEqual(['', ''])
  })

  it('install capture listeners on same-origin documents only, none on an opaque page', () => {
    const own = fakeDocument({ origin: A, inputs: ['password'] })
    const foreign = fakeDocument({ origin: 'https://evil.example', inputs: ['password'] })
    const top = fakeDocument({ origin: A, frames: [own, foreign] })
    runPageScript(CAPTURE_INSTALL_SCRIPT, top)
    expect(top.listeners).toContain('submit')
    expect(own.listeners).toContain('submit')
    expect(foreign.listeners).toEqual([])

    const sandboxed = fakeDocument({ origin: 'null', urlOrigin: A, frames: [own] })
    const ownAgain = fakeDocument({ origin: A, inputs: ['password'] })
    const opaqueTop = fakeDocument({ origin: 'null', urlOrigin: A, frames: [ownAgain] })
    runPageScript(CAPTURE_INSTALL_SCRIPT, sandboxed)
    runPageScript(CAPTURE_INSTALL_SCRIPT, opaqueTop)
    expect(sandboxed.listeners).toEqual([])
    expect(opaqueTop.listeners).toEqual([])
    expect(ownAgain.listeners).toEqual([])
  })

  it('tell whether a sign-in form is shown, on the page or a same-origin frame', () => {
    const shown = (doc: FakeDocument) => runPageScript(LOGIN_FORM_SHOWN_SCRIPT, doc)
    expect(shown(fakeDocument({ origin: A, inputs: ['text', 'password'] }))).toBe(true)
    expect(shown(fakeDocument({ origin: A, inputs: ['text'] }))).toBe(false)
    const framed = fakeDocument({
      origin: A,
      frames: [fakeDocument({ origin: A, inputs: ['password'] })],
    })
    expect(shown(framed)).toBe(true)
    const foreign = fakeDocument({
      origin: A,
      frames: [fakeDocument({ origin: 'https://evil.example', inputs: ['password'] })],
    })
    expect(shown(foreign)).toBe(false)
  })
})
