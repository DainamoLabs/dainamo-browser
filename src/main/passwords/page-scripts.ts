import {
  MAX_LOGIN_ORIGIN_LENGTH,
  MAX_LOGIN_PASSWORD_LENGTH,
  MAX_LOGIN_USERNAME_LENGTH,
} from '@shared/passwords'

/**
 * The password manager's page scripts (D-105, D-106). Like D-082's unsaved-input check they
 * are fixed strings: no page-supplied code, run with `executeJavaScriptInIsolatedWorld` in a
 * world of their own, so page script cannot reach or change the built-ins, prototypes, DOM
 * wrappers or state they use (the page shares only the DOM). Only `fillScript` embeds data,
 * and only as JSON string literals.
 *
 * What they do:
 * - **Capture** (regular windows only): listeners for the user's own (trusted) input, submit,
 *   Enter and button clicks remember, in the isolated world's memory, the last login the user
 *   submitted on this document. The page cannot read that memory.
 * - **Peek / take**: return that login (and whether its password field has gone, the sign of
 *   a successful single-page-app login) to main, which validates it.
 * - **Fill** (only on the user's action in the browser UI): sets the user name and password
 *   fields of the document whose origin equals the login's, and same-origin frames; never
 *   another origin's frame.
 */

/** The isolated world of the password manager; used for nothing else (1081: D-082; 1095: D-098). */
export const PASSWORDS_WORLD_ID = 1104

/** Inputs looked at per document at most. */
export const MAX_SCANNED_INPUTS = 500

/** A remembered submission older than this is forgotten. */
export const CAPTURE_MAX_AGE_MS = 60_000

/**
 * Chooses the user name and password from a form's fields (in document order). Pure, so it
 * can be unit tested; part of every capture script.
 *
 * `fields`: `{ kind: 'password' | 'text', value, autocomplete, focused }`.
 * - Passwords: the non-empty password fields, ignoring one-time codes. With a field marked
 *   `new-password`, the last such one (sign-up, change); two equal last values are a new
 *   password and its confirmation; otherwise the first (current password).
 * - User name: a non-empty text field marked `username` (or `email`) before the password,
 *   else the nearest non-empty text field before it, else `remembered` (typed earlier on the
 *   same document: two-step sign-ins), else ''.
 */
export const CHOOSE_LOGIN_FUNCTION = `function chooseLogin(fields, remembered) {
  'use strict'
  const tokens = (field) => String(field.autocomplete || '').toLowerCase().split(/\\s+/)
  const isCode = (field) => tokens(field).includes('one-time-code')
  const passwords = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]
    if (field.kind === 'password' && field.value !== '' && !isCode(field)) passwords.push(i)
  }
  if (passwords.length === 0) return null
  let chosen = passwords[0]
  let isNew = false
  const marked = passwords.filter((i) => tokens(fields[i]).includes('new-password'))
  if (marked.length > 0) {
    chosen = marked[marked.length - 1]
    isNew = true
    // A confirmation field repeats the new password; the first of the pair is the one.
    if (marked.length > 1 && fields[marked[marked.length - 2]].value === fields[chosen].value) {
      chosen = marked[marked.length - 2]
    }
  } else if (passwords.length > 1) {
    const last = passwords[passwords.length - 1]
    const before = passwords[passwords.length - 2]
    if (fields[last].value === fields[before].value) {
      chosen = before
      isNew = true
    }
  }
  const first = passwords[0]
  let username = ''
  for (let i = first - 1; i >= 0; i--) {
    const field = fields[i]
    if (field.kind !== 'text' || field.value === '' || isCode(field)) continue
    const marks = tokens(field)
    if (marks.includes('username') || marks.includes('email')) {
      username = field.value
      break
    }
    if (username === '') username = field.value
  }
  if (username === '' && typeof remembered === 'string') username = remembered
  return { username, password: fields[chosen].value, isNew }
}`

