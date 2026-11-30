import { create } from 'zustand'
import type { DownloadSummary } from '@shared/ipc/contract'
import { bridge } from '../bridge'

/** Mirror of main's download summary (the toolbar's downloads button). */
export const useDownloads = create<DownloadSummary>(() => ({
  active: 0,
  receivedBytes: 0,
  totalBytes: 0,
  indeterminate: false,
  started: 0,
}))

/** Mirrors main's summary into the store. Returns a cleanup function. */
export function syncDownloads(): () => void {
  let receivedPush = false
  const unsubscribe = bridge.downloads.onSummaryChanged((summary) => {
    receivedPush = true
    useDownloads.setState(summary)
  })
  bridge.downloads
    .getSummary()
    .then((summary) => {
      if (!receivedPush) useDownloads.setState(summary)
    })
    .catch((error: unknown) => {
      console.error('[downloads] initial summary unavailable', error)
    })
  return unsubscribe
}
