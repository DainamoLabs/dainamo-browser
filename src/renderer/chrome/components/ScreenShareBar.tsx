import { ScreenShare } from 'lucide-react'
import { shareKindText } from '@shared/screen-share'
import { Button } from '../../ui/components/Button'
import { stopSharing, useScreenShare } from '../state/screen-share'
import { selectActiveTab, useTabs } from '../state/tabs'
import { OriginText } from './OriginText'

/**
 * Says that the active tab's page was given a screen, a window or a tab (D-158), above the
 * content area, for as long as main counts the share: until the page leaves (navigation,
 * reload, closing, a crash) or Stop sharing. Electron can neither stop a capture nor tell
 * when a page stopped one, so Stop reloads the page, and the bar always says so. When the
 * active tab is itself being shared, it says with whom, and Stop reloads the sharing page.
 * Names and origins are text only.
 */
export function ScreenShareBar() {
  const tab = useTabs(selectActiveTab)
  const share = useScreenShare(
    (store) => store.state.shares.find((candidate) => candidate.tabId === tab?.id) ?? null,
  )
  const captured = useScreenShare(
    (store) => store.state.captured.find((candidate) => candidate.tabId === tab?.id) ?? null,
  )
  if (tab === null) return null
  if (share === null) {
    if (captured === null) return null
    return (
      <section
        data-testid="screen-share-captured-bar"
        aria-label="Screen sharing"
        className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
      >
        <ScreenShare size={16} strokeWidth={1.75} aria-hidden="true" className="text-accent" />
        <p className="flex min-w-0 flex-1 overflow-hidden text-[13px] whitespace-pre text-text-muted">
          <span className="shrink-0">This tab is shared with </span>
          <OriginText origin={captured.origin} testId="screen-share-captured-origin" />
        </p>
        <span className="shrink-0 text-[12px] text-text-subtle">
          Stopping reloads the sharing page
        </span>
        <Button
          data-testid="screen-share-stop"
          onClick={() => {
            stopSharing(tab.id)
          }}
        >
          Stop sharing
        </Button>
      </section>
    )
  }
  return (
    <section
      data-testid="screen-share-bar"
      data-kind={share.kind}
      aria-label="Screen sharing"
      className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface-1 px-3"
    >
      <ScreenShare size={16} strokeWidth={1.75} aria-hidden="true" className="text-accent" />
      <p className="flex min-w-0 flex-1 overflow-hidden text-[13px] whitespace-pre text-text-muted">
        <span className="shrink-0">{`Sharing ${shareKindText(share.kind)} with `}</span>
        <OriginText origin={share.origin} testId="screen-share-bar-origin" />
        <span
          data-testid="screen-share-bar-name"
          className="min-w-0 shrink truncate text-text-subtle [unicode-bidi:plaintext]"
        >
          {` · ${share.name}`}
        </span>
      </p>
      <span className="shrink-0 text-[12px] text-text-subtle">Stopping reloads the page</span>
      <Button
        data-testid="screen-share-stop"
        onClick={() => {
          stopSharing(tab.id)
        }}
      >
        Stop sharing
      </Button>
    </section>
  )
}
