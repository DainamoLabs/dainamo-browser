import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import {
  ChevronRight,
  Download,
  Folder,
  FolderInput,
  FolderPlus,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  BOOKMARK_LIST_PAGE,
  FOLDER_TREE_PAGE,
  folderOutline,
  MAX_BOOKMARK_NODES,
} from '@shared/bookmarks'
import type {
  BookmarkFolderListing,
  BookmarkNode,
  BookmarkSubfolderPage,
  ChromeProfileInfo,
} from '@shared/ipc/contract'
import { isOpenableUrl } from '@shared/security/openable-url'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { cx } from '../../ui/cx'
import { internalDrags } from '../../ui/internal-drag'
import { bridge } from '../bridge'
import { PageIcon } from '../components/PageIcon'
import { PageLayout } from '../layout/PageLayout'
import { dispositionOf, openLink } from '../open-link'
import { useVisibilityRefresh } from '../use-visibility-refresh'
import { dropPlaceOf, dropSlotFor, importMessage, type DropPlace } from './bookmark-moves'
import {
  ChromeImportDialog,
  DeleteFolderDialog,
  fieldClass,
  FolderNameDialog,
  MoveDialog,
} from './BookmarkDialogs'
import { ROOTS, visibleRows, type Branch } from './folder-tree'
import { FolderTree } from './FolderTree'

/** Whether the URL field holds something a bookmark can point to (checked again in main). */
export function isBookmarkableInput(url: string): boolean {
  return /^https?:\/\//i.test(url) && isOpenableUrl(url)
}

/**
 * The row being dragged (a bookmark or folder id), remembered by this page when the drag
 * starts. A `DataTransfer` type is never trusted for it: a page in another window can start a
 * drag carrying any type (D-075).
 */
const rowDrags = internalDrags<number>()

type Outline = readonly { readonly folder: BookmarkNode; readonly depth: number }[]

type Listing =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly listing: BookmarkFolderListing }

type Dialog =
  | { readonly kind: 'new-folder' }
  | { readonly kind: 'rename'; readonly folder: BookmarkNode }
  | {
      readonly kind: 'delete'
      readonly folder: BookmarkNode
      readonly contents: { readonly bookmarks: number; readonly folders: number }
    }
  | { readonly kind: 'move'; readonly node: BookmarkNode; readonly outline: Outline }
  | { readonly kind: 'chrome'; readonly profiles: readonly ChromeProfileInfo[] }

interface Notice {
  readonly tone: 'success' | 'error' | 'neutral'
  readonly text: string
}

/** The folder in the URL's hash (`#folder=12`, from the bar's "Show All"), if any. */
function folderFromHash(): number | null {
  const match = /^#folder=([1-9][0-9]{0,15})$/.exec(window.location.hash)
  return match?.[1] === undefined ? null : Number(match[1])
}

function report(action: string) {
  return (error: unknown) => {
    console.error(`[bookmarks] ${action} failed`, error)
  }
}

type BookmarksApi = NonNullable<typeof bridge>['bookmarks']

/**
 * A folder's subfolders for the tree: the first page, then more pages until at least
 * `atLeast` are loaded (as many as before a refresh) and the subfolder at `position` (on the
 * way to the shown folder) is among them.
 */