/**
 * A document's origin as its own script has it (`window.origin`), or null: no window (a
 * detached document), or an opaque origin (`"null"`: a `Content-Security-Policy: sandbox`
 * page, a sandboxed frame, a data: document). Not `location.origin`, which is the URL's and
 * stays a site's origin in a sandboxed document whose script that site cannot trust. Both
 * ignore `document.domain`. Part of every page script.
 */
export const ORIGIN_OF_FUNCTION = `function originOf(doc) {
  try {
    const view = doc.defaultView
    const origin = view === null ? null : view.origin
    return typeof origin === 'string' && origin !== 'null' ? origin : null
  } catch (error) {
    return null
  }
}`

/**
 * Defines the capture state and helpers in the isolated world (once per document) and
 * installs the listeners on the document and its same-origin frames. Idempotent.
 */
const PRELUDE = `
const HTML = 'http://www.w3.org/1999/xhtml'
const LIMIT = ${MAX_SCANNED_INPUTS}
const MAX_AGE = ${CAPTURE_MAX_AGE_MS}
${CHOOSE_LOGIN_FUNCTION}
const TEXT_TYPES = ['text', 'email', 'tel', 'url', 'search']
const isInput = (el) =>
  el !== null && typeof el === 'object' && el.namespaceURI === HTML && el.localName === 'input'
const isPassword = (el) => isInput(el) && el.type === 'password'
const isText = (el) => isInput(el) && TEXT_TYPES.includes(el.type)
const shown = (el) => el.isConnected && !el.disabled && el.getClientRects().length > 0
${ORIGIN_OF_FUNCTION}
/** The document and same-origin frames (depth 3); cross-origin frames give no document. */
const documentsOf = (doc, origin, depth = 0, out = []) => {
  if (doc === null || origin === null || originOf(doc) !== origin) return out
  out.push(doc)
  if (depth >= 3) return out
  for (const frame of doc.querySelectorAll('iframe, frame')) {
    let inner = null
    try {
      inner = frame.contentDocument
    } catch (error) {
      inner = null
    }
    documentsOf(inner, origin, depth + 1, out)
  }
  return out
}
const state = (globalThis.__dainamoLogins ??= {
  typed: new WeakMap(),
  lastPassword: null,
  remembered: '',
  pending: null,
  installed: new WeakSet(),
})
const valueOf = (el) => (el.value !== '' ? el.value : (state.typed.get(el) ?? ''))
const describe = (el, focused) => ({
  kind: isPassword(el) ? 'password' : 'text',
  value: valueOf(el),
  autocomplete: el.getAttribute('autocomplete') || '',
  focused: el === focused,
})
/** The login the user submits from \`from\` (a form, a field or a button), or null. */
const snapshot = (from) => {
  const doc = from.ownerDocument
  const form = from.localName === 'form' ? from : (from.form ?? from.closest('form'))
  let scope = form
  if (scope === null || scope.querySelector('input[type=password]') === null) scope = doc
  const inputs = [...scope.querySelectorAll('input')].slice(0, LIMIT)
  const fields = inputs.filter((el) => isPassword(el) || (isText(el) && shown(el)))
  // A password field the page removed or emptied as it submitted (single-page apps).
  const last = state.lastPassword
  if (last !== null && !fields.includes(last) && last.ownerDocument === doc && valueOf(last) !== '') {
    fields.push(last)
  }
  const chosen = chooseLogin(fields.map((el) => describe(el, null)), state.remembered)
  if (chosen === null) return null
  const field = fields.find((el) => isPassword(el) && valueOf(el) === chosen.password) ?? null
  return { ...chosen, origin: originOf(doc), field, at: Date.now() }
}
const record = (from) => {
  const login = snapshot(from)
  if (login !== null) state.pending = login
}
const targetOf = (event) => {
  const path = event.composedPath()
  return path.length > 0 ? path[0] : event.target
}
const onInput = (event) => {
  if (!event.isTrusted) return
  const el = targetOf(event)
  if (isPassword(el)) {
    if (el.value !== '') state.typed.set(el, el.value)
    state.lastPassword = el
  } else if (isText(el) && el.value !== '') {
    state.remembered = el.value
  }
}
const onSubmit = (event) => {
  if (!event.isTrusted) return
  const el = targetOf(event)
  if (el !== null && el.localName === 'form') record(el)
}
const onKey = (event) => {
  if (!event.isTrusted || event.key !== 'Enter' || event.isComposing) return
  const el = targetOf(event)
  if (isPassword(el) || isText(el)) record(el)
}
const BUTTON_TYPES = ['submit', 'button', 'image']
const onClick = (event) => {
  if (!event.isTrusted) return
  const el = targetOf(event)
  if (el === null || typeof el.closest !== 'function') return
  const button = el.closest('button, input, [role=button]')
  if (button === null) return
  if (button.localName === 'input' && !BUTTON_TYPES.includes(button.type)) return
  record(button)
}
const install = (doc) => {
  if (state.installed.has(doc)) return
  state.installed.add(doc)
  doc.addEventListener('input', onInput, true)
  doc.addEventListener('change', onInput, true)
  doc.addEventListener('submit', onSubmit, true)
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('click', onClick, true)
}
for (const doc of documentsOf(document, originOf(document))) install(doc)
/**
 * The login the user is about to submit: the form of the password field they last typed
 * into (trusted input only, never a value the page filled in), or null.
 */
const candidate = () => {
  const last = state.lastPassword
  if (last === null || !last.isConnected || valueOf(last) === '') return null
  return snapshot(last)
}
/** The remembered login as main reads it (never the element). */
const report = (login) => {
  if (login === null || Date.now() - login.at > MAX_AGE) return null
  const field = login.field
  const gone = field === null || !field.isConnected || field.getClientRects().length === 0
  return {
    origin: login.origin,
    username: login.username,
    password: login.password,
    isNew: login.isNew,
    gone,
  }
}
`

