import { describe, expect, it } from 'vitest'
import { secureWebPreferences } from './web-preferences'

describe('secureWebPreferences', () => {
  it('enforces the renderer security baseline', () => {
    expect(secureWebPreferences()).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      safeDialogs: true,
    })
  })

  it('spellchecks with the OS checker on macOS only (no dictionary downloads elsewhere)', () => {
    expect(secureWebPreferences().spellcheck).toBe(process.platform === 'darwin')
  })

  it('only adds the preload and partition when given', () => {
    expect(secureWebPreferences()).not.toHaveProperty('preload')
    expect(secureWebPreferences()).not.toHaveProperty('partition')
    expect(
      secureWebPreferences({ preload: '/p.cjs', partition: 'persist:browsing' }),
    ).toMatchObject({ preload: '/p.cjs', partition: 'persist:browsing', sandbox: true })
  })

  it('cannot be weakened through its options', () => {
    const hostile = { preload: '/p.cjs', sandbox: false, nodeIntegration: true } as Parameters<
      typeof secureWebPreferences
    >[0]
    expect(secureWebPreferences(hostile)).toMatchObject({ sandbox: true, nodeIntegration: false })
  })
})
