import { describe, expect, it } from 'vitest'
import { SCREEN_SHARE_LIMITS } from '@shared/screen-share'
import {
  desktopRows,
  nativeWindowIdOf,
  tabRows,
  thumbnailUrl,
  type DesktopSource,
  type ThumbnailImage,
} from './capture-sources'

const image = (bytes: number, empty = false): ThumbnailImage => ({
  isEmpty: () => empty,
  toJPEG: () => Buffer.alloc(bytes, 7),
})

const NONE = { ids: new Set<string>(), unmatched: false }

const source = (id: string, name: string, thumbnail: ThumbnailImage | null = null) => ({
  id,
  name,
  thumbnail,
})

describe('thumbnailUrl', () => {
  it('makes a JPEG data URL, or null when empty or too large', () => {
    expect(thumbnailUrl(image(30))).toMatch(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/)
    expect(thumbnailUrl(null)).toBeNull()
    expect(thumbnailUrl(image(30, true))).toBeNull()
    expect(thumbnailUrl(image(0))).toBeNull()
    expect(thumbnailUrl(image(SCREEN_SHARE_LIMITS.maxThumbnailLength))).toBeNull()
  })
})

describe('nativeWindowIdOf', () => {
  it('reads the native window id of a window source', () => {
    expect(nativeWindowIdOf('window:1234:0')).toBe('1234')
    expect(nativeWindowIdOf('window:1234:1')).toBe('1234')
    expect(nativeWindowIdOf('screen:1:0')).toBeNull()
    expect(nativeWindowIdOf('nonsense')).toBeNull()
  })
})

describe('desktopRows', () => {
  it('offers screens and windows under opaque ids, with cleaned names', () => {
    const { rows, offered } = desktopRows(
      [
        source('screen:1:0', 'Entire Screen', image(20)),
        source('window:77:0', '  Bank\u202E \u0000 login\n page  '),
        source('window:78:0', '\u200B'),
      ],
      NONE,
    )
    expect(rows.map(({ id, kind, name, detail }) => ({ id, kind, name, detail }))).toEqual([
      { id: 'screen-1', kind: 'screen', name: 'Entire Screen', detail: '' },
      { id: 'window-1', kind: 'window', name: 'Bank login page', detail: '' },
      { id: 'window-2', kind: 'window', name: 'Untitled window', detail: '' },
    ])
    expect(rows[0]?.thumbnail).toMatch(/^data:image\/jpeg;base64,/)
    expect(rows[1]?.thumbnail).toBeNull()
    expect(offered.get('window-1')).toEqual({
      kind: 'window',
      desktopId: 'window:77:0',
      name: 'Bank login page',
    })
    // The browser UI never sees a desktop source id.
    expect(JSON.stringify(rows)).not.toContain('window:77')
  })

  it('leaves out excluded windows (private windows) and malformed ids', () => {
    const { rows } = desktopRows(
      [
        source('window:500:1', 'Private window'),
        source('window:501:1', 'Regular window'),
        source('webcontents:1:2', 'A tab?'),
        source('screen:1', 'No suffix'),
      ],
      { ids: new Set(['500']), unmatched: false },
    )
    expect(rows.map((row) => row.name)).toEqual(['Regular window'])
  })

  it('offers no window at all when a private window could not be matched (fail closed)', () => {
    const { rows } = desktopRows(
      [source('screen:1:0', 'Entire Screen'), source('window:501:1', 'Regular window')],
      { ids: new Set(), unmatched: true },
    )
    expect(rows.map((row) => row.kind)).toEqual(['screen'])
  })

  it('bounds the rows per kind and the names', () => {
    const many: DesktopSource[] = [
      ...Array.from({ length: 30 }, (_v, i) =>
        source(`screen:${String(i)}:0`, `Screen ${String(i)}`),
      ),
      ...Array.from({ length: 100 }, (_v, i) => source(`window:${String(i)}:0`, 'w'.repeat(500))),
    ]
    const { rows, offered } = desktopRows(many, NONE)
    expect(rows.filter((row) => row.kind === 'screen')).toHaveLength(SCREEN_SHARE_LIMITS.maxScreens)
    expect(rows.filter((row) => row.kind === 'window')).toHaveLength(SCREEN_SHARE_LIMITS.maxWindows)
    expect(offered.size).toBe(rows.length)
    expect(Math.max(...rows.map((row) => Array.from(row.name).length))).toBe(
      SCREEN_SHARE_LIMITS.maxNameLength,
    )
  })
})

describe('tabRows', () => {
  it('offers tabs by title and host, bounded', () => {
    const { rows, offered } = tabRows([
      {
        contentsId: 4,
        document: 1,
        title: 'Slides \u202Egnp.exe',
        url: 'https://docs.example/d/1?x=y',
      },
      { contentsId: 5, document: 1, title: '', url: 'http://127.0.0.1:9000/' },
    ])
    expect(rows).toEqual([
      { id: 'tab-1', kind: 'tab', name: 'Slides gnp.exe', detail: 'docs.example', thumbnail: null },
      {
        id: 'tab-2',
        kind: 'tab',
        name: 'Untitled page',
        detail: '127.0.0.1:9000',
        thumbnail: null,
      },
    ])
    expect(offered.get('tab-2')).toEqual({
      kind: 'tab',
      contentsId: 5,
      document: 1,
      name: 'Untitled page',
    })
    const many = Array.from({ length: 90 }, (_v, i) => ({
      contentsId: i + 1,
      document: 1,
      title: 'T',
      url: 'https://a.example/',
    }))
    expect(tabRows(many).rows).toHaveLength(SCREEN_SHARE_LIMITS.maxTabs)
  })
})