/** Installs the capture listeners (at each page load of a regular window's web page). */
export const CAPTURE_INSTALL_SCRIPT = `(() => {
  'use strict'
  ${PRELUDE}
  return true
})()`

/** The last submitted login, else the one the user is typing (or null); nothing is cleared. */
export const CAPTURE_PEEK_SCRIPT = `(() => {
  'use strict'
  ${PRELUDE}
  return report(state.pending ?? candidate())
})()`

/** The last submitted login, forgotten by the page as it is read (or null). */
export const CAPTURE_TAKE_SCRIPT = `(() => {
  'use strict'
  ${PRELUDE}
  const login = report(state.pending)
  state.pending = null
  return login
})()`

/**
 * Whether the page (or a same-origin frame) shows a password field: after a sign-in's next
 * page loads on the login's origin, the sign of a failed sign-in (D-105). False for an
 * opaque-origin page.
 */
export const LOGIN_FORM_SHOWN_SCRIPT = `(() => {
  'use strict'
  ${PRELUDE}
  return documentsOf(document, originOf(document)).some((doc) =>
    [...doc.querySelectorAll('input')].slice(0, LIMIT).some((el) => isPassword(el) && shown(el)),
  )
})()`

/** A login the page reported: untrusted until main checks it against the tab. */
export interface CapturedLogin {
  readonly origin: string
  readonly username: string
  readonly password: string
  /** A sign-up or password change form (a new-password field). */
  readonly isNew: boolean
  /** Its password field left the page or was hidden (a single-page app signed in). */
  readonly gone: boolean
}

/** Validates a capture script's answer: a well-formed, bounded login, or null. */
export function capturedLoginAnswer(value: unknown): CapturedLogin | null {
  if (value === null || typeof value !== 'object') return null
  const { origin, username, password, isNew, gone } = value as Record<string, unknown>
  if (
    typeof origin !== 'string' ||
    origin.length > MAX_LOGIN_ORIGIN_LENGTH ||
    typeof username !== 'string' ||
    username.length > MAX_LOGIN_USERNAME_LENGTH ||
    typeof password !== 'string' ||
    password === '' ||
    password.length > MAX_LOGIN_PASSWORD_LENGTH ||
    typeof isNew !== 'boolean' ||
    typeof gone !== 'boolean'
  ) {
    return null
  }
  return { origin, username, password, isNew, gone }
}

