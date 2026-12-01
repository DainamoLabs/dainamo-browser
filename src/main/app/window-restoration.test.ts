import { describe, expect, it, vi } from 'vitest'
import { disableSystemWindowRestoration } from './window-restoration'

describe('disableSystemWindowRestoration', () => {
  it('registers ApplePersistenceIgnoreState on macOS', () => {
    const registerDefaults = vi.fn()
    disableSystemWindowRestoration('darwin', { registerDefaults })
    expect(registerDefaults).toHaveBeenCalledExactlyOnceWith({ ApplePersistenceIgnoreState: true })
  })

  it('does nothing on Windows and Linux', () => {
    const registerDefaults = vi.fn()
    disableSystemWindowRestoration('win32', { registerDefaults })
    disableSystemWindowRestoration('linux', { registerDefaults })
    expect(registerDefaults).not.toHaveBeenCalled()
  })
})
