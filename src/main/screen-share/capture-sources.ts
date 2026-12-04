import type { ScreenShareSource } from '@shared/ipc/contract'
import { cleanShareName, SCREEN_SHARE_LIMITS } from '@shared/screen-share'

/**
 * The picker's rows (D-157): screens and windows from `desktopCapturer.getSources`, and the
 * user's other tabs. Main keeps what each row stands for; the browser UI gets opaque ids,
 * cleaned names and bounded thumbnails only, and can only answer with one of those ids.
 */

/** The parts of a NativeImage a thumbnail is made from. */
export interface ThumbnailImage {
  isEmpty(): boolean
  toJPEG(quality: number): Buffer
}

/** A `DesktopCapturerSource`, the parts used. */
export interface DesktopSource {
  readonly id: string
  readonly name: string
  readonly thumbnail: ThumbnailImage | null
}

/** A tab that may be shared: its webContents, the document it shows, its title and URL. */
export interface TabSource {
  readonly contentsId: number
  /** `Tab.document` when listed: a choice is refused once the tab shows another page. */
  readonly document: number
  readonly title: string
  readonly url: string
}

/**
 * Dainamo's windows never offered (its private windows, D-157). `unmatched`: a private
 * window's media source id could not be read, so no window at all is offered (fail closed).
 */
export interface WindowExclusion {
  readonly ids: ReadonlySet<string>
  readonly unmatched: boolean
}

/** What a row stands for, kept in main. */
export type OfferedSource =
  | {
      readonly kind: 'screen' | 'window'
      /** The `DesktopCapturerSource` id, handed to Electron as is. */
      readonly desktopId: string
      readonly name: string
    }
  | {
      readonly kind: 'tab'
      readonly contentsId: number
      readonly document: number
      readonly name: string
    }

export interface SourceRows {
  readonly rows: readonly ScreenShareSource[]
  readonly offered: ReadonlyMap<string, OfferedSource>
}

/** `screen:<n>:<n>` or `window:<id>:<n>` (Electron's format); anything else is dropped. */
const DESKTOP_ID = /^(screen|window):([\w-]{1,40}):([\w-]{1,40})$/

const JPEG_PREFIX = 'data:image/jpeg;base64,'
const JPEG_QUALITY = 70

/** A thumbnail as a JPEG data URL, or null when it is empty, fails or is too large. */
export function thumbnailUrl(image: ThumbnailImage | null): string | null {
  if (image === null || image.isEmpty()) return null
  const url = JPEG_PREFIX + image.toJPEG(JPEG_QUALITY).toString('base64')
  return url.length > JPEG_PREFIX.length && url.length <= SCREEN_SHARE_LIMITS.maxThumbnailLength
    ? url
    : null
}

/**
 * The native window id inside a desktop or BrowserWindow media source id (`window:<id>:…`),
 * which is how a source is matched to one of Dainamo's own windows.
 */
export function nativeWindowIdOf(mediaSourceId: string): string | null {
  const match = DESKTOP_ID.exec(mediaSourceId)
  return match?.[1] === 'window' ? (match[2] ?? null) : null
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.slice(0, SCREEN_SHARE_LIMITS.maxDetailLength)
  } catch {
    // Callers list only http(s) tabs, whose URLs parse; an odd one shows no host.
    return ''
  }
}

/**
 * Rows for screens and windows. `excluded` names native window ids that must never be
 * offered (Dainamo's private windows, D-157); when one could not be matched, no window is
 * offered. At most `maxScreens` and `maxWindows`; the rest are left out.
 *
 * A row's name is also what Electron gives the page as the video track's label: the page can
 * read the cleaned window title it shares.
 */
export function desktopRows(
  sources: readonly DesktopSource[],
  excluded: WindowExclusion,
): SourceRows {
  const rows: ScreenShareSource[] = []
  const offered = new Map<string, OfferedSource>()
  const counts = { screen: 0, window: 0 }
  for (const source of sources) {
    const match = DESKTOP_ID.exec(source.id)
    const kind = match?.[1] as 'screen' | 'window' | undefined
    if (kind === undefined || match === null) continue
    if (kind === 'window' && (excluded.unmatched || excluded.ids.has(match[2] ?? ''))) continue
    const max = kind === 'screen' ? SCREEN_SHARE_LIMITS.maxScreens : SCREEN_SHARE_LIMITS.maxWindows
    if (counts[kind] >= max) continue
    counts[kind] += 1
    const id = `${kind}-${String(counts[kind])}`
    const name = cleanShareName(
      source.name,
      kind === 'screen' ? `Screen ${String(counts.screen)}` : 'Untitled window',
      SCREEN_SHARE_LIMITS.maxNameLength,
    )
    rows.push({ id, kind, name, detail: '', thumbnail: thumbnailUrl(source.thumbnail) })
    offered.set(id, { kind, desktopId: source.id, name })
  }
  return { rows, offered }
}

/** Rows for tabs (no thumbnails: background pages may not have painted), at most `maxTabs`. */
export function tabRows(tabs: readonly TabSource[]): SourceRows {
  const rows: ScreenShareSource[] = []
  const offered = new Map<string, OfferedSource>()
  for (const tab of tabs.slice(0, SCREEN_SHARE_LIMITS.maxTabs)) {
    const id = `tab-${String(rows.length + 1)}`
    const name = cleanShareName(tab.title, 'Untitled page', SCREEN_SHARE_LIMITS.maxNameLength)
    rows.push({ id, kind: 'tab', name, detail: hostOf(tab.url), thumbnail: null })
    offered.set(id, { kind: 'tab', contentsId: tab.contentsId, document: tab.document, name })
  }
  return { rows, offered }
}
