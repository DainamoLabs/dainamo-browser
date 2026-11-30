import type { Download, DownloadEvent } from '@shared/ipc/contract'

const UNITS = ['KB', 'MB', 'GB', 'TB'] as const

/** 0 B, 812 B, 1.4 KB, 12 KB, 3.2 MB … (1024-based, as file managers on most systems). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`
  let value = bytes
  let unit: (typeof UNITS)[number] = 'KB'
  for (const candidate of UNITS) {
    value /= 1024
    unit = candidate
    if (value < 1024) break
  }
  return `${value < 10 ? value.toFixed(1) : String(Math.round(value))} ${unit}`
}

/** Where a download came from, for its status line: a host, or nothing for data: URLs. */
export function sourceLabel(url: string): string {
  // The bare "data:" kept for inline downloads has no source to show.
  const parsed = URL.parse(url)
  if (parsed?.protocol !== 'http:' && parsed?.protocol !== 'https:') return ''
  return parsed.host.replace(/^www\./, '')
}

/** The status line under a download's name. */
export function statusText(download: Download): string {
  const size =
    download.totalBytes > 0
      ? `${formatBytes(download.receivedBytes)} of ${formatBytes(download.totalBytes)}`
      : formatBytes(download.receivedBytes)
  switch (download.state) {
    case 'progressing':
      return download.paused ? `Paused — ${size}` : size
    case 'interrupted':
      return download.canResume ? `Interrupted — ${size}` : 'Failed'
    case 'cancelled':
      return 'Cancelled'
    case 'completed':
      return download.fileMissing ? 'Deleted' : formatBytes(download.receivedBytes)
  }
}

/** Progress of a download in progress, 0–1, or null if its size is unknown. */
export function progressOf(download: Download): number | null {
  if (download.totalBytes <= 0) return null
  return Math.min(1, download.receivedBytes / download.totalBytes)
}

/** Applies a pushed change to the list the page shows (newest first). */
export function applyDownloadEvent(list: readonly Download[], event: DownloadEvent): Download[] {
  switch (event.kind) {
    case 'updated': {
      const { download } = event
      if (!list.some((item) => item.id === download.id)) return [download, ...list]
      return list.map((item) => (item.id === download.id ? download : item))
    }
    case 'removed':
      return list.filter((item) => item.id !== event.id)
    case 'cleared':
      return list.filter((item) => item.state === 'progressing')
  }
}
