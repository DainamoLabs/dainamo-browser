import type { DownloadSummary } from '@shared/ipc/contract'

/** Overall progress of active downloads, 0–1, or null when it is unknown or nothing is active. */
export function downloadProgress(summary: DownloadSummary): number | null {
  if (summary.active === 0 || summary.indeterminate || summary.totalBytes <= 0) return null
  return Math.min(1, Math.max(0, summary.receivedBytes / summary.totalBytes))
}