async function loadBranch(
  api: BookmarksApi,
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

/**
 * dainamo://bookmarks: the folder tree (D-053) on the left, the chosen folder's bookmarks and
 * subfolders on the right. Folders are created, renamed, deleted (confirmed when not empty)
 * and moved; bookmarks are edited, moved and deleted. Moving works by drag and drop and, from
 * the keyboard, with "Move to…" and Alt+Up/Down. Import and export run through native
 * dialogs main opens (D-056, D-057).
 */
export function BookmarksPage() {
  /** The tree's loaded branches (D-076): the roots, and every expanded folder's subfolders. */
  const [branches, setBranches] = useState<ReadonlyMap<number, Branch>>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set())
  const [selected, setSelected] = useState<number | null>(folderFromHash)
  const [listing, setListing] = useState<Listing>({ status: 'loading' })
  const [editingId, setEditingId] = useState<number | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  /** How many rows of the folder to show: pages of BOOKMARK_LIST_PAGE ("Show more"). */
  const [shownCount, setShownCount] = useState(BOOKMARK_LIST_PAGE)
  const generation = useRef(0)
  /** The latest branches, for refreshes (which must not depend on them). */
  const branchesRef = useRef(branches)
  useEffect(() => {
    branchesRef.current = branches
  }, [branches])
  /**
   * The open folders as of now: changed only through `updateExpanded`, so a refresh or a
   * branch that finishes loading never works from an older set than the user's last toggle.
   */
  const expandedRef = useRef<ReadonlySet<number>>(expanded)
  const updateExpanded = useCallback(
    (change: (current: ReadonlySet<number>) => ReadonlySet<number>) => {
      const next = change(expandedRef.current)
      expandedRef.current = next
      setExpanded(next)
    },
    [],
  )
  /** The roots open on the first load. */
  const treeOpened = useRef(false)
  /**
   * The folder whose path the tree last opened. The path opens once when a folder is chosen,
   * not on every refresh: a collapsed ancestor stays collapsed.
   */
  const revealed = useRef<number | null>(null)
  const rows = useMemo(() => visibleRows(branches, expanded), [branches, expanded])

  // A drag that ends anywhere is over (after the row's own drop handler, which runs first).
  useEffect(() => {
    const end = () => {
      rowDrags.end()
    }
    window.addEventListener('dragend', end)
    window.addEventListener('drop', end)
    return () => {
      window.removeEventListener('dragend', end)
      window.removeEventListener('drop', end)
    }
  }, [])

  const barId = branches.get(ROOTS)?.folders.find((folder) => folder.root === 'bar')?.id ?? null
  const folderId = selected ?? barId

  const reload = useCallback(() => {
    if (bridge === undefined) return
    const run = ++generation.current
    const api = bridge.bookmarks
    const load = async () => {
      const roots = await api.listSubfolders()
      const bar = roots.folders.find((folder) => folder.root === 'bar')?.id
      if (bar === undefined) throw new Error('no bookmarks bar folder')
      const wanted = selected ?? bar
      // The chosen folder may have been deleted elsewhere: back to the bar.
      const listed = await api.listFolder(wanted).then(
        (listing) => ({ shown: wanted, listing }),
        async (error: unknown) => {
          if (wanted === bar) throw error
          report('list the chosen folder')(error)
          return { shown: bar, listing: await api.listFolder(bar) }
        },
      )
      const { shown } = listed
      {
        // Main returns a page at a time; a folder shows the pages "Show more" asked for.
        const first = listed.listing
        const limit = shown === selected ? shownCount : BOOKMARK_LIST_PAGE
        let children = first.children
        while (children.length < Math.min(first.total, limit)) {
          const next = await api.listFolder(shown, children.length)
          if (next.children.length === 0) break
          children = [...children, ...next.children]
        }
        const contents = { ...first, children }

        // The tree: the roots (first time), every open folder, and, when a folder was just
        // chosen, the folders on the way to it.
        const added = new Set<number>()
        if (!treeOpened.current) for (const root of roots.folders) added.add(root.id)
        const onPath = new Map<number, number>()
        if (revealed.current !== shown) {
          first.path.forEach((folder, index) => {
            const child = first.path[index + 1]
            if (child === undefined) return
            added.add(folder.id)
            onPath.set(folder.id, child.position)
          })
        }
        const open = new Set([...expandedRef.current, ...added])
        const loaded = new Map<number, Branch>([
          [ROOTS, { folders: roots.folders, total: roots.total, next: null }],
        ])
        const gone = new Set<number>()
        const previous = branchesRef.current
        await Promise.all(
          [...open].map((id) =>
            loadBranch(api, id, previous.get(id)?.folders.length, onPath.get(id)).then(
              (branch) => {
                loaded.set(id, branch)
              },
              (error: unknown) => {
                // Deleted meanwhile (elsewhere): it is no longer open.
                report('load a folder of the tree')(error)
                gone.add(id)
              },
            ),
          ),
        )
        if (run !== generation.current) return
        treeOpened.current = true
        revealed.current = shown
        // Merged into the current state: a folder toggled while this ran keeps its toggle.
        updateExpanded((current) => {
          const next = new Set(current)
          for (const id of added) next.add(id)
          for (const id of gone) next.delete(id)
          return next
        })
        setBranches((current) => {
          const next = new Map(current)
          for (const [id, branch] of loaded) next.set(id, branch)
          for (const id of gone) next.delete(id)
          return next
        })
        if (shown !== selected) setSelected(shown)
        setListing({ status: 'ready', listing: contents })
      }
    }
    load().catch((error: unknown) => {
      report('list')(error)
      if (run === generation.current) setListing({ status: 'error' })
    })
  }, [selected, shownCount, updateExpanded])

  /** Opens or closes a branch of the tree; an opened branch loads its first page. */
  const toggleFolder = (id: number, expand: boolean) => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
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
        report('open a folder of the tree')(error)
        setNotice({ tone: 'error', text: 'That folder could not be opened.' })
      })
  }

  /**
   * "Show more folders": the page after the branch's last loaded folder (D-076). If the branch
   * changed since it was loaded (that folder went elsewhere, the count changed, or the page
   * repeats a folder), the branch loads again from its start, one page further than before.
   */
  const loadMoreFolders = (parentId: number) => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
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
          const branch = current.get(parentId)
          if (branch?.next !== after) return current
          return new Map(current).set(parentId, {
            folders: [...branch.folders, ...page.folders],
            total: page.total,
            next: page.next,
          })
        })
      })
      .catch(report('load more folders'))
  }

  useEffect(() => {
    reload()
  }, [reload])
  useVisibilityRefresh(() => {
    // Keep an edit in progress rather than replacing it under the user.
    if (editingId === null && dialog === null) reload()
  })

  const select = (id: number) => {
    setEditingId(null)
    setShownCount(BOOKMARK_LIST_PAGE)
    setSelected(id)
  }

  /** Runs a change, then reloads; failures are shown, not dropped. */
  const change = (action: () => Promise<unknown>, failure: string) => {
    action()
      .catch((error: unknown) => {
        report(failure)(error)
        setNotice({ tone: 'error', text: failure })
      })
      .finally(reload)
  }

  /** Alt+Up/Down: `index` is where the node ends up. */
  const move = (id: number, parentId: number, index: number) => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
    change(() => api.move(id, parentId, index), 'That could not be moved there.')
  }

  /** Drag and drop: into `slot` of `parentId`, counted before the move (D-075). */
  const dropInto = (id: number, parentId: number, slot: number) => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
    change(() => api.drop(id, parentId, slot), 'That could not be moved there.')
  }

  const removeNode = async (node: BookmarkNode) => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
    if (node.kind === 'url') {
      change(() => api.remove(node.id), 'The bookmark could not be deleted.')
      return
    }
    try {
      const contents = await api.getContents(node.id)
      if (contents.bookmarks + contents.folders === 0) {
        change(() => api.remove(node.id), 'The folder could not be deleted.')
      } else {
        setDialog({ kind: 'delete', folder: node, contents })
      }
    } catch (error) {
      report('count folder')(error)
      setNotice({ tone: 'error', text: 'The folder could not be deleted.' })
    }
  }

  /** "Move to…" lists every folder: they are loaded when it opens, not with the tree. */
  const openMoveDialog = (node: BookmarkNode) => {
    if (bridge === undefined) return
    bridge.bookmarks
      .getFolders()
      .then((folders) => {
        setDialog({ kind: 'move', node, outline: folderOutline(folders) })
      })
      .catch((error: unknown) => {
        report('list folders')(error)
        setNotice({ tone: 'error', text: 'The folders could not be listed.' })
      })
  }

  const runTransfer = (action: 'import' | 'export' | 'chrome') => {
    if (bridge === undefined) return
    const api = bridge.bookmarks
    setBusy(true)
    setNotice(null)
    const done = () => {
      setBusy(false)
    }
    if (action === 'export') {
      api
        .exportHtml()
        .then((outcome) => {
          if (outcome.outcome === 'exported') {
            setNotice({
              tone: 'success',
              text: `Exported ${outcome.bookmarks.toLocaleString('en-US')} bookmarks.`,
            })
          }
        })
        .catch((error: unknown) => {
          report('export')(error)
          setNotice({ tone: 'error', text: 'Bookmarks could not be exported.' })
        })
        .finally(done)
      return
    }
    if (action === 'chrome') {
      api
        .listChromeProfiles()
        .then((profiles) => {
          setDialog({ kind: 'chrome', profiles })
        })
        .catch((error: unknown) => {
          report('list Chrome profiles')(error)
          setNotice({ tone: 'error', text: 'Google Chrome’s profiles could not be read.' })
        })
        .finally(done)
      return
    }
    api
      .importHtml()
      .then((outcome) => {
        const message = importMessage(outcome)
        if (message.text !== '') setNotice(message)
        if (outcome.outcome === 'imported') select(outcome.folderId)
        else reload()
      })
      .catch((error: unknown) => {
        report('import')(error)
        setNotice({ tone: 'error', text: 'Bookmarks could not be imported.' })
      })
      .finally(done)
  }

  const current = listing.status === 'ready' ? listing.listing : null

  return (
    <PageLayout
      title="Bookmarks"
      wide
      actions={
        <>
          <Button
            data-testid="bookmarks-import"
            disabled={busy}
            onClick={() => {
              runTransfer('import')
            }}
          >
            <Upload size={14} strokeWidth={1.75} aria-hidden="true" />
            Import…
          </Button>
          <Button
            data-testid="bookmarks-import-chrome"
            disabled={busy}
            onClick={() => {
              runTransfer('chrome')
            }}
          >
            Import from Chrome…
          </Button>
          <Button
            data-testid="bookmarks-export"
            disabled={busy}
            onClick={() => {
              runTransfer('export')
            }}
          >
            <Download size={14} strokeWidth={1.75} aria-hidden="true" />
            Export…
          </Button>
        </>
      }
    >
      {notice !== null && notice.text !== '' && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          data-testid="bookmarks-notice"
          data-tone={notice.tone}
          className={cx(
            'mb-3 rounded-md border px-3 py-2 text-[13px]',
            notice.tone === 'error'
              ? 'border-danger/40 text-danger'
              : 'border-border bg-surface-2 text-text-muted',
          )}
        >
          {notice.text}
        </p>
      )}
      {listing.status === 'error' && (
        <p role="alert" className="py-16 text-center text-[13px] text-danger">
          Bookmarks could not be loaded.
        </p>
      )}
      {current !== null && (
        <div className="flex gap-6">
          <FolderTree
            rows={rows}
            selected={current.folder.id}
            onSelect={select}
            onToggle={toggleFolder}
            onLoadMore={loadMoreFolders}
            isOurDrag={isOurDrag}
            onDropInto={(event, parentId) => {
              const id = draggedRow(event)
              if (id !== null && id !== parentId) dropInto(id, parentId, MAX_BOOKMARK_NODES)
            }}
          />
          <section aria-label="Folder contents" className="min-w-0 flex-1">
            <FolderHeader
              listing={current}
              onSelect={select}
              onNewFolder={() => {
                setDialog({ kind: 'new-folder' })
              }}
              onRename={() => {
                setDialog({ kind: 'rename', folder: current.folder })
              }}
              onDelete={() => {
                void removeNode(current.folder)
              }}
            />
            <FolderContents
              listing={current}
              editingId={editingId}
              onOpenFolder={select}
              onEdit={(node) => {
                if (node.kind === 'folder') setDialog({ kind: 'rename', folder: node })
                else setEditingId(node.id)
              }}
              onEditDone={() => {
                setEditingId(null)
                reload()
              }}
              onMove={(node) => {
                openMoveDialog(node)
              }}
              onRemove={(node) => {
                void removeNode(node)
              }}
              onReorder={(id, index) => {
                move(id, current.folder.id, index)
              }}
              onDropAt={(id, slot) => {
                dropInto(id, current.folder.id, slot)
              }}
              onDropInto={(id, parentId) => {
                dropInto(id, parentId, MAX_BOOKMARK_NODES)
              }}
            />
            {current.children.length < current.total && (
              <div className="flex items-center justify-between gap-3 py-3 text-[12px] text-text-muted">
                <span data-testid="bookmarks-shown">
                  Showing {current.children.length.toLocaleString()} of{' '}
                  {current.total.toLocaleString()}
                </span>
                <Button
                  data-testid="bookmarks-show-more"
                  onClick={() => {
                    setShownCount(current.children.length + BOOKMARK_LIST_PAGE)
                  }}
                >
                  Show more
                </Button>
              </div>
            )}
          </section>
        </div>
      )}
      {dialog !== null && bridge !== undefined && (
        <PageDialog
          dialog={dialog}
          folderId={folderId}
          api={bridge.bookmarks}
          onClose={() => {
            setDialog(null)
          }}
          onDone={(next) => {
            setDialog(null)
            if (next?.notice !== undefined) setNotice(next.notice)
            if (next?.select !== undefined) select(next.select)
            else reload()
          }}
        />
      )}
    </PageLayout>
  )
}

