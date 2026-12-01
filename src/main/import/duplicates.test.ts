import { describe, expect, it } from 'vitest'
import { withoutDuplicates } from './duplicates'

const url = (address: string, title = address) => ({ kind: 'url' as const, url: address, title })

describe('withoutDuplicates (D-070)', () => {
  it('skips URLs already bookmarked anywhere and keeps the rest in place', () => {
    const result = withoutDuplicates(
      [
        url('https://a.example/'),
        {
          kind: 'folder',
          title: 'Work',
          children: [url('https://b.example/'), url('https://c.example/')],
        },
      ],
      new Set(['https://b.example/']),
    )
    expect(result).toEqual({
      tree: [
        url('https://a.example/'),
        { kind: 'folder', title: 'Work', children: [url('https://c.example/')] },
      ],
      bookmarks: 2,
      folders: 1,
      duplicates: 1,
    })
  })

  it('keeps repeats within one import', () => {
    const result = withoutDuplicates(
      [
        url('https://a.example/'),
        { kind: 'folder', title: 'F', children: [url('https://a.example/')] },
      ],
      new Set(),
    )
    expect(result).toMatchObject({ bookmarks: 2, folders: 1, duplicates: 0 })
  })

  it('compares exact normalised URLs (fragments and paths count)', () => {
    const result = withoutDuplicates(
      [url('https://a.example/#top'), url('https://a.example/page'), url('http://a.example/')],
      new Set(['https://a.example/']),
    )
    expect(result).toMatchObject({ bookmarks: 3, duplicates: 0 })
  })

  it('drops folders emptied by duplicates, keeps folders that were empty', () => {
    const result = withoutDuplicates(
      [
        { kind: 'folder', title: 'Seen', children: [url('https://a.example/')] },
        {
          kind: 'folder',
          title: 'Outer',
          children: [{ kind: 'folder', title: 'Inner', children: [url('https://a.example/')] }],
        },
        { kind: 'folder', title: 'Empty', children: [] },
      ],
      new Set(['https://a.example/']),
    )
    expect(result).toEqual({
      tree: [{ kind: 'folder', title: 'Empty', children: [] }],
      bookmarks: 0,
      folders: 1,
      duplicates: 2,
    })
  })
})
