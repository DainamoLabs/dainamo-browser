import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_PROMPT_TIMEOUT_MS, AUTH_REPLAY_TTL_MS } from '@shared/http-auth'
import type { AuthRequest } from '@shared/ipc/contract'
import { testLogger } from '../storage/testing'
import { AuthPrompts, type AuthPromptContent, type AuthResponder } from './auth-prompts'

const URL_A = 'https://intranet.example/private'

const content = (overrides: Partial<AuthPromptContent> = {}): AuthPromptContent => ({
  kind: 'server',
  origin: 'https://intranet.example',
  realm: 'Intranet',
  retry: false,
  insecure: false,
  ...overrides,
})

const setup = (pageHasFocus = false) => {
  const shown: (AuthRequest | null)[] = []
  const focus = { page: pageHasFocus }
  const host = {
    tabId: 4,
    log: testLogger(),
    publish: (request: AuthRequest | null) => {
      shown.push(request)
    },
    pageHasFocus: () => focus.page,
    reload: vi.fn(),
    shown: vi.fn<(takeFocus: boolean) => void>(),
  }
  const prompts = new AuthPrompts(host)
  const current = () => shown.at(-1) ?? null
  return { prompts, host, shown, current, focus }
}

const responder = () => vi.fn<AuthResponder>()

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('sign-in prompts for requests (subresources, frames, proxies)', () => {
  it('holds the request until the user answers, then signs in with what was typed', () => {
    const { prompts, current } = setup()
    const respond = responder()
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond })
    const request = current()
    expect(request).toMatchObject({ kind: 'server', origin: 'https://intranet.example' })
    expect(respond).not.toHaveBeenCalled()
    prompts.resolve((request?.id ?? 0) + 1, { username: 'a', password: 'b' })
    expect(respond).not.toHaveBeenCalled()
    prompts.resolve(request?.id ?? 0, { username: 'a', password: 'b' })
    expect(respond).toHaveBeenCalledWith('a', 'b')
    expect(current()).toBeNull()
  })

  it('shows one prompt per tab and cancels other challenges meanwhile', () => {
    const { prompts, current } = setup()
    const first = responder()
    const second = responder()
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: first })
    const id = current()?.id
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: second })
    expect(second).toHaveBeenCalledWith()
    expect(current()?.id).toBe(id)
  })

  it('gives up on a prompt whose request may have been abandoned', () => {
    const { prompts, current } = setup()
    const respond = responder()
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond })
    vi.advanceTimersByTime(AUTH_PROMPT_TIMEOUT_MS - 1)
    expect(current()).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(respond).toHaveBeenCalledWith()
    expect(current()).toBeNull()
    // A later challenge prompts again.
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: responder() })
    expect(current()).not.toBeNull()
  })

  it('ends with navigation, a crash or closing', () => {
    const { prompts, current } = setup()
    for (const end of [
      () => {
        prompts.navigationStarted()
      },
      () => {
        prompts.committed('https://other.example/')
      },
      () => {
        prompts.ended()
      },
    ]) {
      const respond = responder()
      prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond })
      end()
      expect(respond).toHaveBeenCalledWith()
      expect(current()).toBeNull()
    }
  })

  it('a proxy challenge of the main frame is held like a request', () => {
    const { prompts, current } = setup()
    const respond = responder()
    prompts.challenge({
      url: URL_A,
      mainFrame: true,
      content: content({ kind: 'proxy', origin: 'proxy.corp:3128' }),
      respond,
    })
    expect(respond).not.toHaveBeenCalled()
    expect(current()).toMatchObject({ kind: 'proxy' })
  })
})

describe('sign-in prompts for the main frame: over the committed 401 page', () => {
  it('lets the 401 page commit first, so the address bar shows who asks', () => {
    const { prompts, current } = setup()
    const respond = responder()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond })
    expect(respond).toHaveBeenCalledWith()
    expect(current()).toBeNull()
    prompts.committed(URL_A)
    expect(current()).toMatchObject({ origin: 'https://intranet.example' })
  })

  it('does not prompt if another page commits instead', () => {
    const { prompts, current } = setup()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.navigationStarted()
    prompts.committed(URL_A)
    expect(current()).toBeNull()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.committed('https://other.example/')
    expect(current()).toBeNull()
  })

  it('signs in by reloading and answering that reload’s challenge, once', () => {
    const { prompts, current, host } = setup()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.committed(URL_A)
    prompts.resolve(current()?.id ?? 0, { username: 'alice', password: 'pw' })
    expect(current()).toBeNull()
    expect(host.reload).toHaveBeenCalledTimes(1)
    prompts.navigationStarted()
    const reload = responder()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: reload })
    expect(reload).toHaveBeenCalledWith('alice', 'pw')
    // Refused: the next challenge is not answered again with them.
    const again = responder()
    prompts.challenge({
      url: URL_A,
      mainFrame: true,
      content: content({ retry: true }),
      respond: again,
    })
    expect(again).toHaveBeenCalledWith()
    prompts.committed(URL_A)
    expect(current()).toMatchObject({ retry: true })
  })

  it('never sends the credentials to another URL, or late', () => {
    const { prompts, current } = setup()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.committed(URL_A)
    prompts.resolve(current()?.id ?? 0, { username: 'alice', password: 'pw' })
    const other = responder()
    prompts.challenge({
      url: 'https://intranet.example/other',
      mainFrame: true,
      content: content(),
      respond: other,
    })
    expect(other).toHaveBeenCalledWith()

    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.committed(URL_A)
    prompts.resolve(current()?.id ?? 0, { username: 'alice', password: 'pw' })
    vi.advanceTimersByTime(AUTH_REPLAY_TTL_MS)
    const late = responder()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: late })
    expect(late).toHaveBeenCalledWith()
  })

  it('Cancel just closes the prompt over the 401 page', () => {
    const { prompts, current, host } = setup()
    prompts.challenge({ url: URL_A, mainFrame: true, content: content(), respond: responder() })
    prompts.committed(URL_A)
    prompts.resolve(current()?.id ?? 0, null)
    expect(current()).toBeNull()
    expect(host.reload).not.toHaveBeenCalled()
  })
})

describe('keyboard focus (D-046)', () => {
  it('takes the focus only from the page', () => {
    const { prompts, current, host, focus } = setup(false)
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: responder() })
    expect(current()?.takeFocus).toBe(false)
    expect(host.shown).toHaveBeenLastCalledWith(false)
    prompts.ended()
    focus.page = true
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: responder() })
    expect(current()?.takeFocus).toBe(true)
    expect(host.shown).toHaveBeenLastCalledWith(true)
  })

  it('keeps the focus in the prompt when what the user sent is refused', () => {
    const { prompts, current } = setup(false)
    prompts.challenge({ url: URL_A, mainFrame: false, content: content(), respond: responder() })
    prompts.resolve(current()?.id ?? 0, { username: 'a', password: 'wrong' })
    prompts.challenge({
      url: URL_A,
      mainFrame: false,
      content: content({ retry: true }),
      respond: responder(),
    })
    expect(current()?.takeFocus).toBe(true)
    // A page re-challenging after the user cancelled gets no focus.
    prompts.resolve(current()?.id ?? 0, null)
    prompts.challenge({
      url: URL_A,
      mainFrame: false,
      content: content({ retry: true }),
      respond: responder(),
    })
    expect(current()?.takeFocus).toBe(false)
  })
})