function PageDialog({
  dialog,
  folderId,
  api,
  onClose,
  onDone,
}: {
  readonly dialog: Dialog
  readonly folderId: number | null
  readonly api: BookmarksApi
  readonly onClose: () => void
  readonly onDone: (next?: { readonly notice?: Notice; readonly select?: number }) => void
}) {
  switch (dialog.kind) {
    case 'new-folder':
      return (
        <FolderNameDialog
          title="New folder"
          initial=""
          confirmLabel="Create"
          onCancel={onClose}
          onSubmit={async (name) => {
            if (folderId === null) return
            await api.createFolder(folderId, name)
            onDone()
          }}
        />
      )
    case 'rename':
      return (
        <FolderNameDialog
          title="Rename folder"
          initial={dialog.folder.title}
          confirmLabel="Save"
          onCancel={onClose}
          onSubmit={async (name) => {
            await api.update(dialog.folder.id, { title: name })
            onDone()
          }}
        />
      )
    case 'delete':
      return (
        <DeleteFolderDialog
          folder={dialog.folder}
          contents={dialog.contents}
          onCancel={onClose}
          onConfirm={async () => {
            await api.remove(dialog.folder.id)
            onDone()
          }}
        />
      )
    case 'move':
      return (
        <MoveDialog
          node={dialog.node}
          folders={dialog.outline}
          onCancel={onClose}
          onMove={async (target) => {
            await api.move(dialog.node.id, target, MAX_BOOKMARK_NODES)
            onDone()
          }}
        />
      )
    case 'chrome':
      return (
        <ChromeImportDialog
          profiles={dialog.profiles}
          onCancel={onClose}
          onImport={async (profile) => {
            const outcome = await api.importChrome(profile)
            const message = importMessage(outcome)
            onDone({
              ...(message.text !== '' && { notice: message }),
              ...(outcome.outcome === 'imported' && { select: outcome.folderId }),
            })
          }}
        />
      )
  }
}

