import { describe, expect, it } from 'vitest'
import {
  concealedClipboardEntries,
  concealedMarker,
  rawClipboardFormat,
} from './concealed-clipboard'

describe('a copied password marked as concealed (D-107)', () => {
  it('keeps the text and adds the OS marker as a raw clipboard format', async () => {
    const entries = concealedClipboardEntries('hunter2', 'darwin')
    expect(Object.keys(entries)).toEqual([
      'text/plain',
      'electron application/osclipboard;format="org.nspasteboard.ConcealedType"',
    ])
    await expect(entries['text/plain']?.text()).resolves.toBe('hunter2')
  })

  it('uses each OS own marker, and none where there is no convention', () => {
    expect(concealedMarker('win32')?.format).toBe('ExcludeClipboardContentFromMonitorProcessing')
    expect(concealedMarker('linux')).toMatchObject({ format: 'x-kde-passwordManagerHint' })
    expect(new TextDecoder().decode(concealedMarker('linux')?.data)).toBe('secret')
    expect(concealedMarker('freebsd')).toBeUndefined()
    expect(Object.keys(concealedClipboardEntries('x', 'freebsd'))).toEqual(['text/plain'])
    expect(rawClipboardFormat('A')).toBe('electron application/osclipboard;format="A"')
  })
})
