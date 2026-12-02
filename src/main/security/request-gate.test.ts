import { describe, expect, it, vi } from 'vitest'
import type { SessionBlocker } from '../adblock/request-blocker'
import type { LocalNetworkGate } from '../permissions/local-network-gate'
import { testLogger } from '../storage/testing'
import { gateRequest, gateResponse, type GatedRequest } from './request-gate'

const request = (overrides: Partial<GatedRequest> = {}): GatedRequest => ({
  url: 'https://ads.example/ad.js',
  method: 'GET',
  resourceType: 'script',
  initiatorOrigin: 'https://site.example',
  ...overrides,
})

function deps(block: boolean | 'throw' | 'answer-then-throw') {
  const localCheck = vi.fn<LocalNetworkGate['check']>((_request, done) => {
    done(false)
  })
  const localResponse = vi.fn<LocalNetworkGate['checkResponse']>((_response, done) => {
    done(false)
  })
  const localNetwork: LocalNetworkGate = {
    check: localCheck,
    checkResponse: localResponse,
    dispose: vi.fn(),
  }
  const adblock = {
    check: vi.fn<SessionBlocker['check']>((_request, done) => {
      if (block === 'throw') throw new Error('broken')
      if (block === 'answer-then-throw') {
        done(false)
        throw new Error('broken after answering')
      }
      done(block)
    }),
    responseStarted: vi.fn<SessionBlocker['responseStarted']>(),
  }
  return { localNetwork, localCheck, localResponse, adblock, log: testLogger() }
}

describe('request gate with ad blocking (D-095)', () => {
  it('cancels a blocked request before the local network gate sees it', () => {
    const gate = deps(true)
    const respond = vi.fn()
    gateRequest(request(), gate, respond)
    expect(respond).toHaveBeenCalledWith(true)
    expect(gate.localCheck).not.toHaveBeenCalled()
  })

  it('hands requests it lets through to the local network gate', () => {
    const gate = deps(false)
    const respond = vi.fn()
    gateRequest(request(), gate, respond)
    expect(gate.adblock.check).toHaveBeenCalledTimes(1)
    expect(gate.localCheck).toHaveBeenCalledTimes(1)
    expect(respond).toHaveBeenCalledWith(false)
  })

  it('asks neither for internal or non-network requests', () => {
    const gate = deps(true)
    const respond = vi.fn()
    gateRequest(request({ url: 'blob:https://site.example/1' }), gate, respond)
    expect(respond).toHaveBeenCalledWith(false)
    expect(gate.adblock.check).not.toHaveBeenCalled()
    gateRequest(
      request({ url: 'dainamo://newtab/app.js', frame: { url: 'dainamo://newtab/' } }),
      gate,
      respond,
    )
    expect(gate.adblock.check).not.toHaveBeenCalled()
  })

  it('works without a blocker', () => {
    const gate = deps(false)
    const respond = vi.fn()
    gateRequest(request(), { localNetwork: gate.localNetwork, log: gate.log }, respond)
    expect(respond).toHaveBeenCalledWith(false)
    expect(gate.localCheck).toHaveBeenCalledTimes(1)
  })

  it('a throwing blocker blocks nothing: the local network gate still decides, once', () => {
    for (const failure of ['throw', 'answer-then-throw'] as const) {
      const gate = deps(failure)
      const respond = vi.fn()
      gateRequest(request(), gate, respond)
      expect(gate.localCheck).toHaveBeenCalledTimes(1)
      expect(respond).toHaveBeenCalledTimes(1)
      expect(respond).toHaveBeenCalledWith(false)
      expect(gate.log.error).toHaveBeenCalledWith(
        'ad blocking failed; the request goes on unblocked',
        expect.anything(),
      )
    }
    // The local network gate's own refusal still holds after a blocker failure.
    const gate = deps('throw')
    gate.localCheck.mockImplementation((_request, done) => {
      done(true)
    })
    const respond = vi.fn()
    gateRequest(request(), gate, respond)
    expect(respond).toHaveBeenCalledWith(true)
  })

  it('tells the blocker about responses (for its count) without letting it decide them', () => {
    const gate = deps(false)
    const respond = vi.fn()
    const response = { ...request({ resourceType: 'mainFrame' }), statusCode: 200 }
    gateResponse(response, gate, respond)
    expect(gate.adblock.responseStarted).toHaveBeenCalledWith({
      resourceType: 'mainFrame',
      statusCode: 200,
    })
    expect(gate.localResponse).toHaveBeenCalledTimes(1)
    expect(respond).toHaveBeenCalledWith(false)

    gate.adblock.responseStarted.mockImplementation(() => {
      throw new Error('broken')
    })
    gateResponse(response, gate, respond)
    expect(gate.localResponse).toHaveBeenCalledTimes(2)
    expect(respond).toHaveBeenLastCalledWith(false)
  })
})
