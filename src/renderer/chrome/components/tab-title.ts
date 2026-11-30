import type { TabState } from '@shared/ipc/contract'

export const NEW_TAB_TITLE = 'New Tab'

/** The label shown for a tab: its title, else the URL's host, else "New Tab". */
export function tabDisplayTitle(tab: Pick<TabState, 'title' | 'url'>): string {
  const title = tab.title.trim()
  if (title !== '') return title
  if (URL.canParse(tab.url)) {
    const host = new URL(tab.url).host
    if (host !== '') return host
  }
  return NEW_TAB_TITLE
}

/** True for Dainamo's own pages (`dainamo://…`), which show the Dainamo mark as their icon. */
export function isInternalPageUrl(url: string): boolean {
  return url.toLowerCase().startsWith('dainamo://')
}
