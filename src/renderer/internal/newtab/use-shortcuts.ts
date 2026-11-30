import { useCallback, useEffect, useState } from 'react'
import type { Shortcut } from '@shared/ipc/contract'
import { bridge } from '../bridge'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { moveItem } from './move-item'

export interface ShortcutsState {
  /** Null until loaded. */
  readonly shortcuts: readonly Shortcut[] | null
  /** Rejects with main's error (e.g. a URL that is not a web page). */
  readonly add: (shortcut: { readonly url: string; readonly title: string }) => Promise<void>
  readonly update: (
    id: number,
    changes: { readonly url: string; readonly title: string },
  ) => Promise<void>
  readonly remove: (id: number) => void
  readonly move: (id: number, toIndex: number) => void
}

/** The shortcuts, owned by main; reloaded when the page becomes visible again. */
export function useShortcuts({ paused }: { readonly paused: boolean }): ShortcutsState {
  const [shortcuts, setShortcuts] = useState<readonly Shortcut[] | null>(null)

  const reload = useCallback(() => {
    if (bridge === undefined) return
    bridge.shortcuts
      .list()
      .then(setShortcuts)
      .catch((error: unknown) => {
        console.error('[newtab] shortcuts unavailable', error)
      })
  }, [])

  useEffect(() => {
    reload()
  }, [reload])
  useVisibilityRefresh(() => {
    // Keep an edit in progress rather than replacing the list under the user.
    if (!paused) reload()
  })

  const add = useCallback(async (shortcut: { readonly url: string; readonly title: string }) => {
    if (bridge === undefined) return
    const added = await bridge.shortcuts.add(shortcut)
    setShortcuts((previous) => (previous === null ? [added] : [...previous, added]))
  }, [])

  const update = useCallback(
    async (id: number, changes: { readonly url: string; readonly title: string }) => {
      if (bridge === undefined) return
      const updated = await bridge.shortcuts.update(id, changes)
      setShortcuts(
        (previous) =>
          previous?.map((shortcut) => (shortcut.id === id ? updated : shortcut)) ?? null,
      )
    },
    [],
  )

  const remove = useCallback(
    (id: number) => {
      if (bridge === undefined) return
      setShortcuts((previous) => previous?.filter((shortcut) => shortcut.id !== id) ?? null)
      bridge.shortcuts.remove(id).catch((error: unknown) => {
        console.error('[newtab] removing a shortcut failed', error)
        reload()
      })
    },
    [reload],
  )

  const move = useCallback(
    (id: number, toIndex: number) => {
      if (bridge === undefined) return
      setShortcuts((previous) => (previous === null ? null : moveItem(previous, id, toIndex)))
      bridge.shortcuts
        .move(id, toIndex)
        .then(setShortcuts)
        .catch((error: unknown) => {
          console.error('[newtab] moving a shortcut failed', error)
          reload()
        })
    },
    [reload],
  )

  return { shortcuts, add, update, remove, move }
}