export type FillAnswer = 'filled' | 'no-field' | 'wrong-origin'

/**
 * Fills `username` and `password` into the page, if the document is exactly on `origin`:
 * the focused login field's form, else the first visible password field of the document or
 * a same-origin frame (frames of another origin have no readable document, and each
 * document's origin is compared again). Sets the values and dispatches `input` and `change`
 * as typing would, so page frameworks see them. Never focuses, submits or reads anything
 * back.
 */
export function fillScript(origin: string, username: string, password: string): string {
  return `(() => {
  'use strict'
  const HTML = 'http://www.w3.org/1999/xhtml'
  const LIMIT = ${MAX_SCANNED_INPUTS}
  const ORIGIN = ${JSON.stringify(origin)}
  const USERNAME = ${JSON.stringify(username)}
  const PASSWORD = ${JSON.stringify(password)}
  const TEXT_TYPES = ['text', 'email', 'tel', 'url', 'search']
  const isInput = (el) =>
    el !== null && typeof el === 'object' && el.namespaceURI === HTML && el.localName === 'input'
  const isPassword = (el) => isInput(el) && el.type === 'password'
  const isText = (el) => isInput(el) && TEXT_TYPES.includes(el.type)
  const usable = (el) =>
    el.isConnected && !el.disabled && !el.readOnly && el.getClientRects().length > 0
  ${ORIGIN_OF_FUNCTION}
  // ORIGIN is never "null": main fills only http(s) origins it saved.
  if (originOf(document) !== ORIGIN) return 'wrong-origin'
  const docs = []
  const collect = (doc, depth) => {
    if (doc === null || originOf(doc) !== ORIGIN) return
    docs.push(doc)
    if (depth >= 3) return
    for (const frame of doc.querySelectorAll('iframe, frame')) {
      let inner = null
      try {
        inner = frame.contentDocument
      } catch (error) {
        inner = null
      }
      collect(inner, depth + 1)
    }
  }
  collect(document, 0)
  // The focused field, through same-origin frames.
  let focused = document.activeElement
  while (focused !== null && (focused.localName === 'iframe' || focused.localName === 'frame')) {
    let inner = null
    try {
      inner = focused.contentDocument
    } catch (error) {
      inner = null
    }
    if (inner === null || originOf(inner) !== ORIGIN) {
      focused = null
      break
    }
    focused = inner.activeElement
  }
  const inputsOf = (scope) => [...scope.querySelectorAll('input')].slice(0, LIMIT)
  let password = null
  if (focused !== null && (isPassword(focused) || isText(focused)) && usable(focused)) {
    const form = focused.form ?? focused.closest('form')
    const scope = form ?? focused.ownerDocument
    if (isPassword(focused)) password = focused
    else password = inputsOf(scope).find((el) => isPassword(el) && usable(el)) ?? null
  }
  if (password === null) {
    for (const doc of docs) {
      const candidates = inputsOf(doc).filter((el) => isPassword(el) && usable(el))
      const current = candidates.find(
        (el) => !String(el.getAttribute('autocomplete') || '').includes('new-password'),
      )
      password = current ?? candidates[0] ?? null
      if (password !== null) break
    }
  }
  if (password === null) return 'no-field'
  const doc = password.ownerDocument
  if (originOf(doc) !== ORIGIN) return 'wrong-origin'
  const scope = password.form ?? password.closest('form') ?? doc
  const inputs = inputsOf(scope)
  let user = null
  const index = inputs.indexOf(password)
  for (let i = (index === -1 ? inputs.length : index) - 1; i >= 0; i--) {
    if (isText(inputs[i]) && usable(inputs[i])) {
      user = inputs[i]
      break
    }
  }
  const set = (el, value) => {
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (user !== null && USERNAME !== '') set(user, USERNAME)
  set(password, PASSWORD)
  return 'filled'
})()`
}

/** Validates the fill script's answer. */
export function fillAnswer(value: unknown): FillAnswer | null {
  return value === 'filled' || value === 'no-field' || value === 'wrong-origin' ? value : null
}
