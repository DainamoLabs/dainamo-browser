import { describe, expect, it, vi } from 'vitest'
import type { PermissionDecision, SitePermission } from '@shared/permissions'
import { testLogger } from '../storage/testing'
import type { PermissionAnswer } from '../tabs/tab'
import {
  createPermissionHandlers,
  type DisplayCapture,
  type PromptingTab,
} from './permission-handlers'

const SITE = 'https://maps.example'
const TAB_ID = 5

function setup(answer: PermissionAnswer | Promise<PermissionAnswer> = 'allow', shown = true) {
  const stored = new Map<string, PermissionDecision>()
  const decisions = {
    decision: (origin: string, permission: SitePermission) => stored.get(`${origin} ${permission}`),
    remember: vi.fn(
      (origin: string, permissions: readonly SitePermission[], decision: PermissionDecision) => {
        for (const permission of permissions) stored.set(`${origin} ${permission}`, decision)
        return Promise.resolve()
      },
    ),
  }
  const requestPermission = vi.fn<PromptingTab['requestPermission']>(() => Promise.resolve(answer))
  const noteCaptureGranted = vi.fn()
  const tab: PromptingTab = { requestPermission, noteCaptureGranted, mayGoFullscreen: shown }
  const handlers = createPermissionHandlers({
    decisions,
    tabOf: (id) => (id === TAB_ID ? tab : undefined),
    log: testLogger(),
  })
  const contents = (id: number, url = `${SITE}/page`) => ({ id, getURL: () => url })
  const request = (permission: string, id = TAB_ID, details = { requestingUrl: `${SITE}/page` }) =>
    new Promise<boolean>((resolve) => {
      handlers.request(contents(id), permission, resolve, details)
    })
  const check = (permission: string) =>
    handlers.check(contents(TAB_ID), permission, `${SITE}/`, { embeddingOrigin: `${SITE}/` })
  return { handlers, decisions, requestPermission, noteCaptureGranted, request, check }
}

describe('permission handlers', () => {
  it('asks the tab, remembers Allow, and checks then agree', async () => {
    const { requestPermission, request, check, decisions } = setup('allow')
    expect(check('geolocation')).toBe(false)
    await expect(request('geolocation')).resolves.toBe(true)
    expect(requestPermission).toHaveBeenCalledWith(SITE, ['geolocation'])
    expect(decisions.remember).toHaveBeenCalledWith(SITE, ['geolocation'], 'allow')
    expect(check('geolocation')).toBe(true)
    // Remembered: no second prompt.
    await expect(request('geolocation')).resolves.toBe(true)
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it('answers checks from workers (no webContents) for notifications only', async () => {
    const { handlers, request } = setup('allow')
    const fromWorker = (permission: string) => handlers.check(null, permission, `${SITE}/`, {})
    expect(fromWorker('notifications')).toBe(false)
    await request('notifications')
    await request('geolocation')
    expect(fromWorker('notifications')).toBe(true)
    expect(fromWorker('geolocation')).toBe(false)
    expect(handlers.check(null, 'notifications', 'https://other.example/', {})).toBe(false)
  })

  it('remembers Block', async () => {
    const { requestPermission, request, check } = setup('block')
    await expect(request('notifications')).resolves.toBe(false)
    expect(check('notifications')).toBe(false)
    await expect(request('notifications')).resolves.toBe(false)
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it('denies a dismissed or never-shown (busy) prompt without remembering anything', async () => {
    for (const answer of ['dismissed', 'busy'] as const) {
      const { request, decisions } = setup(answer)
      await expect(request('geolocation')).resolves.toBe(false)
      expect(decisions.remember).not.toHaveBeenCalled()
    }
  })

  it('denies requests from anything that is not a tab, and unpromptable ones, without asking', async () => {
    const { requestPermission, request } = setup('allow')
    await expect(request('geolocation', 99)).resolves.toBe(false)
    await expect(request('midi')).resolves.toBe(false)
    await expect(
      request('geolocation', TAB_ID, { requestingUrl: 'https://ads.example/' }),
    ).resolves.toBe(false)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('tells the tab when its page is granted the camera or microphone (D-066)', async () => {
    const { noteCaptureGranted, request } = setup('allow')
    await expect(request('geolocation')).resolves.toBe(true)
    expect(noteCaptureGranted).not.toHaveBeenCalled()
    const media = { requestingUrl: `${SITE}/page`, mediaTypes: ['audio'] }
    await expect(request('media', TAB_ID, media)).resolves.toBe(true)
    expect(noteCaptureGranted).toHaveBeenCalledTimes(1)
    // Remembered: granted without a prompt, and still noted.
    await expect(request('media', TAB_ID, media)).resolves.toBe(true)
    expect(noteCaptureGranted).toHaveBeenCalledTimes(2)
    const blocked = setup('block')
    await expect(blocked.request('media', TAB_ID, media)).resolves.toBe(false)
    expect(blocked.noteCaptureGranted).not.toHaveBeenCalled()
  })

  it('grants fullscreen only to the tab its window shows (D-081)', async () => {
    await expect(setup('allow', true).request('fullscreen')).resolves.toBe(true)
    const background = setup('allow', false)
    await expect(background.request('fullscreen')).resolves.toBe(false)
    // Other requests from a background tab are unchanged.
    await expect(background.request('geolocation')).resolves.toBe(true)
    expect(background.requestPermission).not.toHaveBeenCalledWith(SITE, ['fullscreen'])
  })

  it('denies when the prompt fails', async () => {
    const { request } = setup(Promise.reject(new Error('gone')))
    await expect(request('geolocation')).resolves.toBe(false)
  })

  it('sends screen capture requests to screen sharing, never to the prompt or memory (D-157)', async () => {
    const { requestPermission, decisions, check } = setup('allow')
    const displayCapture = {
      request: vi.fn<DisplayCapture['request']>((_id, _details, _top, callback) => {
        callback(true)
      }),
      handleDisplayMedia: vi.fn<DisplayCapture['handleDisplayMedia']>(),
    }
    const handlers = createPermissionHandlers({
      decisions,
      tabOf: () => undefined,
      displayCapture,
      log: testLogger(),
    })
    const details = { requestingUrl: `${SITE}/page`, mediaTypes: ['video'] }
    const granted = await new Promise<boolean>((resolve) => {
      handlers.request(
        { id: TAB_ID, getURL: () => `${SITE}/page` },
        'display-capture',
        resolve,
        details,
      )
    })
    expect(granted).toBe(true)
    expect(displayCapture.request).toHaveBeenCalledWith(
      TAB_ID,
      details,
      `${SITE}/page`,
      expect.any(Function),
    )
    expect(requestPermission).not.toHaveBeenCalled()
    expect(decisions.remember).not.toHaveBeenCalled()
    // A check never reports screen capture as granted: each call asks again.
    expect(check('display-capture')).toBe(false)
  })

  it('refuses screen capture without screen sharing or a webContents', async () => {
    const { request, requestPermission } = setup('allow')
    await expect(request('display-capture')).resolves.toBe(false)
    expect(requestPermission).not.toHaveBeenCalled()
    const displayCapture = { request: vi.fn(), handleDisplayMedia: vi.fn() }
    const handlers = createPermissionHandlers({
      decisions: { decision: () => undefined, remember: () => Promise.resolve() },
      tabOf: () => undefined,
      displayCapture,
      log: testLogger(),
    })
    const granted = await new Promise<boolean>((resolve) => {
      handlers.request(null, 'display-capture', resolve, {})
    })
    expect(granted).toBe(false)
    expect(displayCapture.request).not.toHaveBeenCalled()
  })
})
