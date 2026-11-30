import type { MouseEvent } from 'react'
import type { OpenDisposition } from '@shared/ipc/contract'
import { bridge } from './bridge'

/**
 * Where a click on a history or bookmark entry opens it, as in other browsers: a plain click
 * in this tab; a middle click or Cmd/Ctrl+click in a background tab; add Shift for a
 * foreground tab.
 */
export function dispositionOf(
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey'>,
): OpenDisposition {
  const newTab = event.button === 1 || event.metaKey || event.ctrlKey
  if (!newTab) return 'current'
  return event.shiftKey ? 'new-tab' : 'background-tab'
}

/** Opens a web link through the main process, which re-checks it (never a raw href). */
export function openLink(url: string, disposition: OpenDisposition): void {
  if (bridge === undefined) return
  bridge.pages.openUrl(url, disposition).catch((error: unknown) => {
    console.error('[pages] open link failed', { disposition }, error)
  })
}
