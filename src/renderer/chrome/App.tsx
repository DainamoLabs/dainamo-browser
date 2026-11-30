import { useEffect } from 'react'
import { ContentArea } from './components/ContentArea'
import { TitleBar } from './components/TitleBar'
import { syncTabs } from './state/tabs'
import { syncWindowState } from './state/window-state'

/**
 * Browser UI shell: title bar (with the tab strip) above the web content area.
 * Navigation controls (M3) go between the two as a toolbar row; the content area measures
 * itself, so its reported insets follow automatically.
 */
export function App() {
  useEffect(() => syncWindowState(), [])
  useEffect(() => syncTabs(), [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <ContentArea />
    </div>
  )
}
