import { describe, expect, it } from 'vitest'
import { forbiddenArtifact, isLaunchFile, sandboxFindings } from './linux-artifacts'

describe('Linux packaging rules', () => {
  it('flags a desktop entry or launcher that disables the sandbox', () => {
    const files = [
      {
        path: 'usr/share/applications/dainamo-browser.desktop',
        text: 'Exec=AppRun --no-sandbox %U',
      },
      { path: 'AppRun', text: 'exec "$BIN" --no-sandbox "$@"' },
      { path: 'postinst', text: 'chmod 4755 chrome-sandbox' },
    ]
    expect(sandboxFindings('x.deb', files)).toEqual([
      'x.deb: usr/share/applications/dainamo-browser.desktop turns the sandbox off (--no-sandbox)',
      'x.deb: AppRun turns the sandbox off (--no-sandbox)',
    ])
  })

  it('accepts the deb layout electron-builder produces', () => {
    const files = [
      {
        path: 'usr/share/applications/dainamo-browser.desktop',
        text: 'Exec="/opt/Dainamo Browser/dainamo-browser" %U',
      },
      { path: 'postinst', text: "chmod 0755 '/opt/Dainamo Browser/chrome-sandbox' || true" },
    ]
    expect(sandboxFindings('x.deb', files)).toEqual([])
  })

  it('ignores files that do not launch the app', () => {
    expect(isLaunchFile('opt/Dainamo Browser/LICENSES.chromium.html')).toBe(false)
    expect(
      sandboxFindings('x.deb', [{ path: 'opt/x/README.md', text: 'never use --no-sandbox' }]),
    ).toEqual([])
  })

  it('refuses AppImage artifacts', () => {
    expect(forbiddenArtifact('dainamo-browser-0.1.0-linux-x86_64.AppImage')).toMatch(/AppImage/)
    expect(forbiddenArtifact('dainamo-browser-0.1.0-linux-amd64.deb')).toBeUndefined()
  })
})
