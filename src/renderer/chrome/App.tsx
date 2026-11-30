import { useEffect } from 'react'
import { BookmarkEditorBar } from './components/BookmarkEditorBar'
import { ContentArea } from './components/ContentArea'
import { ExternalRequestBar } from './components/ExternalRequestBar'
import { TitleBar } from './components/TitleBar'
import { Toolbar } from './components/Toolbar'
import { syncDownloads } from './state/downloads'
import { syncTabs } from './state/tabs'
import { syncWindowState } from './state/window-state'

/**
 * Browser UI shell: title bar (with the tab strip), the navigation toolbar, the bookmark
 * editor and the external-app prompt when open, then the web content area. The content area measures itself,
 * so its reported insets follow whatever sits above it.
 */
export function App() {
  useEffect(() => syncWindowState(), [])
  useEffect(() => syncTabs(), [])
  useEffect(() => syncDownloads(), [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Toolbar />
      <BookmarkEditorBar />
      <ExternalRequestBar />
      <ContentArea />
    </div>
  )
}
