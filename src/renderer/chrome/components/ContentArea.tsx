import { useRef } from 'react'
import { useContentInsets } from '../layout/use-content-insets'
import { useScreenShare } from '../state/screen-share'
import { selectActiveTab, useTabs } from '../state/tabs'
import { CrashedPanel } from './CrashedPanel'
import { ErrorPanel } from './ErrorPanel'

/**
 * The web content area. The main process lays the active tab's native view over this box
 * (it paints above the DOM), using the insets reported here. Panels that replace the page
 * (crash, then load error) render here while main hides the view.
 */
export function ContentArea() {
  const ref = useRef<HTMLElement>(null)
  useContentInsets(ref)

  return (
    <main
      ref={ref}
      data-testid="content-area"
      className="relative flex min-h-0 flex-1 items-center justify-center bg-surface-1"
    >
      <ReplacementPanel />
    </main>
  )
}

/** The panel shown instead of the page, if any. A crash outranks a load error. */
function ReplacementPanel() {
  const tab = useTabs(selectActiveTab)
  const stoppedForCapture = useScreenShare(
    (store) => tab !== null && store.state.stopped.includes(tab.id),
  )
  if (tab === null) return null
  if (tab.isCrashed) return <CrashedPanel tabId={tab.id} stoppedForCapture={stoppedForCapture} />
  if (tab.error !== null) {
    return <ErrorPanel tabId={tab.id} error={tab.error} canGoBack={tab.canGoBack} />
  }
  return null
}
