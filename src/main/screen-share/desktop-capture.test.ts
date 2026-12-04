import { describe, expect, it, vi } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  createDesktopCapture,
  MAC_SCREEN_RECORDING_SETTINGS,
  testScreenSources,
  type DesktopCaptureDeps,
} from './desktop-capture'

const windows = [
  { getMediaSourceId: () => 'window:11:0', getTitle: () => 'Regular', isPrivate: false },
  { getMediaSourceId: () => 'window:12:0', getTitle: () => 'Private', isPrivate: true },
]

const deps = (change: Partial<DesktopCaptureDeps> = {}): DesktopCaptureDeps => ({
  platform: 'darwin',
  getSources: vi.fn(() => Promise.resolve([])),
  screenAccessStatus: () => 'granted',
  ownWindows: () => windows,
  openExternal: vi.fn(() => Promise.resolve()),
  log: testLogger(),
  ...change,
})

describe('testScreenSources', () => {
  it('is only for unpackaged builds and known values', () => {
    expect(testScreenSources({ DAINAMO_E2E_SCREEN_SOURCES: 'fake' }, false)).toBe('fake')
    expect(testScreenSources({ DAINAMO_E2E_SCREEN_SOURCES: 'needed' }, false)).toBe('needed')
    expect(testScreenSources({ DAINAMO_E2E_SCREEN_SOURCES: 'fake' }, true)).toBeUndefined()
    expect(testScreenSources({ DAINAMO_E2E_SCREEN_SOURCES: 'other' }, false)).toBeUndefined()
    expect(testScreenSources({}, false)).toBeUndefined()
  })
})

describe('createDesktopCapture', () => {
  it('follows macOS Screen Recording: granted, not asked yet, or off', () => {
    expect(createDesktopCapture(deps()).access()).toBe('granted')
    expect(
      createDesktopCapture(deps({ screenAccessStatus: () => 'not-determined' })).access(),
    ).toBe('ask')
    for (const status of ['denied', 'restricted', 'unknown']) {
      expect(createDesktopCapture(deps({ screenAccessStatus: () => status })).access()).toBe(
        'needed',
      )
    }
    // Windows and Linux have no such permission.
    expect(
      createDesktopCapture(
        deps({ platform: 'win32', screenAccessStatus: () => 'denied' }),
      ).access(),
    ).toBe('granted')
  })

  it('asks for bounded thumbnails of screens and windows', async () => {
    const getSources = vi.fn(() => Promise.resolve([]))
    await createDesktopCapture(deps({ getSources })).list()
    expect(getSources).toHaveBeenCalledWith({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    })
  })

  it('never offers private windows, and fails closed for one it cannot match', () => {
    const excluded = createDesktopCapture(deps()).excludedWindows()
    expect([...excluded.ids]).toEqual(['12'])
    expect(excluded.unmatched).toBe(false)
    const odd = createDesktopCapture(
      deps({
        ownWindows: () => [
          ...windows,
          { getMediaSourceId: () => 'pipewire:77', getTitle: () => 'Private', isPrivate: true },
        ],
      }),
    ).excludedWindows()
    expect(odd.unmatched).toBe(true)
  })

  it('opens System Settings on macOS only, at a fixed address', () => {
    const openExternal = vi.fn(() => Promise.resolve())
    createDesktopCapture(deps({ openExternal })).openSystemSettings?.()
    expect(openExternal).toHaveBeenCalledWith(MAC_SCREEN_RECORDING_SETTINGS)
    expect(createDesktopCapture(deps({ platform: 'linux' })).openSystemSettings).toBeUndefined()
  })

  it('e2e fakes: a fake screen and window and the app’s windows, or a missing permission', async () => {
    const fake = createDesktopCapture(deps({ test: 'fake' }))
    expect(fake.access()).toBe('granted')
    expect((await fake.list()).map((source) => source.id)).toEqual([
      'screen:dainamo-fake:0',
      'window:dainamo-fake:0',
      'window:11:0',
      'window:12:0',
    ])
    const needed = createDesktopCapture(deps({ test: 'needed' }))
    expect(needed.access()).toBe('needed')
    const openExternal = vi.fn(() => Promise.resolve())
    createDesktopCapture(deps({ test: 'needed', openExternal })).openSystemSettings?.()
    expect(openExternal).not.toHaveBeenCalled()
  })
})
