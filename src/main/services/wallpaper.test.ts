import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { testLogger } from '../storage/testing'
import {
  createWallpaperStore,
  MAX_WALLPAPER_BYTES,
  sniffImageType,
  WallpaperRejectedError,
  type WallpaperStore,
} from './wallpaper'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])
const ftyp = (major: string, compatible: string[]) => {
  const body = Buffer.concat([
    Buffer.from('ftyp'),
    Buffer.from(major),
    Buffer.alloc(4),
    ...compatible.map((brand) => Buffer.from(brand)),
  ])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length + 4)
  return Buffer.concat([size, body, Buffer.alloc(8)])
}

describe('sniffImageType', () => {
  it('recognises PNG, JPEG, WebP and AVIF by their bytes', () => {
    expect(sniffImageType(PNG)).toBe('image/png')
    expect(sniffImageType(JPEG)).toBe('image/jpeg')
    expect(sniffImageType(WEBP)).toBe('image/webp')
    expect(sniffImageType(ftyp('avif', ['mif1', 'miaf']))).toBe('image/avif')
    expect(sniffImageType(ftyp('mif1', ['miaf', 'avif']))).toBe('image/avif')
  })

  it.each([
    ['empty', Buffer.alloc(0)],
    ['text', Buffer.from('not an image at all')],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')],
    ['html', Buffer.from('<!doctype html><script>alert(1)</script>')],
    ['gif', Buffer.from('GIF89a\x01\x00\x01\x00')],
    ['truncated png', PNG.subarray(0, 7)],
    ['heic', ftyp('heic', ['mif1', 'heic'])],
    ['riff wave', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])],
  ])('rejects %s', (_name, bytes) => {
    expect(sniffImageType(bytes)).toBeNull()
  })
})

describe('wallpaper store', () => {
  let dir: string
  let store: WallpaperStore
  const wallpaperDir = () => join(dir, 'profile', 'wallpaper')

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dainamo-wallpaper-'))
    store = createWallpaperStore({ directory: wallpaperDir(), log: testLogger() })
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const source = async (name: string, data: Uint8Array) => {
    const path = join(dir, name)
    await writeFile(path, data)
    return path
  }

  it('copies an image into the profile, replaces it, and removes it', async () => {
    expect(await store.current()).toBeNull()
    expect(await store.read()).toBeNull()

    const first = await store.replace(await source('photo.png', PNG))
    expect(first.version).toMatch(/^[0-9a-f]{16}$/)
    expect(await store.current()).toEqual(first)
    expect(await store.read()).toEqual({ data: PNG, type: 'image/png', version: first.version })

    // The type comes from the bytes, not the name.
    const jpegPath = await source('actually-a-jpeg.png', JPEG)
    const second = await store.replace(jpegPath)
    expect(await store.read()).toEqual({ data: JPEG, type: 'image/jpeg', version: second.version })
    // A fresh store (a restart) derives the same version from the bytes.
    const restarted = createWallpaperStore({ directory: wallpaperDir(), log: testLogger() })
    expect((await restarted.read())?.version).toBe(second.version)
    // A copy: the original can go away.
    await rm(jpegPath)
    expect((await store.read())?.type).toBe('image/jpeg')
    // No temporary files are left behind.
    expect(await readdir(wallpaperDir())).toEqual(['image'])

    await store.remove()
    expect(await store.current()).toBeNull()
    expect(await store.read()).toBeNull()
    await store.remove()
  })

  it('rejects files that are not supported images, keeping the current one', async () => {
    await store.replace(await source('a.png', PNG))
    for (const data of [Buffer.from('<svg/>'), Buffer.from('hello'), Buffer.alloc(0)]) {
      const path = await source('fake.png', data)
      await expect(store.replace(path)).rejects.toEqual(new WallpaperRejectedError('unsupported'))
    }
    await expect(store.replace(dir)).rejects.toEqual(new WallpaperRejectedError('unsupported'))
    expect((await store.read())?.data).toEqual(PNG)
  })

  it('rejects images over the size limit', async () => {
    const path = await source('huge.png', PNG)
    await truncate(path, MAX_WALLPAPER_BYTES + 1)
    await expect(store.replace(path)).rejects.toEqual(new WallpaperRejectedError('too-large'))
    expect(await store.current()).toBeNull()

    await truncate(path, MAX_WALLPAPER_BYTES)
    expect((await store.replace(path)).version).toMatch(/^[0-9a-f]{16}$/)
  })

  it('reports a missing source file as an error', async () => {
    await expect(store.replace(join(dir, 'missing.png'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('ignores a stored file that is not a valid image', async () => {
    await store.replace(await source('a.png', PNG))
    await writeFile(join(wallpaperDir(), 'image'), '<script>alert(1)</script>')
    expect(await store.read()).toBeNull()
  })

  it('versions the image by its bytes, not its timestamps', async () => {
    const a = await source('a.png', PNG)
    const b = await source(
      'b.png',
      Buffer.concat([PNG.subarray(0, PNG.length - 1), Buffer.from([0])]),
    )
    const first = await store.replace(a)
    const second = await store.replace(b)
    expect(second.version).not.toBe(first.version)
    expect(await store.current()).toEqual(second)

    // Same size and timestamp (as on a file system with coarse times): still a new version.
    const image = join(wallpaperDir(), 'image')
    const when = new Date(2026, 0, 1)
    await utimes(image, when, when)
    const before = await store.current()
    // The change time (ctime) is what still tells the files apart. Windows stamps it from a
    // clock that ticks every ~16 ms, so a rewrite within one tick would look unchanged there.
    if (process.platform === 'win32') await new Promise((resolve) => setTimeout(resolve, 50))
    await writeFile(image, PNG)
    await utimes(image, when, when)
    const fresh = createWallpaperStore({ directory: wallpaperDir(), log: testLogger() })
    expect((await fresh.current())?.version).toBe(first.version)
    expect(before?.version).toBe(second.version)
    expect((await store.current())?.version).toBe(first.version)
    // The same bytes get the same version.
    expect((await store.replace(a)).version).toBe(first.version)
  })

  it.skipIf(process.platform === 'win32')('refuses a FIFO without blocking on it', async () => {
    const fifo = join(dir, 'pipe.png')
    execFileSync('mkfifo', [fifo])
    await expect(store.replace(fifo)).rejects.toEqual(new WallpaperRejectedError('unsupported'))
  })
})
