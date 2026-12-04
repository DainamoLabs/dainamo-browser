import { create } from 'zustand'
import type { ScreenShareState } from '@shared/ipc/contract'
import { bridge } from '../bridge'

interface ScreenShareStore {
  /** Main's screen sharing state for this window (D18): main owns it, the UI renders it. */
  readonly state: ScreenShareState
  /** Why the last action did nothing, or null. */
  readonly notice: string | null
}

export const useScreenShare = create<ScreenShareStore>(() => ({
  state: { picker: null, shares: [], captured: [], stopped: [] },
  notice: null,
}))

function report(action: string) {
  return (error: unknown) => {
    console.error(`[screen-share] ${action} failed`, error)
    useScreenShare.setState({ notice: 'That did not work. Try again.' })
  }
}

/** Shares the chosen row; "gone" means the request ended meanwhile (the picker closes). */
export async function chooseShareSource(
  requestId: number,
  sourceId: string,
  audio: boolean,
): Promise<void> {
  try {
    await bridge.screenShare.choose(requestId, sourceId, audio)
    useScreenShare.setState({ notice: null })
  } catch (error) {
    report('sharing')(error)
  }
}

/** Cancel, Esc: the page is told the user said no. */
export function cancelShare(requestId: number): void {
  bridge.screenShare.cancel(requestId).catch(report('cancelling'))
}

/** Stop sharing: main reloads the tab's page. */
export function stopSharing(tabId: number): void {
  bridge.screenShare.stop(tabId).catch(report('stopping'))
}

export function openScreenRecordingSettings(requestId: number): void {
  bridge.screenShare.openSystemSettings(requestId).catch(report('opening System Settings'))
}

/** Follows main's screen sharing state for this window. Returns a cleanup function. */
export function syncScreenShare(): () => void {
  let changed = false
  const unsubscribe = bridge.screenShare.onStateChanged((state) => {
    changed = true
    useScreenShare.setState({ state, notice: null })
  })
  bridge.screenShare
    .getState()
    .then((state) => {
      // An event may overtake the first read; the read must not undo it.
      if (!changed) useScreenShare.setState({ state })
    })
    .catch((error: unknown) => {
      console.error('[screen-share] reading the state failed', error)
    })
  return unsubscribe
}
