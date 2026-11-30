import { describe, expect, it } from 'vitest'
import { downloadUrlOf } from './download-url'

describe('downloadUrlOf', () => {
  it.each([
    ['https://example.com/f.pdf?token=1', 'https://example.com/f.pdf?token=1'],
    ['https://user:secret@example.com/f.pdf', 'https://example.com/f.pdf'],
    ['data:application/pdf;base64,AAAA', 'data:'],
    ['blob:https://example.com/0b6c', 'blob:https://example.com/0b6c'],
    ['file:///etc/passwd', 'file:'],
    ['not a url', ''],
    [`https://example.com/${'a'.repeat(9000)}`, 'https://example.com/'],
  ])('%s → %s', (url, expected) => {
    expect(downloadUrlOf(url)).toBe(expected)
  })
})
