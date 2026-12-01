import { WebContentsView, type BrowserWindow } from 'electron'
import type { SuggestionAnchor, SuggestionOverlayState } from '@shared/ipc/contract'
import { overlayBounds, SUGGESTION_RADIUS } from '@shared/suggestions/layout'
import type { ContentsRegistry } from '../app/contents-registry'
import { buildPaths } from '../app/paths'
import type { IpcRouter } from '../ipc/router'
import type { Logger } from '../logging'
import { secureWebPreferences } from '../security/web-preferences'
import type { SuggestionOverlay } from './suggestion-session'

export interface SuggestionOverlayOptions {
  readonly window: BrowserWindow
  readonly registry: ContentsRegistry
  readonly router: IpcRouter
  /** The overlay page: dainamo://ui/suggestions, or the dev server's entry in development. */
  readonly url: string
  readonly log: Logger
}

export interface SuggestionOverlayView extends SuggestionOverlay {
  /** Puts the open overlay back on top (a tab view was attached above it). */
  raise(): void
  dispose(): void
}

/**
 * The address-bar dropdown (D-040): a transparent WebContentsView added on top of the tab's
 * view only while the dropdown is open, because a tab's native view paints over the browser
 * UI's DOM. It shows rows main sends and reports clicks; it never keeps the focus (the
 * address bar does), so a focus it gets is handed straight back to the browser UI.
 *
 * The view is created on first use and kept (detached) while hidden, so reopening is quick.
 */
export function createSuggestionOverlay(options: SuggestionOverlayOptions): SuggestionOverlayView {
  const { window: win, log } = options
  let view: WebContentsView | null = null
  let attached = false

  const create = (): WebContentsView => {
    const created = new WebContentsView({
      // Default session (the browser UI's): it serves only dainamo://ui and holds no site data.
      webPreferences: secureWebPreferences({ preload: buildPaths.preload.suggestions }),
    })
    options.registry.register(created.webContents, 'suggestions')
    // AARRGGBB: fully transparent, so the rounded corners show what is under them.
    created.setBackgroundColor('#00000000')
    created.setBorderRadius(SUGGESTION_RADIUS)
    created.webContents.on('focus', () => {
      // A click focuses the view; the address bar keeps the focus (and the caret).
      if (!win.isDestroyed()) win.webContents.focus()
    })
    created.webContents.on('render-process-gone', (_event, details) => {
      log.warn('suggestion overlay renderer gone', { reason: details.reason })
      if (view !== created) return
      // Closed (which also unregisters it) and created again on the next show.
      detach()
      view = null
      if (!created.webContents.isDestroyed()) created.webContents.close()
    })
    created.webContents.loadURL(options.url).catch((error: unknown) => {
      log.error('failed to load the suggestion overlay', { error })
    })
    return created
  }

  const detach = () => {
    if (!attached || view === null || win.isDestroyed()) {
      attached = false
      return
    }
    win.contentView.removeChildView(view)
    attached = false
  }

  return {
    get contentsId() {
      return view === null || view.webContents.isDestroyed() ? null : view.webContents.id
    },

    show(state: SuggestionOverlayState, anchor: SuggestionAnchor) {
      if (win.isDestroyed()) return
      view ??= create()
      const [width = 0, height = 0] = win.getContentSize()
      view.setBounds(overlayBounds(anchor, state.rows.length, { width, height }))
      // Above everything, including a tab view attached since (adding again reorders).
      const children = win.contentView.children
      if (!attached || children[children.length - 1] !== view) {
        win.contentView.addChildView(view)
        attached = true
      }
      options.router.emit(
        view.webContents,
        { kind: 'suggestions' },
        'suggestions:overlay-state',
        state,
      )
    },

    hide() {
      detach()
    },

    raise() {
      if (!attached || view === null || win.isDestroyed()) return
      const children = win.contentView.children
      if (children[children.length - 1] !== view) win.contentView.addChildView(view)
    },

    dispose() {
      detach()
      if (view !== null && !view.webContents.isDestroyed()) view.webContents.close()
      view = null
    },
  }
}