/** The bookmark or folder this page is dragging, if the event is that drag. */
function draggedRow(event: DragEvent): number | null {
  return rowDrags.current(event.dataTransfer.types)
}

function isOurDrag(event: DragEvent): boolean {
  return draggedRow(event) !== null
}

function FolderHeader({
  listing,
  onSelect,
  onNewFolder,
  onRename,
  onDelete,
}: {
  readonly listing: BookmarkFolderListing
  readonly onSelect: (id: number) => void
  readonly onNewFolder: () => void
  readonly onRename: () => void
  readonly onDelete: () => void
}) {
  const isRoot = listing.folder.root !== null
  return (
    <div className="mb-2 flex min-h-9 items-center gap-2">
      <ol
        aria-label="Folder path"
        data-testid="bookmark-folder-path"
        className="flex min-w-0 flex-1 items-center gap-1 text-[13px]"
      >
        {listing.path.map((folder, index) => {
          const last = index === listing.path.length - 1
          return (
            <li key={folder.id} className="flex min-w-0 items-center gap-1">
              {index > 0 && (
                <ChevronRight
                  size={12}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="shrink-0 text-text-subtle"
                />
              )}
              {last ? (
                <span
                  data-testid="bookmark-folder-title"
                  aria-current="page"
                  className="truncate font-medium text-text"
                >
                  {folder.title}
                </span>
              ) : (
                <button
                  type="button"
                  className="truncate text-text-muted hover:text-text"
                  onClick={() => {
                    onSelect(folder.id)
                  }}
                >
                  {folder.title}
                </button>
              )}
            </li>
          )
        })}
      </ol>
      <Button data-testid="bookmark-new-folder" onClick={onNewFolder}>
        <FolderPlus size={14} strokeWidth={1.75} aria-hidden="true" />
        New folder
      </Button>
      {!isRoot && (
        <>
          <IconButton data-testid="bookmark-folder-rename" label="Rename folder" onClick={onRename}>
            <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
          <IconButton data-testid="bookmark-folder-delete" label="Delete folder" onClick={onDelete}>
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </>
      )}
    </div>
  )
}

