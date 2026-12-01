import { useEffect } from 'react'
import { AiSidebar } from './components/AiSidebar'
import { AuthPromptBar } from './components/AuthPromptBar'
import { BookmarkEditorBar } from './components/BookmarkEditorBar'
import { ContentArea } from './components/ContentArea'
import { ExternalRequestBar } from './components/ExternalRequestBar'
import { FindBar } from './components/FindBar'
import { PermissionPromptBar } from './components/PermissionPromptBar'
import { TitleBar } from './components/TitleBar'
import { Toolbar } from './components/Toolbar'
import { syncDownloads } from './state/downloads'
import { syncFindFocus } from './state/find-focus'
import { syncSidebar } from './state/sidebar'
import { syncTabs } from './state/tabs'
import { syncWindowState } from './state/window-state'

/**
 * Browser UI shell: title bar (with the tab strip) and the navigation toolbar; below them
 * the tab's bars (bookmark editor, external-app, permission and sign-in prompts, find) above the web
 * content area, and the AI sidebar to the right. The content area measures itself, so its
 * reported insets follow whatever sits above or beside it.
 */
export function App() {
  useEffect(() => syncWindowState(), [])
  useEffect(() => syncTabs(), [])
  useEffect(() => syncDownloads(), [])
  useEffect(() => syncSidebar(), [])
  useEffect(() => syncFindFocus(), [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <BookmarkEditorBar />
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
