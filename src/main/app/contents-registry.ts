import type { WebContents } from 'electron'

/**
 * What each webContents is, by id: the browser UI, a tab, a window's address-bar
 * suggestion overlay, or the hidden import sandbox (D-087). The IPC sender policy and
 * navigation guards consult this, so a webContents is only trusted after its owner
 * registered it.
 */
export type ContentsRole = 'browser-ui' | 'tab' | 'suggestions' | 'import-sandbox'

export interface ContentsRegistry {
  readonly register: (contents: WebContents, role: ContentsRole) => void
  readonly roleOf: (webContentsId: number) => ContentsRole | undefined
}

export function createContentsRegistry(): ContentsRegistry {
  const roles = new Map<number, ContentsRole>()
  return {
    register(contents, role) {
      const { id } = contents
      if (roles.has(id)) throw new Error(`webContents ${id} is already registered`)
      roles.set(id, role)
      contents.once('destroyed', () => roles.delete(id))
    },
    roleOf: (id) => roles.get(id),
  }
}
