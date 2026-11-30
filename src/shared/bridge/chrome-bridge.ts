import type { AppInfo, ContentInsets, TabId, TabsSnapshot, WindowState } from '../ipc/contract'
import type { Platform } from '../platform'

/** The API the browser UI preload exposes as `window.dainamo`. */
export interface ChromeBridge {
  readonly platform: Platform
  readonly versions: Readonly<{ electron: string; chrome: string }>
  readonly app: {
    getInfo(): Promise<AppInfo>
  }
  readonly window: {
    getState(): Promise<WindowState>
    /** Returns an unsubscribe function. */
    onStateChanged(listener: (state: WindowState) => void): () => void
  }
  /** Tabs of this window. The main process owns tab state; these are intents. */
  readonly tabs: {
    getState(): Promise<TabsSnapshot>
    create(options?: { readonly url?: string; readonly active?: boolean }): Promise<TabId>
    activate(tabId: TabId): Promise<void>
    close(tabId: TabId): Promise<void>
    reload(tabId: TabId): Promise<void>
    move(tabId: TabId, toIndex: number): Promise<void>
    /** Coalesced snapshots of this window's tabs. Returns an unsubscribe function. */
    onStateChanged(listener: (snapshot: TabsSnapshot) => void): () => void
  }
  readonly layout: {
    /** Reports where the web content area is, so the main process can position tab views. */
    setContentInsets(insets: ContentInsets): Promise<void>
  }
}
