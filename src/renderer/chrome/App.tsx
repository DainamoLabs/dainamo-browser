import { useEffect } from 'react'
import { AiSidebar } from './components/AiSidebar'
import { AuthPromptBar } from './components/AuthPromptBar'
import { BarItemEditorBar } from './components/BarItemEditorBar'
import { BookmarkEditorBar } from './components/BookmarkEditorBar'
import { BookmarksBar } from './components/BookmarksBar'
import { ContentArea } from './components/ContentArea'
import { ExternalRequestBar } from './components/ExternalRequestBar'
import { FindBar } from './components/FindBar'
import { LoginChooserPanel } from './components/LoginChooser'
import { LoginOfferBar } from './components/LoginOfferBar'
import { PermissionPromptBar } from './components/PermissionPromptBar'
import { ShieldPanel } from './components/ShieldPanel'
import { TabOrganizerPanel } from './components/organizer/TabOrganizerPanel'
import { TitleBar } from './components/TitleBar'
import { Toolbar } from './components/Toolbar'
import { syncBookmarksBar } from './state/bookmarks-bar'
import { syncChat } from './state/chat'
import { syncDownloads } from './state/downloads'
import { syncFindFocus } from './state/find-focus'
import { syncPasswords } from './state/passwords'
import { syncShield } from './state/shield'
import { syncSidebar } from './state/sidebar'
import { syncTabOrganizer } from './state/tab-organizer'
import { syncTabs } from './state/tabs'
import { syncWindowState } from './state/window-state'

/**
 * Browser UI shell: title bar (with the tab strip), the navigation toolbar and the bookmarks
 * bar; below them the window's tab organizer panel (P3-4) and the tab's bars (the shield's
 * panel, the login chooser, bookmark editors, external-app, permission and sign-in prompts,
 * the offer to save a login, find) above the web content area, and the AI sidebar to the
 * right. The content area measures itself, so its
 * reported insets follow whatever sits above or beside it.
 */
export function App() {
  useEffect(() => syncWindowState(), [])
  useEffect(() => syncTabs(), [])
  useEffect(() => syncDownloads(), [])
  useEffect(() => syncSidebar(), [])
  useEffect(() => syncChat(), [])
  useEffect(() => syncFindFocus(), [])
  useEffect(() => syncBookmarksBar(), [])
  useEffect(() => syncShield(), [])
  useEffect(() => syncPasswords(), [])
  useEffect(() => syncTabOrganizer(), [])

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Toolbar />
      <BookmarksBar />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <TabOrganizerPanel />
          <ShieldPanel />
          <LoginChooserPanel />
          <BookmarkEditorBar />
          <BarItemEditorBar />
          <ExternalRequestBar />
          <PermissionPromptBar />
          <AuthPromptBar />
          <LoginOfferBar />
          <FindBar />
          <ContentArea />
        </div>
        <AiSidebar />
      </div>
    </div>
  )
}
