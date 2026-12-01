import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { FOLDER_TREE_PAGE } from '@shared/bookmarks'
import type { InternalBridge } from '@shared/bridge/internal-bridge'
import type { BookmarkSubfolderPage } from '@shared/ipc/contract'
import { visibleRows, type Branch, type Branches, type TreeRow } from './folder-tree'

type BookmarksApi = InternalBridge['bookmarks']

/**
 * A folder's subfolders for the tree: the first page, then more pages until at least
 * `atLeast` are loaded (as many as before a refresh) and the subfolder at `position` (on the
 * way to the shown folder) is among them.
 */
export async function loadBranch(
  api: Pick<BookmarksApi, 'listSubfolders'>,
  folderId: number,
  atLeast = 0,
  position?: number,
): Promise<Branch> {
  let page: BookmarkSubfolderPage = await api.listSubfolders(folderId)
  let folders = page.folders
  const wantsMore = () =>
    folders.length < atLeast ||
    (position !== undefined && (folders.at(-1)?.position ?? -1) < position)
  while (page.next !== null && wantsMore()) {
    page = await api.listSubfolders(folderId, page.next)
    folders = [...folders, ...page.folders]
  }
  return { folders, total: page.total, next: page.next }
}

export interface FolderBranches {
  readonly branches: Branches
  readonly expanded: ReadonlySet<number>
  /** The tree's visible rows. */
  readonly rows: readonly TreeRow[]
  /** The latest branches, for refreshes (which must not depend on them). */
  readonly branchesRef: RefObject<Branches>
  /** The open folders as of now (see `updateExpanded`). */
  readonly expandedRef: RefObject<ReadonlySet<number>>
  readonly setBranches: Dispatch<SetStateAction<Branches>>
  /**
   * Changes the open folders. The only way to: a refresh or a branch that finishes loading
   * never works from an older set than the user's last toggle.
   */
  readonly updateExpanded: (change: (current: ReadonlySet<number>) => ReadonlySet<number>) => void
  /** Opens or closes a branch; an opened branch loads its first page. */
  readonly toggle: (id: number, expand: boolean) => void
  /**
   * "Show more folders": the page after the branch's last loaded folder (D-076). If the branch
   * changed since it was loaded (that folder went elsewhere, the count changed, or the page
   * repeats a folder), the branch loads again from its start, one page further than before.
   */
  readonly loadMore: (parentId: number) => void
}

/**
 * The lazy folder tree's state (D-076): the loaded branches and the open folders. Used by the
 * bookmarks page's tree and by its "Move to…" dialog.
 */
export function useFolderBranches(
  api: Pick<BookmarksApi, 'listSubfolders'> | undefined,
  /** A branch could not be opened, or more folders could not be loaded. */
  onError: (failed: 'open' | 'load-more', error: unknown) => void,
): FolderBranches {
  const [branches, setBranches] = useState<Branches>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())
  const branchesRef = useRef<Branches>(branches)
  useEffect(() => {
    branchesRef.current = branches
  }, [branches])
  const expandedRef = useRef<ReadonlySet<number>>(expanded)
  const updateExpanded = useCallback(
    (change: (current: ReadonlySet<number>) => ReadonlySet<number>) => {
      const next = change(expandedRef.current)
      expandedRef.current = next
      setExpanded(next)
    },
    [],
  )
  const rows = useMemo(() => visibleRows(branches, expanded), [branches, expanded])

  const toggle = (id: number, expand: boolean) => {
    if (api === undefined) return
    updateExpanded((current) => {
      const next = new Set(current)
      if (expand) next.add(id)
      else next.delete(id)
      return next
    })
    if (!expand) {
      // Closed branches are not kept: a refresh reloads only open ones.
      setBranches((current) => {
        const next = new Map(current)
        next.delete(id)
        return next
      })
      return
    }
    loadBranch(api, id)
      .then((branch) => {
        // Closed again meanwhile: not kept.
        if (!expandedRef.current.has(id)) return
        setBranches((current) => new Map(current).set(id, branch))
      })
      .catch((error: unknown) => {
        onError('open', error)
      })
  }

  const loadMore = (parentId: number) => {
    if (api === undefined) return
    const branch = branches.get(parentId)
    const after = branch?.next
    if (branch === undefined || after === undefined || after === null) return
    const known = new Set(branch.folders.map((folder) => folder.id))
    api
      .listSubfolders(parentId, after)
      .then(async (page) => {
        if (!expandedRef.current.has(parentId)) return
        const changed =
          page.restarted ||
          page.total !== branch.total ||
          page.folders.some((folder) => known.has(folder.id))
        if (changed) {
          const fresh = await loadBranch(api, parentId, branch.folders.length + FOLDER_TREE_PAGE)
          if (expandedRef.current.has(parentId)) {
            setBranches((current) => new Map(current).set(parentId, fresh))
          }
          return
        }
        setBranches((current) => {
          const loaded = current.get(parentId)
          if (loaded?.next !== after) return current
          return new Map(current).set(parentId, {
            folders: [...loaded.folders, ...page.folders],
            total: page.total,
            next: page.next,
          })
        })
      })
      .catch((error: unknown) => {
        onError('load-more', error)
      })
  }

  return {
    branches,
    expanded,
    rows,
    branchesRef,
    expandedRef,
    setBranches,
    updateExpanded,
    toggle,
    loadMore,
  }
}
