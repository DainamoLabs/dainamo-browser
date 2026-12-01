import { describe, expect, it } from 'vitest'
import {
  isPermissionOrigin,
  permissionRequestText,
  sitePermissionOfCheck,
  sitePermissionsOf,
} from './permissions'

describe('isPermissionOrigin', () => {
  it.each([
    'https://example.com',
    'https://example.com:8443',
    'http://localhost:3000',
    'http://app.localhost',
    'http://127.0.0.1:8080',
    'http://127.1.2.3',
    'http://[::1]:5000',
  ])('accepts secure origin %s', (origin) => {
    expect(isPermissionOrigin(origin)).toBe(true)
  })

  it.each([
    'http://example.com',
    'http://192.168.1.10',
    'http://localhost.example.com',
    'dainamo://settings',
    'file:///etc',
    'https://example.com/',
    'https://example.com/path',
    'https://user:pw@example.com',
    'about:blank',
    '',
    'not a url',
    `https://${'a'.repeat(300)}.com`,
  ])('refuses %s', (origin) => {
    expect(isPermissionOrigin(origin)).toBe(false)
  })
})

describe('sitePermissionsOf', () => {
  it('maps Electron permissions to prompts', () => {
    expect(sitePermissionsOf('geolocation')).toEqual(['geolocation'])
    expect(sitePermissionsOf('notifications')).toEqual(['notifications'])
    expect(sitePermissionsOf('media', ['video', 'audio'])).toEqual(['camera', 'microphone'])
    expect(sitePermissionsOf('media', ['audio'])).toEqual(['microphone'])
  })

  it('refuses everything else, including media kinds it cannot describe', () => {
    for (const permission of [
      'midi',
      'clipboard-read',
      'display-capture',
      'openExternal',
      // Chromium's own local network permissions; the browser's request gate asks instead.
      'local-network',
      'local-network-access',
      'loopback-network',
      'x',
    ]) {
      expect(sitePermissionsOf(permission)).toBeNull()
    }
    expect(sitePermissionsOf('media', [])).toBeNull()
    expect(sitePermissionsOf('media', ['video', 'screen'])).toBeNull()
  })
})

describe('sitePermissionOfCheck', () => {
  it('maps checks, media by kind', () => {
    expect(sitePermissionOfCheck('geolocation')).toBe('geolocation')
    expect(sitePermissionOfCheck('media', 'video')).toBe('camera')
    expect(sitePermissionOfCheck('media', 'audio')).toBe('microphone')
    expect(sitePermissionOfCheck('media', 'unknown')).toBeNull()
    expect(sitePermissionOfCheck('midi')).toBeNull()
    expect(sitePermissionOfCheck('local-network')).toBeNull()
  })
})

describe('permissionRequestText', () => {
  it('describes what the site wants', () => {
    expect(permissionRequestText(['geolocation'])).toBe('know your location')
    expect(permissionRequestText(['microphone', 'camera'])).toBe('use your camera and microphone')
    expect(permissionRequestText(['notifications', 'geolocation'])).toBe(
      'know your location and show notifications',
    )
    expect(permissionRequestText(['local-network'])).toBe(
      'connect to devices on your local network',
    )
  })
})
