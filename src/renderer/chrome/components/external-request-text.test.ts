import { describe, expect, it } from 'vitest'
import { externalTargetLabel } from './external-request-text'

describe('externalTargetLabel', () => {
  it('prefers the app name', () => {
    expect(externalTargetLabel({ scheme: 'mailto', appName: 'Mail' })).toBe('Mail')
    expect(externalTargetLabel({ scheme: 'mailto', appName: '  Mail ' })).toBe('Mail')
  })

  it('falls back to the scheme, with or without a trailing colon', () => {
    expect(externalTargetLabel({ scheme: 'mailto', appName: null })).toBe('a mailto: link')
    expect(externalTargetLabel({ scheme: 'tel:', appName: '' })).toBe('a tel: link')
    expect(externalTargetLabel({ scheme: '', appName: null })).toBe('a link in another app')
  })
})
