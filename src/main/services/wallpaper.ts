import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from '../logging'

/** Largest image accepted as a wallpaper. */
export const MAX_WALLPAPER_BYTES = 15 * 1024 * 1024

export const WALLPAPER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/avif'] as const
export type WallpaperType = (typeof WALLPAPER_TYPES)[number]

/** File extensions the picker offers. The bytes decide the type, never the extension. */
export const WALLPAPER_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif'] as const

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length))

/**
 * The image type of `bytes` by their signature, or null for anything else. Only the formats
 * the new-tab page accepts are recognised (no SVG: it can carry script and markup).
 */
export function sniffImageType(bytes: Uint8Array): WallpaperType | null {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length >= PNG.length && PNG.every((byte, i) => bytes[i] === byte)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return 'image/webp'
  }
  // ISO-BMFF: a leading `ftyp` box whose major or a compatible brand is AVIF.
  if (bytes.length >= 16 && ascii(bytes, 4, 4) === 'ftyp') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const boxSize = Math.min(view.getUint32(0), bytes.length, 256)
    const brands = [ascii(bytes, 8, 4)]
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) brands.push(ascii(bytes, offset, 4))
    if (brands.some((brand) => brand === 'avif' || brand === 'avis')) return 'image/avif'
  }
  return null
}

/** Why an image was not accepted as the wallpaper. */
export class WallpaperRejectedError extends Error {
  constructor(readonly reason: 'too-large' | 'unsupported') {
    super(reason === 'too-large' ? 'the image is too large' : 'not a supported image')
    this.name = 'WallpaperRejectedError'
  }
}

export interface WallpaperInfo {
  /**
   * Changes whenever the image does (a hash of its bytes); the page adds it to the image URL,
   * which is then cached as immutable.
   */
  readonly version: string
}

/**
 * The new-tab wallpaper: one image copied into the profile (`<profile>/wallpaper/image`), so
 * the original can move or disappear. The file is the only state: there is a wallpaper if and
 * only if it exists. It is served same-origin to dainamo://newtab (D-024).
 */
export interface WallpaperStore {
  current(): Promise<WallpaperInfo | null>
  /**
   * Copies the image at `sourcePath` (chosen by the user in a native dialog) over the current
   * one. Throws WallpaperRejectedError for files over MAX_WALLPAPER_BYTES or that are not PNG,
   * JPEG, WebP or AVIF images by their bytes.
   */
  replace(sourcePath: string): Promise<WallpaperInfo>
  /**
   * The image, its type and version, or null if there is none (or it is no longer a valid
   * image).
   */
  read(): Promise<{
    readonly data: Buffer
    readonly type: WallpaperType
    readonly version: string
  } | null>
  remove(): Promise<void>
}

export function createWallpaperStore({
  directory,
  log,
}: {
  readonly directory: string
  readonly log: Logger
}): WallpaperStore {
  const imagePath = join(directory, 'image')

  /**
   * The version of the image file, by a fingerprint of its metadata. Timestamps alone can
   * repeat (same millisecond, or 1–2 s granularity on FAT and network file systems), so the
   * version is a hash of the bytes; the fingerprint only saves rehashing an unchanged file.
   */
  let known: { readonly fingerprint: string; readonly version: string } | null = null
  const fingerprintOf = (info: { ino: number; size: number; mtimeMs: number; ctimeMs: number }) =>
    `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`

  return {
    async current() {
      try {
        const info = await stat(imagePath)
        if (!info.isFile()) return null
        const fingerprint = fingerprintOf(info)
        if (known?.fingerprint !== fingerprint) {
          known = { fingerprint, version: versionOf(await readFile(imagePath)) }
        }
        return { version: known.version }
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },

    async replace(sourcePath) {
      const data = await readImageFile(sourcePath)

      await mkdir(directory, { recursive: true })
      // Written next to the image and renamed over it, so the page never sees half a file.
      const temporary = join(directory, `.image-${randomUUID()}.tmp`)
      try {
        await writeNew(temporary, data)
        await rename(temporary, imagePath)
      } catch (error) {
        await rm(temporary, { force: true }).catch((cleanup: unknown) => {
          log.warn('failed to remove a temporary wallpaper file', { error: cleanup })
        })
        throw error
      }
      const version = versionOf(data)
      known = { fingerprint: fingerprintOf(await stat(imagePath)), version }
      log.info('wallpaper replaced', { bytes: data.length })
      return { version }
    },

    async read() {
      let data: Buffer
      let fingerprint: string
      try {
        const handle = await open(imagePath, 'r')
        try {
          fingerprint = fingerprintOf(await handle.stat())
          data = await handle.readFile()
        } finally {
          await handle.close()
        }
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
      const type = sniffImageType(data)
      if (type === null || data.length > MAX_WALLPAPER_BYTES) {
        log.warn('stored wallpaper is not a valid image; ignoring it')
        return null
      }
      if (known?.fingerprint !== fingerprint) known = { fingerprint, version: versionOf(data) }
      return { data, type, version: known.version }
    },

    async remove() {
      await rm(imagePath, { force: true })
      log.info('wallpaper removed')
    },
  }
}

function versionOf(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 16)
}

/**
 * Reads a user-chosen file as a wallpaper candidate: a regular file of at most
 * MAX_WALLPAPER_BYTES whose bytes are a supported image. Opened non-blocking and checked on
 * the open handle, so a FIFO or device (even one swapped in for the chosen path) cannot block
 * a thread or be read.
 */
async function readImageFile(path: string): Promise<Buffer> {
  let handle
  try {
    // O_NONBLOCK does not exist on Windows, which has no FIFOs at file paths.
    handle = await open(
      path,
      constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NONBLOCK),
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EISDIR') {
      throw new WallpaperRejectedError('unsupported')
    }
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new WallpaperRejectedError('unsupported')
    if (info.size > MAX_WALLPAPER_BYTES) throw new WallpaperRejectedError('too-large')
    // Bounded by the limit, not the size: the file may grow while it is read.
    const buffer = Buffer.alloc(MAX_WALLPAPER_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > MAX_WALLPAPER_BYTES) throw new WallpaperRejectedError('too-large')
    const data = buffer.subarray(0, length)
    if (sniffImageType(data) === null) throw new WallpaperRejectedError('unsupported')
    return data
  } finally {
    await handle.close()
  }
}

async function writeNew(path: string, data: Uint8Array): Promise<void> {
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
