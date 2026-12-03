import type { Tab } from '../../tabs/tab'
import type { ReadableTab } from './page-reader'
import { PAGE_TEXT_WORLD_ID } from './page-text-script'
import type { PageSource } from './page-text'

/** What `tab` shows now: its webContents, document and committed URL. */
export function currentPageOf(tab: Tab): Pick<PageSource, 'contentsId' | 'document' | 'url'> {
  return { contentsId: tab.contentsId, document: tab.document, url: tab.committedUrl }
}

/**
 * `tab` as the page reader sees it (D-120): what it shows now, and a way to run the fixed
 * page-text script in its top frame's own isolated world. The browser UI never supplies
 * anything here: main picks the tab (the window's active one, or the one a context menu
 * was opened on).
 */
export function readableTab(tab: Tab): ReadableTab {
  const state = tab.snapshot()
  return {
    tabId: tab.id,
    ...currentPageOf(tab),
    title: state.title,
    failed: state.error !== null || state.isCrashed,
    run: (code) => {
      if (tab.contents.isDestroyed()) return Promise.reject(new Error('the tab closed'))
      return tab.contents.executeJavaScriptInIsolatedWorld(PAGE_TEXT_WORLD_ID, [{ code }])
    },
    current: () => (tab.contents.isDestroyed() ? undefined : currentPageOf(tab)),
  }
}