interface DropIndicator {
  readonly id: number
  readonly place: DropPlace
}

function FolderContents({
  listing,
  editingId,
  onOpenFolder,
  onEdit,
  onEditDone,
  onMove,
  onRemove,
  onReorder,
  onDropAt,
  onDropInto,
}: {
  readonly listing: BookmarkFolderListing
  readonly editingId: number | null
  readonly onOpenFolder: (id: number) => void
  readonly onEdit: (node: BookmarkNode) => void
  readonly onEditDone: () => void
  readonly onMove: (node: BookmarkNode) => void
  readonly onRemove: (node: BookmarkNode) => void
  readonly onReorder: (id: number, index: number) => void
  /** A row dropped into the gap `slot` of this folder (counted before the move). */
  readonly onDropAt: (id: number, slot: number) => void
  readonly onDropInto: (id: number, parentId: number) => void
}) {
  const [drop, setDrop] = useState<DropIndicator | null>(null)
  const { children } = listing
  const listRef = useRef<HTMLUListElement>(null)
  /** A row moved with Alt+Up/Down keeps the focus once the new order arrives. */
  const pendingFocus = useRef<number | null>(null)

  useEffect(() => {
    const id = pendingFocus.current
    if (id === null) return
    const link = listRef.current?.querySelector<HTMLElement>(
      `[data-bookmark-id="${id}"] [data-testid="bookmark-entry-link"]`,
    )
    if (link === null || link === undefined) return
    pendingFocus.current = null
    link.focus()
  }, [children])

  if (children.length === 0) {
    return (
      <p data-testid="bookmarks-empty" className="py-16 text-center text-[13px] text-text-muted">
        {listing.folder.root === 'bar'
          ? 'No bookmarks yet. Click the star in the address bar to bookmark a page.'
          : 'This folder is empty.'}
      </p>
    )
  }

  const indexOf = (id: number) => children.findIndex((child) => child.id === id)

  return (
    <ul ref={listRef} className="flex flex-col" data-testid="bookmark-list">
      {children.map((node, index) =>
        editingId === node.id ? (
          <BookmarkEditForm key={node.id} bookmark={node} onDone={onEditDone} />
        ) : (
          <BookmarkRow
            key={node.id}
            node={node}
            drop={drop?.id === node.id ? drop.place : null}
            onOpenFolder={onOpenFolder}
            onEdit={() => {
              onEdit(node)
            }}
            onMove={() => {
              onMove(node)
            }}
            onRemove={() => {
              onRemove(node)
            }}
            onKeyMove={(step) => {
              const target = index + step
              if (target < 0 || target >= children.length) return
              pendingFocus.current = node.id
              onReorder(node.id, target)
            }}
            onDragOverRow={(place) => {
              setDrop({ id: node.id, place })
            }}
            onDragLeaveRow={() => {
              setDrop((current) => (current?.id === node.id ? null : current))
            }}
            onDropRow={(id, place) => {
              setDrop(null)
              if (id === node.id) return
              if (place === 'into') {
                onDropInto(id, node.id)
                return
              }
              const from = indexOf(id)
              const slot = dropSlotFor(from === -1 ? null : from, index, place)
              if (slot !== null) onDropAt(id, slot)
            }}
          />
        ),
      )}
    </ul>
  )
}

