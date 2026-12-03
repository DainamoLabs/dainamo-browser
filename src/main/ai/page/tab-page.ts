import type { Tab } from '../../tabs/tab'
import type { ReadableTab } from './page-reader'
import { PAGE_TEXT_WORLD_ID } from './page-text-script'
import type { PageSource } from './page-text'

/** What `tab` shows now: its webContents, document and committed URL. */
export function currentPageOf(tab: Tab): Pick<PageSource, 'contentsId' | 'document' | 'url'> {
  return { contentsId: tab.contentsId, document: tab.document, url: tab.committedUrl }
}

/** How long "Load and attach" waits for a tab it just loaded (P3-2, D-140). */
export const TAB_LOAD_TIMEOUT_MS = 15_000

/**
 * Resolves when `tab`'s page next stops loading, is destroyed, or after `timeoutMs`: for a tab
 * that was just given its page (`TabManager.loadInBackground`), whose load has started but
 * not ended. The listeners are removed in every case.
 */
export function nextLoadEnd(tab: Tab, timeoutMs = TAB_LOAD_TIMEOUT_MS): Promise<void> {
  const { contents } = tab
  if (contents.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      contents.off('did-stop-loading', done)
      contents.off('destroyed', done)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    contents.on('did-stop-loading', done)
    contents.on('destroyed', done)
  })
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
