import { useRef } from 'react'
import { useContentInsets } from '../layout/use-content-insets'
import { selectActiveTab, useTabs } from '../state/tabs'
import { CrashedPanel } from './CrashedPanel'

/**
 * The web content area. The main process lays the active tab's native view over this box
 * (it paints above the DOM), using the insets reported here. Panels that replace the page,
 * such as the crash panel, render here while main hides the view.
 */
export function ContentArea() {
  const ref = useRef<HTMLElement>(null)
  useContentInsets(ref)
  const activeTab = useTabs(selectActiveTab)

  return (
    <main
      ref={ref}
      data-testid="content-area"
      className="relative flex min-h-0 flex-1 items-center justify-center bg-surface-1"
    >
      {activeTab?.isCrashed === true && <CrashedPanel tabId={activeTab.id} />}
    </main>
  )
}