function BookmarkRow({
  node,
  drop,
  onOpenFolder,
  onEdit,
  onMove,
  onRemove,
  onKeyMove,
  onDragOverRow,
  onDragLeaveRow,
  onDropRow,
}: {
  readonly node: BookmarkNode
  readonly drop: DropPlace | null
  readonly onOpenFolder: (id: number) => void
  readonly onEdit: () => void
  readonly onMove: () => void
  readonly onRemove: () => void
  readonly onKeyMove: (step: -1 | 1) => void
  readonly onDragOverRow: (place: DropPlace) => void
  readonly onDragLeaveRow: () => void
  readonly onDropRow: (id: number, place: DropPlace) => void
}) {
  const isFolder = node.kind === 'folder'
  const placeOf = (event: DragEvent<HTMLLIElement>): DropPlace => {
    const rect = event.currentTarget.getBoundingClientRect()
    return dropPlaceOf(event.clientY - rect.top, rect.height, isFolder)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    event.preventDefault()
    onKeyMove(event.key === 'ArrowUp' ? -1 : 1)
  }
  const kindLabel = isFolder ? 'folder' : 'bookmark'

  return (
    <li
      data-testid="bookmark-entry"
      data-bookmark-id={node.id}
      data-kind={node.kind}
      draggable
      className={cx(
        // Folders have one line of text, bookmarks two (title and URL).
        'group relative flex items-center gap-1 rounded-md pr-1 hover:bg-surface-2',
        isFolder ? 'h-9' : 'h-12',
        drop === 'into' && 'bg-surface-2 ring-2 ring-accent/50',
        drop === 'before' && 'shadow-[inset_0_2px_0_var(--color-accent)]',
        drop === 'after' && 'shadow-[inset_0_-2px_0_var(--color-accent)]',
      )}
      onDragStart={(event) => {
        rowDrags.start(node.id, event.dataTransfer)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragEnd={() => {
        rowDrags.end()
      }}
      onDragOver={(event) => {
        if (!isOurDrag(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        onDragOverRow(placeOf(event))
      }}
      onDragLeave={onDragLeaveRow}
      onDrop={(event) => {
        const id = draggedRow(event)
        if (id === null) return
        event.preventDefault()
        onDropRow(id, placeOf(event))
      }}
    >
      <button
        type="button"
        data-testid="bookmark-entry-link"
        title={isFolder ? node.title : node.url}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        className="flex h-full min-w-0 flex-1 items-center gap-3 rounded-md px-2 text-left"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault()
        }}
        onClick={(event) => {
          if (isFolder) onOpenFolder(node.id)
          else openLink(node.url, dispositionOf(event))
        }}
        onAuxClick={(event) => {
          if (event.button === 1 && !isFolder) openLink(node.url, dispositionOf(event))
        }}
      >
        {isFolder ? (
          <span className="flex size-6 shrink-0 items-center justify-center text-text-muted">
            <Folder size={16} strokeWidth={1.75} aria-hidden="true" />
          </span>
        ) : (
          <PageIcon url={node.url} />
        )}
        <span className="flex min-w-0 flex-col">
          <span data-testid="bookmark-entry-title" className="truncate text-[13px] text-text">
            {node.title === '' ? node.url : node.title}
          </span>
          {!isFolder && (
            <span
              data-testid="bookmark-entry-url"
              className="truncate text-[12px] text-text-subtle"
            >
              {node.url}
            </span>
          )}
        </span>
      </button>
      <div className="flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        <IconButton
          data-testid="bookmark-entry-edit"
          label={isFolder ? 'Rename folder' : 'Edit bookmark'}
          onClick={onEdit}
        >
          <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton
          data-testid="bookmark-entry-move"
          label={`Move ${kindLabel} to…`}
          onClick={onMove}
        >
          <FolderInput size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
        <IconButton
          data-testid="bookmark-entry-delete"
          label={`Delete ${kindLabel}`}
          onClick={onRemove}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
        </IconButton>
      </div>
    </li>
  )
}

function BookmarkEditForm({
  bookmark,
  onDone,
}: {
  readonly bookmark: BookmarkNode
  readonly onDone: () => void
}) {
  const [title, setTitle] = useState(bookmark.title)
  const [url, setUrl] = useState(bookmark.url)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nameId = useId()
  const urlId = useId()
  const errorId = useId()

  const save = () => {
    if (bridge === undefined) return
    const trimmedUrl = url.trim()
    if (!isBookmarkableInput(trimmedUrl)) {
      setError('Enter a web address starting with https:// or http://')
      return
    }
    setBusy(true)
    bridge.bookmarks
      .update(bookmark.id, { title: title.trim(), url: trimmedUrl })
      .then(onDone)
      .catch((reason: unknown) => {
        console.error('[bookmarks] update failed', reason)
        setError('The bookmark could not be saved.')
      })
      .finally(() => {
        setBusy(false)
      })
  }

  return (
    <li
      data-testid="bookmark-edit-form"
      className="my-1 rounded-lg border border-border bg-surface-2 p-3"
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onDone()
          }
        }}
      >
        <label htmlFor={nameId} className="text-[12px] text-text-muted">
          Name
        </label>
        <input
          id={nameId}
          data-testid="bookmark-edit-title"
          className={fieldClass}
          value={title}
          maxLength={1024}
          autoFocus
          onChange={(event) => {
            setTitle(event.target.value)
          }}
        />
        <label htmlFor={urlId} className="mt-1 text-[12px] text-text-muted">
          URL
        </label>
        <input
          id={urlId}
          data-testid="bookmark-edit-url"
          className={fieldClass}
          value={url}
          maxLength={8192}
          spellCheck={false}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : errorId}
          onChange={(event) => {
            setUrl(event.target.value)
            setError(null)
          }}
        />
        {error !== null && (
          <p
            id={errorId}
            role="alert"
            data-testid="bookmark-edit-error"
            className="text-[12px] text-danger"
          >
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button disabled={busy} onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" data-testid="bookmark-edit-save" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </li>
  )
}
