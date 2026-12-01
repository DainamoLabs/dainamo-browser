import { describe, expect, it } from 'vitest'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import {
  evaluatePermissionCheck,
  evaluatePermissionRequest,
  type DecisionLookup,
} from './permission-policy'

const SITE = 'https://maps.example'

const lookup =
  (decisions: Record<string, PermissionDecision> = {}): DecisionLookup =>
  (origin: string, permission: SitePermission) =>
    decisions[`${origin} ${permission}`]

const request = (
  permission: string,
  extra: { mediaTypes?: string[]; requestingUrl?: string; topUrl?: string } = {},
) => ({
  permission,
  topUrl: extra.topUrl ?? `${SITE}/here`,
  requestingUrl: extra.requestingUrl ?? `${SITE}/here`,
  ...(extra.mediaTypes !== undefined && { mediaTypes: extra.mediaTypes }),
})

describe('evaluatePermissionRequest', () => {
  it('grants fullscreen and sanitized clipboard writes without asking', () => {
    expect(evaluatePermissionRequest(request('fullscreen'), lookup())).toEqual({ kind: 'grant' })
    expect(evaluatePermissionRequest(request('clipboard-sanitized-write'), lookup())).toEqual({
      kind: 'grant',
    })
  })

  it('denies everything that is not promptable', () => {
    for (const permission of [
      'clipboard-read',
      'midi',
      'display-capture',
      'openExternal',
      'pointerLock',
    ]) {
      expect(evaluatePermissionRequest(request(permission), lookup())).toEqual({
        kind: 'deny',
        reason: 'not-promptable',
      })
    }
  })

  it('asks about undecided permissions, keyed by the top-level origin', () => {
    expect(evaluatePermissionRequest(request('geolocation'), lookup())).toEqual({
      kind: 'prompt',
      origin: SITE,
      permissions: ['geolocation'],
    })
    expect(
      evaluatePermissionRequest(
        request('media', { mediaTypes: ['video', 'audio'] }),
        lookup({ [`${SITE} camera`]: 'allow' }),
      ),
    ).toEqual({ kind: 'prompt', origin: SITE, permissions: ['microphone'] })
  })

  it('follows remembered answers', () => {
    const decisions = lookup({
      [`${SITE} geolocation`]: 'allow',
      [`${SITE} notifications`]: 'block',
    })
    expect(evaluatePermissionRequest(request('geolocation'), decisions)).toEqual({ kind: 'grant' })
    expect(evaluatePermissionRequest(request('notifications'), decisions)).toEqual({
      kind: 'deny',
      reason: 'blocked',
    })
    // One blocked part blocks the whole request.
    expect(
      evaluatePermissionRequest(
        request('media', { mediaTypes: ['video', 'audio'] }),
        lookup({ [`${SITE} camera`]: 'allow', [`${SITE} microphone`]: 'block' }),
      ),
    ).toEqual({ kind: 'deny', reason: 'blocked' })
  })

  it('never asks for insecure origins, internal pages or other schemes', () => {
    for (const topUrl of [
      'http://maps.example/',
      'dainamo://settings/',
      'about:blank',
      'file:///tmp/x.html',
      '',
    ]) {
      expect(
        evaluatePermissionRequest(
          request('geolocation', { topUrl, requestingUrl: topUrl }),
          lookup(),
        ),
      ).toEqual({
        kind: 'deny',
        reason: 'insecure-origin',
      })
    }
    expect(
      evaluatePermissionRequest(
        request('geolocation', {
          topUrl: 'http://localhost:3000/',
          requestingUrl: 'http://localhost:3000/a',
        }),
        lookup(),
      ),
    ).toMatchObject({ kind: 'prompt', origin: 'http://localhost:3000' })
  })

  it('refuses cross-origin frames without asking, even when the site is allowed', () => {
    const decisions = lookup({ [`${SITE} geolocation`]: 'allow' })
    expect(
      evaluatePermissionRequest(
        request('geolocation', { requestingUrl: 'https://ads.example/frame' }),
        decisions,
      ),
    ).toEqual({ kind: 'deny', reason: 'cross-origin-frame' })
    // Same-origin frames share the site's answer.
    expect(
      evaluatePermissionRequest(
        request('geolocation', { requestingUrl: `${SITE}/frame` }),
        decisions,
      ),
    ).toEqual({ kind: 'grant' })
  })
})

describe('evaluatePermissionCheck', () => {
  const decisions = lookup({ [`${SITE} geolocation`]: 'allow', [`${SITE} camera`]: 'block' })
  const check = (
    permission: string,
    extra: { requestingOrigin?: string; topOrigin?: string; mediaType?: string } = {},
  ) =>
    evaluatePermissionCheck(
      {
        permission,
        requestingOrigin: extra.requestingOrigin ?? `${SITE}/`,
        topOrigin: extra.topOrigin ?? `${SITE}/`,
        ...(extra.mediaType !== undefined && { mediaType: extra.mediaType }),
      },
      decisions,
    )

  it('agrees with stored decisions', () => {
    expect(check('geolocation')).toBe(true)
    expect(check('notifications')).toBe(false)
    expect(check('media', { mediaType: 'video' })).toBe(false)
    expect(check('fullscreen')).toBe(true)
    expect(check('midi')).toBe(false)
  })

  it('reports nothing for cross-origin frames or insecure tops', () => {
    expect(check('geolocation', { requestingOrigin: 'https://ads.example/' })).toBe(false)
    expect(
      check('geolocation', {
        topOrigin: 'http://maps.example/',
        requestingOrigin: 'http://maps.example/',
      }),
    ).toBe(false)
    expect(
      evaluatePermissionCheck(
        { permission: 'geolocation', requestingOrigin: `${SITE}/`, topOrigin: undefined },
        decisions,
      ),
    ).toBe(false)
  })
})
