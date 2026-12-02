import { useEffect } from 'react'
import { AiSidebar } from './components/AiSidebar'
import { AuthPromptBar } from './components/AuthPromptBar'
import { BarItemEditorBar } from './components/BarItemEditorBar'
import { BookmarkEditorBar } from './components/BookmarkEditorBar'
import { BookmarksBar } from './components/BookmarksBar'
import { ContentArea } from './components/ContentArea'
import { ExternalRequestBar } from './components/ExternalRequestBar'
import { FindBar } from './components/FindBar'
import { PermissionPromptBar } from './components/PermissionPromptBar'
import { ShieldPanel } from './components/ShieldPanel'
import { TitleBar } from './components/TitleBar'
import { Toolbar } from './components/Toolbar'
import { syncBookmarksBar } from './state/bookmarks-bar'
import { syncDownloads } from './state/downloads'
import { syncFindFocus } from './state/find-focus'
import { syncShield } from './state/shield'
import { syncSidebar } from './state/sidebar'
import { syncTabs } from './state/tabs'
import { syncWindowState } from './state/window-state'

/**
 * Browser UI shell: title bar (with the tab strip), the navigation toolbar and the bookmarks
 * bar; below them the tab's bars (the shield's panel, bookmark editors, external-app,
 * permission and sign-in prompts, find) above the web
 * content area, and the AI sidebar to the right. The content area measures itself, so its
 * reported insets follow whatever sits above or beside it.
 */
export function App() {
  useEffect(() => syncWindowState(), [])
  useEffect(() => syncTabs(), [])
  useEffect(() => syncDownloads(), [])
  useEffect(() => syncSidebar(), [])
  useEffect(() => syncFindFocus(), [])
  useEffect(() => syncBookmarksBar(), [])
  useEffect(() => syncShield(), [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Toolbar />
      <BookmarksBar />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <ShieldPanel />
          <BookmarkEditorBar />
          <BarItemEditorBar />
          <ExternalRequestBar />
          <PermissionPromptBar />
          <AuthPromptBar />
          <FindBar />
          <ContentArea />
        </div>
        <AiSidebar />
      </div>
    </div>
  )
}
