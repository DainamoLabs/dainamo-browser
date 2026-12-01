import { describe, expect, it } from 'vitest'
import { createDownloadMarker, quarantineValue, zoneIdentifier } from './mark-downloaded'

describe('quarantineValue', () => {
  it('is flags;hex seconds;agent;UUID', () => {
    expect(quarantineValue('Dainamo Browser', 1_700_000_000_123, 'ab-cd')).toBe(
      '0081;6553f100;Dainamo Browser;AB-CD',
    )
  })

  it('keeps the agent from adding fields', () => {
    expect(quarantineValue('a;b', 0, 'x').split(';')).toHaveLength(4)
  })
})

describe('zoneIdentifier', () => {
  it('records the Internet zone and the URL without credentials', () => {
    expect(zoneIdentifier('https://user:pw@example.com/f.zip?x=1')).toBe(
      '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/f.zip?x=1\r\n',
    )
  })

  it.each(['data:text/plain,hi', 'blob:https://example.com/1', 'not a url'])(
    'records %s as about:internet',
    (url) => {
      expect(zoneIdentifier(url)).toContain('HostUrl=about:internet\r\n')
    },
  )
})

describe('createDownloadMarker', () => {
  const recorder = (platform: NodeJS.Platform, recordSource?: boolean) => {
    const runs: [string, readonly string[]][] = []
    const writes: [string, string][] = []
    const mark = createDownloadMarker({
      platform,
      agent: 'Dainamo',
      ...(recordSource !== undefined && { recordSource }),
      now: () => 0,
      run: (file, args) => {
        runs.push([file, args])
        return Promise.resolve()
      },
      write: (path, data) => {
        writes.push([path, data])
        return Promise.resolve()
      },
    })
    return { mark, runs, writes }
  }

  it('sets com.apple.quarantine with xattr on macOS, the path as its own argument', async () => {
    const { mark, runs, writes } = recorder('darwin')
    await mark('/tmp/a b; rm -rf ~.zip', 'https://example.com/')
    expect(runs).toHaveLength(1)
    const [file, args] = runs[0] ?? ['', []]
    expect(file).toBe('/usr/bin/xattr')
    expect(args.slice(0, 2)).toEqual(['-w', 'com.apple.quarantine'])
    expect(args[2]).toMatch(/^0081;0;Dainamo;[0-9A-F-]{36}$/)
    expect(args[3]).toBe('/tmp/a b; rm -rf ~.zip')
    expect(writes).toEqual([])
  })

  it('writes the Zone.Identifier stream on Windows', async () => {
    const { mark, runs, writes } = recorder('win32')
    await mark('C:\\Users\\me\\Downloads\\a.exe', 'https://example.com/a.exe')
    expect(runs).toEqual([])
    expect(writes).toEqual([
      [
        'C:\\Users\\me\\Downloads\\a.exe:Zone.Identifier',
        '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/a.exe\r\n',
      ],
    ])
  })

  it("never names the source of a private window's download", async () => {
    const { mark, writes } = recorder('win32', false)
    await mark('C:\\Users\\me\\Downloads\\a.exe', 'https://secret.example/a.exe?id=1')
    expect(writes).toEqual([
      ['C:\\Users\\me\\Downloads\\a.exe:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n'],
    ])
  })

  it('does nothing on Linux', async () => {
    const { mark, runs, writes } = recorder('linux')
    await mark('/tmp/a', 'https://example.com/')
    expect([runs, writes]).toEqual([[], []])
  })

  it('rejects when the mark cannot be written', async () => {
    const mark = createDownloadMarker({
      platform: 'darwin',
      agent: 'Dainamo',
      run: () => Promise.reject(new Error('xattr failed')),
    })
    await expect(mark('/tmp/a', 'https://example.com/')).rejects.toThrow('xattr failed')
  })
})
