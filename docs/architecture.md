# Architecture

Status: **Phase 1 — planned, not yet implemented.** This document describes the target
architecture for the Phase 1 foundation and the seams left for later phases. Update it when
the implementation diverges. Individual decisions and their rationale live in
[decisions.md](decisions.md).

## Goals that shape the design

1. **Trusted UI and untrusted web content are separate.** Websites never reach Node.js,
   Electron APIs or unrestricted IPC.
2. **Main process is the source of truth** for browser state (tabs, navigation, downloads,
   settings). Renderers send _intents_ and render _state_.
3. **Domain logic is Electron-free where practical**, so the AI and agent layers can be
   tested and evolved without a running browser.
4. **Local-first.** All state lives in the user's profile directory. No backend, no accounts.

## Process model

```
┌──────────────────────────── BrowserWindow (one per window) ────────────────────────────┐
│  Browser UI webContents  (React "chrome" app, trusted, preload: chrome.ts)              │
│  ┌──────────────────────────────────────────────────────────────────────────────────┐   │
│  │ tab strip · toolbar · address bar                                                │   │
│  ├──────────────────────────────────────────────────────────────┬───────────────────┤   │
│  │                                                              │                   │   │
│  │   WebContentsView — active tab  (sandboxed, untrusted)       │   AI sidebar      │   │
│  │   inactive tab views are detached, not destroyed             │   (React, in the  │   │
│  │                                                              │   browser UI)     │   │
│  └──────────────────────────────────────────────────────────────┴───────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────────────────┘
          ▲ intents (invoke)            │ state events
          │                             ▼
┌──────────────────────────────── Main process ───────────────────────────────────────────┐
│ app lifecycle · window manager · TabManager · navigation guards · dainamo:// protocol   │
│ IPC router (schema validation + sender policy) · shortcuts · downloads · permissions    │
│ services (history, bookmarks, settings, session, shortcuts, favicons) → storage (SQLite)│
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Browser UI** (`src/renderer/chrome`): one React app per window, rendered in the
  `BrowserWindow`'s own webContents and served from `dainamo://ui/` in the default session.
  Includes the tab strip, the toolbar, the AI sidebar, and the error and permission panels
  that cover the content area.
- **Tabs**: each tab owns exactly one `WebContentsView`. Only the active tab's view is
  attached to the window. Inactive views are detached (Chromium throttles them) and stay alive.
  Tabs restored from a saved session are created **lazily**, so no webContents exists until
  the tab is activated.
- **Internal pages** (`src/renderer/internal`): new tab, settings, history, bookmarks,
  downloads. They are served from the privileged `dainamo://` scheme and load **inside tab
  views** like any other page. Back/forward therefore works across internal and external
  pages (see [decisions.md](decisions.md#d-002)).
- **Import sandbox** (D8, D-071, D-087 to D-089): a hidden, OS-sandboxed renderer (a
  `WebContentsView` in no window, on its own in-memory partition with every request but
  its page cancelled) that main opens for one import of bookmarks or history from another
  browser or a file, and closes when the import ends, is cancelled or the app quits. Main
  reads the files and streams their bytes over a `MessagePort`; the sandbox parses them
  (SQLite as WebAssembly) and sends results back, which main validates and saves. It has
  no Node, no IPC surface and no network (see [security.md](security.md)).

### Why internal pages run in tab views and not in the browser UI

If the browser UI rendered internal pages itself, they would sit outside the tab's
navigation history. Back/forward between the new-tab page and a website would break.
Loading them in the tab's webContents keeps one history per tab. The cost is that a tab
webContents can host both trusted and untrusted documents over time. We handle that with:

1. A dedicated preload (`src/preload/internal.ts`) that exposes its API **only** when
   `location.protocol === "dainamo:"`. Without that check the API never reaches the page.
2. **Main-side enforcement**: every IPC handler checks `event.senderFrame` and requires a
   top-level frame whose committed URL is on the `dainamo:` origin and whose host is allowed
   for that channel. Item 1 only narrows what pages can see. This check is the actual
   security boundary.
3. Navigation guards stop web content from navigating, redirecting, opening popups or
   framing into `dainamo://`. Only browser-initiated navigations (address bar, UI commands,
   session restore) can reach internal pages.

## Directory structure

```
dainamo-browser/
├── AGENTS.md · CLAUDE.md · README.md · LICENSE
├── docs/                       architecture, security, roadmap, plans, decisions
├── resources/
│   ├── brand/                  logo source PNG + parametric SVGs (mark, mono, app icon)
│   ├── icons/                  generated app icons (PNG; electron-builder converts them)
│   └── filter-lists/           bundled EasyList and EasyPrivacy + lists.json (D-096)
├── src/
│   ├── main/                   Electron main process
│   │   ├── index.ts            bootstrap only — wires modules together
│   │   ├── app/                lifecycle, single-instance lock, orderly shutdown
│   │   ├── windows/            BrowserWindow creation, platform title-bar handling
│   │   ├── tabs/               TabManager, Tab (WebContentsView wrapper), layout, find
│   │   ├── navigation/         navigation guards, popups, external protocols, UA
│   │   ├── protocols/          dainamo:// handler (pages, favicons, wallpaper)
│   │   ├── ipc/                router, sender policy, per-domain handlers
│   │   ├── commands/           command registry, key bindings, menu, before-input-event
│   │   ├── context-menu/       native context menus (pure item builder + popup)
│   │   ├── suggestions/        address-bar suggestions: provider, session, overlay view
│   │   ├── downloads/          download tracking
│   │   ├── permissions/        permission request/check handlers, prompts
│   │   ├── adblock/            ad and tracker blocking: engine, blocker, lists, updates
│   │   ├── services/           history, bookmarks, settings, session, shortcuts, favicons
│   │   ├── storage/            SQLite connection, migrations/, repositories
│   │   └── logging/            structured logger with secret redaction
│   ├── preload/
│   │   ├── chrome.ts           API for the browser UI
│   │   ├── internal.ts         API for dainamo:// pages (conditionally exposed)
│   │   └── suggestions.ts      API for the address-bar dropdown overlay
│   ├── renderer/
│   │   ├── chrome/             browser UI app (tab strip, toolbar, sidebar)
│   │   ├── internal/           internal pages app (newtab, settings, history, …)
│   │   ├── suggestions/        address-bar dropdown overlay app
│   │   └── ui/                 shared design system: tokens, components, icons
│   ├── shared/                 cross-process contracts & pure logic
│   │   ├── ipc/                channel contract + zod schemas
│   │   ├── url/                input classification, search templates
│   │   ├── suggestions/        suggestion matching, ranking, inline rules
│   │   └── settings/           settings schema + defaults
│   └── core/                   Electron-free domain logic for later phases
│       └── ai/                 provider-agnostic AI types (Phase 1: interfaces only)
├── electron-builder.config.ts  packaging (targets, fuses in afterPack, signing opt-in)
├── build/                      packaging resources (macOS entitlements)
├── docker/                     Linux e2e image (unverified)
├── scripts/                    build and package checks (verify-build.ts, verify-package.ts,
│                               smoke-packaged.ts, packaging/), brand asset generators
└── tests/
    ├── e2e/                    Playwright `_electron` tests
    └── fixtures/               local HTTP fixture server and pages
```

Unit tests sit next to the code they cover (`*.test.ts`).

**Dependency direction:** `renderer → shared`, `preload → shared`, `main → shared, core`,
`core → shared`. `core` and `shared` never import `electron`, and ESLint enforces this.

## Browser core

### TabManager (`src/main/tabs`)

- **One manager per window.** It owns the window's ordered tab list and its active tab.
  - The browser UI's tab IPC calls find their manager by the sender's webContents id.
  - Tab ids are process-wide, so a tab can later move between windows.
- **Snapshots:** it publishes immutable `TabState` snapshots (`id, url, title, favicon,
isLoading, canGoBack, canGoForward, isCrashed, isAudible`), coalesced to at most one
  batch every 16 ms per window.
  - M3 adds `displayUrl` and an error state; M5 adds `isBookmarked`; M9 adds `zoomPercent`
    and `permissionRequest` (the pending prompt: id, origin, permissions); D1 adds `find`;
    D3 adds `authRequest` (the pending sign-in prompt: id, kind, origin, realm, retry,
    insecure, takeFocus); D5 adds `isMuted` (read back from `webContents.isAudioMuted()`)
    and `isPinned`.
  - Electron exposes no load-progress event, so the UI shows a spinner, not a progress bar.
- **Creating tabs:** each `WebContentsView` gets `secureWebPreferences()` with the internal
  preload, in the `persist:browsing` session.
  - Only `isOpenableUrl()` targets can be opened: http(s), `about:blank` and known internal
    pages.
- **State updates:** each `Tab` (`tab.ts`) subscribes to `did-start-loading`,
  `did-stop-loading`, `did-start-navigation`, `did-navigate`, `did-navigate-in-page`,
  `page-title-updated`, `page-favicon-updated`, `audio-state-changed`, `did-fail-load` and
  `render-process-gone`, and updates its state from them.
- **Attaching views:** only the active tab's view is attached to the window. A crashed tab's
  view is detached, and the browser UI shows the crash panel in its place.
  - Reload re-attaches it.
- **Closing:**
  - Closing a tab detaches its view and calls `webContents.close()`; its listeners go away
    with the webContents.
  - If the closed tab was active, the next tab is:
    - the tab that opened it, if nothing else was activated since;
    - otherwise the tab to the right, else the tab to the left.
  - **Closing the last tab closes the window** (D-015).
  - When a window closes, its manager closes every remaining tab.
  - A closed tab (not one closed with its window) is pushed onto the app-wide closed-tab
    stack (see "Session restore").
- **Unloaded tabs (M8):** a restored tab other than the active one is an `UnloadedTab`
  (`unloaded-tab.ts`): its id, saved entries, title and stored favicon, but no
  webContents. Snapshots, ordering, moving and closing treat it like any tab; activating it
  creates the view and calls `navigationHistory.restore()` (only the current entry loads).
- **Favicons:** fetched by the main process (`favicon-loader.ts`) and delivered to the UI as
  `data:` URLs, which its CSP allows. The security constraints are in
  [security.md](security.md#favicons). Icons are persisted in the favicon store (see
  "Storage"), refetched after 7 days, and a stale copy is used if a refetch fails.
- **Pinned tabs (D5, D-055):** the manager keeps a set of pinned ids, and every order
  change goes through `pinnedFirst` (`tab-order.ts`), so pinned tabs are always the
  leftmost run whatever index a move asks for. "Close other tabs" and "Close tabs to the
  right" skip them (`othersOf`, `rightOf`). The flag is saved with the session and on the
  closed-tab stack. **Muting** (`setMuted`) calls `setAudioMuted` and is not persisted.
- **Titles:** truncated to 1024 characters.
- **Window title:** follows the active tab's title. The UI document's title is ignored.

#### Popups

`window.open` and `target=_blank` open tabs, never native windows (D-014):

- **Allowed targets:** http(s) and `about:blank`.
- **Rate limits:** Electron has no popup blocker and does not report user gestures, so popups
  from web pages are rate-limited (`popup-limiter.ts`):
  - **Per popup chain:** at most 2 per second and 6 per 30 seconds. A popup spends its root
    opener's budget, so popups that open popups cannot multiply it.
  - **Per window:** at most 4 per second and 20 per minute across all its tabs.
  - **Internal pages** are exempt.
- **Placement:** the new tab goes after the opener and after the opener's earlier children.
  `background-tab` dispositions open inactive.
- **Popups from web pages** keep their `window.opener`, which OAuth and payment flows need.
  - The Chromium-created guest webContents is adopted into a new tab view through
    `createWindow`, in the opener's session.
  - `secureWebPreferences()` (with the internal preload) is passed both as the override and
    to the adopting `WebContentsView`. Electron applies Blink-level preferences from the
    override, but Electron-level ones such as `preload` and `safeDialogs` only from the
    view. The page's `window.open` features string is never used.
  - If adoption fails, the guest is closed rather than left running without a tab.
- **Links on internal pages** open as plain new tabs without an opener, so no website ever
  holds a reference to a privileged page.

### Layout

The main process owns the content bounds. The browser UI reports **insets** (top chrome
height, AI sidebar width) only when they change. Main computes view bounds from the window's
content size on every `resize`. The view then follows window resizes in the same frame,
without waiting for a round trip from the renderer.

### Overlays above web content

A native `WebContentsView` always paints above the browser UI's DOM. So:

- App and context menus use **native `Menu`**, which also feels native to the desktop.
- Error pages, crash pages and permission prompts are drawn by the browser UI **in place of
  the content area**: the tab view is hidden while one is shown. Showing errors this way
  keeps error pages out of navigation history.
- Dialogs that belong to an internal page (such as "Add shortcut") are rendered by that
  page.
- The address-bar dropdown (D2) floats over the page in a transparent overlay
  `WebContentsView`, attached above the tab view only while it is open (D-040, see
  "Address-bar suggestions").
- The bookmark editor (M5) is a bar between the toolbar and the content area, like the
  external-app prompt, so the view shrinks rather than covering it (D-020). The bookmarks
  bar (D5) is a row under the toolbar, and its item editor is another bar like the
  bookmark editor. The bar's folder, "»" and item menus are native menus (D-054).
- The permission prompt (M9) is a bar in the same place (see "Permissions"); the AI
  sidebar (M9) sits to the right of the content area and is part of the right inset.
- The find bar (D1) is another such row (see "Find in page").
- The sign-in prompt for HTTP authentication (D3) is another such row (see "HTTP
  authentication").

### History and bookmarks (M5)

- **Recording** (`Tab` → `VisitTracker` in `src/main/tabs/visit-tracker.ts` →
  `VisitRecorder` in `src/main/services/history.ts`):
  - A visit is recorded for every main-frame commit of an http(s) page: cross-document
    `did-navigate` and main-frame `did-navigate-in-page` (pushState). Popup tabs record like
    any other tab.
  - Never recorded: `dainamo://`, `about:`, `data:`, `file:` and failed loads. Electron
    reports error-page commits through `did-fail-provisional-load`, not `did-navigate`; an
    e2e test checks a refused connection leaves no entry.
  - The URL is normalised with `historyUrlOf()` (`src/shared/url/web-page-url.ts`): no
    credentials and no fragment, query kept. It is the favicon store's page key too. A
    same-document navigation that only changes the fragment is not a new visit (D-021).
  - A new document's visit is recorded with the title it commits with: after back, forward
    or reload that is the page's title, and Chromium sends no title update if it does not
    change. For a fresh load `getTitle()` is the formatted URL, which `committedTitle()`
    turns into '' (a `page-title-updated` then sets the title). Titles are 1024 characters
    at most. An error page committing (`did-fail-provisional-load`) resets the tracker, so
    its title never lands on the previous page's row.
  - **Limits per tab (D-022):** URLs over 8192 characters (the IPC URL limit) are never
    recorded. `replaceState` (same session-history index and length) updates the visit of
    the entry it replaces. A pushState within 3 s of the previous same-document change
    replaces that change's visit, so a burst leaves the page's own visit plus one. Beyond 60
    new visits a minute or 600 an hour, each commit replaces the tab's last visit instead of
    adding one. Writes are chained per tab, fire-and-forget; failures are logged.
  - **Expiry:** visits older than 90 days are deleted at startup (inside
    `openProfileStorage`), with the favicon links of pages that leave history.
- **History page** (`dainamo://history`): newest-first visits from `history:query`, paged
  200 at a time with a `(visited_at, id)` cursor (500 at most per call), written as
  `visited_at <= ? AND (visited_at < ? OR id < ?)` so the visit-time index seeks to it.
  Rows are grouped by local day ("Today", "Yesterday", date). Back-to-back visits to the
  same page collapse into one row; removing a row sends `history:delete-entry` (newest
  visit id, day start, search text) and main deletes the whole run, including visits not
  loaded yet. Search is a substring match on URL and title (`LIKE` with wildcards escaped),
  debounced: it scans `history_urls` (far smaller than the visits), then reaches their
  visits through the `(url_id, visited_at)` index; no full-text index until Phase 5. Unit
  tests assert both query plans seek. "Clear browsing history…" deletes visits since now − range (last hour, 24
  hours, 7 days, 4 weeks) or everything, measured by the main process's clock.
- **Deleting history** removes pages left without visits and their favicon links
  (`favicon_pages`), then icons nothing uses. Bookmarked pages keep their icon link.
  Clearing all time removes every favicon link except bookmarked pages'. When a URL loses
  its last bookmark (removed or re-pointed), its favicon link goes too unless the page is
  in history.
- **Bookmarks** (`src/main/services/bookmarks.ts`): http(s) URLs only, credentials
  dropped, fragment kept. The service keeps the set of bookmarked URLs in memory, so
  `TabState.isBookmarked` is computed synchronously when snapshots are built; every change
  makes each window republish its tabs.
  - The address bar's star (filled when bookmarked) and Cmd/Ctrl+D call
    `bookmarks:bookmark-tab` with a tab id and the URL the UI shows for it: main refuses if
    the tab has committed another page since, otherwise bookmarks the page if it has no
    bookmark yet and returns it, and the UI opens the editor bar (name, Remove, Done). The
    name is saved on Done, Enter, or when the tab changes; Escape closes the bar without
    saving the name (the bookmark stays, as in Chrome).
  - Cmd/Ctrl+D is the `bookmark-tab` command (see "Commands and keyboard shortcuts"), so
    it works while the page has focus. It focuses the browser UI and sends
    `browser:edit-bookmark` with the window's active tab id.
  - The editor bar also has a folder picker (D5). Moving the bookmark from there makes that
    folder the default for the next new bookmark (`bookmarks.lastFolder`); otherwise new
    bookmarks go to the bookmarks bar.
- **Bookmark folders (D5, D-053):** bookmarks are a tree under two fixed roots, "Bookmarks
  bar" and "Other bookmarks" (migration 008, which moved Phase 1's flat bookmarks into
  "Other bookmarks").
  - `BookmarkRepository` (`storage/bookmark-repository.ts`) makes every tree change in a
    transaction: add at an index, move (no cycles, depth ≤ 20), remove a subtree, insert
    an imported tree (≤ 100,000 nodes in all). Positions are dense per folder.
  - `BookmarkService` validates URLs (http(s) only, imported trees included), cleans
    titles (D-058), refuses empty folder names, keeps the in-memory URL set and announces
    changes. URLs that lose their last bookmark are announced once per change as one
    list, and history forgets their icon links in one pass (`forgetIconsIfUnused`).
  - The page lists a folder 500 rows at a time (`bookmarks:list-folder` with an
    `offset`, plus the folder's total), with "Show more".
  - `dainamo://bookmarks` shows the folder tree on the left and a folder's contents on the
    right. Bookmarks open, are edited (name, URL) and deleted; folders are created,
    renamed and deleted (non-empty ones after a confirmation saying what they hold). Rows
    move by drag and drop (among rows, or onto a folder in the tree) or "Move to…", and
    reorder with Alt+Up/Down. `#folder=<id>` opens a folder.
  - The folder tree (D9, D-076, `internal/bookmarks/FolderTree.tsx`, pure logic in
    `folder-tree.ts`) is lazy: the roots, then a folder's subfolders when it is expanded
    (`bookmarks:list-subfolders`, 500 at a time, keyset-paged after the last loaded
    folder's id, each with `hasSubfolders`; a branch that changed meanwhile loads again),
    and virtualized (30 px rows, only those in view drawn). The path to a folder opens
    once, when it is chosen; refreshes merge into the current state. It is an ARIA tree
    with the WAI-ARIA keyboard pattern (D-077).
  - Every drag on the page goes through `bookmarks:drop` with a bookmark source, the same
    intent as the bar (D-075); what is dragged is the page's own record of the drag
    (`ui/internal-drag.ts`), or, for a drag from the bar or another bookmarks page, a
    registered token (D-084, below). "Move to…" uses `bookmarks:move` and shows the same
    lazy tree in a box (`FolderTree` variant `picker` over `use-folder-branches.ts`,
    shared with the page): the roots and the way down to the current folder load when it
    opens, other branches when expanded; the folder being moved cannot be chosen or
    opened (D-085). In the contents list, folder rows (one line) are shorter than bookmark
    rows (title and URL).
  - Bookmark drags across windows and surfaces (D12, D-084,
    `src/main/bookmarks/bookmark-drags.ts`): a bar item or a page row carries the type
    `application/x-dainamo-bookmark-drag` with a token as its data (a `crypto.randomUUID()`
    made in the renderer, since `dragstart` must set its data synchronously; never in a
    type name, which pages under the drag can read); the renderer registers it
    (`bookmarks:drag-start {id, token}`) and reports the end
    (`bookmarks:drag-end {token, settled}`). Another renderer accepts the type during
    `dragover` and, with no drag of its own, reads the token on `drop` and drops
    `{kind: 'registered', token}`; main takes the token (once) and moves the bookmark.
    One drag per sender; tokens expire 60 s after the start, at once when settled
    (dropped in the source itself, or cancelled), else 2 s after `dragend` (a drop in
    another window and the source's `dragend` come from two renderers and can reach main
    in either order), and go with their sender's webContents or its next document. A
    refused drop on the bar shows a short notice there.
- **Bookmarks bar (D5, D-054)** (`src/main/bookmarks/bookmark-bar.ts`):
  - Shown by the `bookmarksBar.visible` setting (default off; Cmd/Ctrl+Shift+B), in every
    window, private ones included: their bar opens items in the private session, and its
    bookmark manager items open in a regular window (D-054, D-050).
  - Main sends each browser UI the bar root's first 100 children with their stored
    favicons (`bookmarks:bar-changed`, coalesced after bookmark changes, and when the
    setting changes). The UI measures what fits.
  - Items open by id through main (`bookmarks:open`, http(s) only; Cmd/Ctrl or middle
    click opens a background tab).
  - Folders and "»" open bounded native menus (`bookmark-menu-items.ts`: 500 entries per
    menu, 8 levels, 3,000 in all, then "Show All in Bookmarks"). A right click opens the
    item menu (open, edit, delete, bookmark manager, hide the bar).
  - Drag and drop (D9, D-075): items reorder by drag and drop onto a folder's middle;
    the address bar's page icon, a tab dragged out of the strip, and links from pages or
    other apps bookmark where they are dropped (the tab stays). The UI computes only the
    target (`components/bar-drop.ts`: a gap counted before the move, or a folder) and sends
    `bookmarks:drop {source, parentId, slot}`; main converts the gap (`indexForSlot`),
    validates parent, cycles and bounds, and announces the change. What is being dragged
    is known from the renderer's own record (`state/bar-drop.ts` over
    `ui/internal-drag.ts`), never from `DataTransfer` data; a random per-drag type only
    tells that record's drag from any other, so a stale record is dropped. A tab drag (D7,
    pointer-driven) asks the bar for its target through a registered hit test, so one
    marker serves both kinds of drag. While the tab is detached, main's pointer poll tells
    the source window whether it is the topmost window under the pointer
    (`tabs:drag-over-own-window-changed`, on changes only); the bar shows the tab's marker
    only then (D-086). On release, main confirms it again (`tabs:drag-over-own-window`).
    Bar items dropped on another window's bar move there (D-084).
  - Keyboard (D-077): the bar is a toolbar with one tab stop (roving `tabindex`;
    Left/Right/Home/End, Down or Enter opens a folder's menu, Shift+F10 or the
    context-menu key the item menu). The tab stop is kept by item id. The
    `focus-bookmarks-bar` command (Cmd+Option+Shift+B / Alt+Shift+B) focuses the window's
    UI and sends it `browser:focus-bookmarks-bar` only if the bar is shown and has items.
- **Export (D5, D-056)** (`src/main/bookmarks/bookmark-transfer.ts`): Netscape HTML,
  written atomically (a temporary file, then a rename) where a native save dialog says.
  `bookmarks/setup.ts` wires the handlers and the bar's updates. Importing moved to
  Settings (D8, below); the page's "Import…" opens `dainamo://settings/import`.
- **Importing from other browsers and files (D8, D-069 to D-074)** (`src/main/import/`):
  - `browser-sources.ts` finds Chrome, Firefox (`profiles.ini`) and Safari data under the
    home folder (read on each use) and resolves a page's opaque profile id to files again.
  - `browser-import.ts` runs one import at a time: it starts the import sandbox with a job
    (`protocol.ts`), assembles the bookmarks it sends (`TreeAssembler`, every rule checked
    again), drops duplicates (`duplicates.ts`) and saves them with
    `BookmarkService.importTreeInBatches` (1,000 nodes per transaction through
    `BookmarkRepository.appendNodes`), saves visits with `HistoryService.importVisits`
    (500 per transaction, same URL and time skipped), yields between batches, reports
    progress (`import:progress`) and stops after the current batch on cancel or quit. It
    checks the order of the sandbox's messages per part (chunks, then one end, nothing
    after) and reports a bookmark save refused midway (folder deleted or moved, bookmarks
    full) as `stopped` with what was saved. `state()` answers a settings page reloaded or
    opened meanwhile (`import:state`); `handlers/import.ts` then sends that page the
    progress and `import:finished` too.
  - `import-process.ts` is main's side of the protocol (`protocol.ts`): it sends the job
    without paths, answers the sandbox's `read` requests by streaming the source
    (`source-files.ts`: regular files within the limit, read in 8 MB chunks paced by
    acknowledgements and checked for growth; databases copied with their `-wal`/`-journal`,
    side files first), validates every message, paces results and enforces an idle
    timeout. `sandbox-view.ts` opens the hidden `WebContentsView`, sets up its partition
    once (request blocking, `dainamo://import-sandbox/` page and script, dead proxy,
    permissions denied) and hands the page a `MessageChannelMain` port through the
    one-purpose preload `preload/import-sandbox.ts`. `setup.ts` wires these, makes the
    job's private folder under `<userData>/import`, and runs the self-check
    (`self-check.ts`) when asked.
  - The sandbox (`sandbox/`, one bundle: `out/main/chunks/import-sandbox-<hash>.js`, an
    ES module with no imports) runs `port-session.ts` (its side of the protocol: one job,
    reads, chunks into per-part sinks, pacing) and `run-job.ts`, which parses: Netscape
    HTML (`bookmarks/netscape-html.ts`), Chrome JSON (`bookmarks/chrome-bookmarks-json.ts`),
    Safari's binary plist (`sandbox/bplist.ts`, `safari-bookmarks.ts`), and SQLite
    databases through SQLite's WebAssembly build (`sqlite.ts`: in-memory files, WAL replay
    and journal rollback in memory, read-only; `browser-databases.ts`: Firefox bookmarks
    and history, Chrome and Safari history, times converted in `time.ts`; one more read
    for a torn copy). Trees go through `ImportTreeBuilder` (web URLs only, item and depth
    limits, every entry looked at counted; Safari folders walked once).
  - Settings → Import (`renderer/internal/settings/ImportSection.tsx`) only names a source,
    a profile id and what to import; the summary text is `import-text.ts`.
- **Opening links from internal pages:** history and bookmark rows are buttons, not
  `href`s. They call `pages:open-url` (http(s) only) for the current tab, a background tab
  (middle or Cmd/Ctrl+click) or a foreground tab (with Shift). New tabs open next to the
  page without an opener.
- **Internal pages app** (`src/renderer/internal/`): `App.tsx` routes by host;
  `layout/PageLayout.tsx` is the shared header and content column (a `wide` variant for
  settings). Pages refresh their lists when their tab becomes visible again.

### New-tab page (M6)

`dainamo://newtab` (`src/renderer/internal/newtab/`) has no `PageLayout` header: the mark and
wordmark, the input, shortcut tiles, four feature cards and a customize button (top right).
Every section renders main's data; the page sends intents.

- **Input:** an explicit _Web_ / _Ask AI_ mode (a radio group inside the field).
  - _Web_ sends the raw text to `newtab:navigate`, and main classifies it exactly like
    `tabs:navigate` for the page's own tab (`TabManager.navigateFromTab`): refused URLs come
    back as an error the page shows, typed external links open their app.
  - The Enter hint reuses `addressHint()` (moved to `src/shared/url/address-text.ts`) with
    the engine from `search:get-engine`, which this page may also call.
  - _Ask AI_ (P2-4, D-125, D-126, D-129): the hint names the model and where a question
    goes ("Local · Ollama", "Sent to OpenAI") from `newtab:get-ai-status`, or links to
    Settings → AI when no model is set up; it says "Checking model…" until then, or offers
    Try again if the read failed, and Enter sends nothing in either case. Enter sends the
    text and the shown model to `newtab:ask-ai`: main sends it to the window's chat and opens
    the sidebar, puts it in the sidebar's input when it cannot be sent, or refuses it when
    the model changed (see "Chat (P2-2)" below). Nothing is sent while typing.
  - New tabs still focus the address bar; the page input is reached by click or Tab.
- **Shortcuts** (`shortcuts` table, `ShortcutService`): at most 24, http(s) only. Input such
  as `github.com` is normalised by `shortcutUrlOf()` (shared with the page's own validation),
  credentials dropped, titles at most 64 characters. Migration 004 installs the defaults
  (YouTube, GitHub, Reddit, X) once per profile (D-023). Tiles show the stored favicon
  (`/_favicon?url=`) or a letter tile tinted by host (`--tint-*` tokens); nothing is fetched
  for the page. Click opens in the tab, middle or Cmd/Ctrl+click in a background tab
  (`pages:open-url`). Reordering: drag a tile onto another, or Move left / right in the edit
  dialog; `shortcuts:move` rewrites positions densely. Shortcuts the user chose (added, or a
  default whose URL they changed: `user_chosen`) keep their favicon links when history is
  cleared, like bookmarks; untouched defaults do not (D-023).
- **Feature cards** (D-127): Ask AI is a button that switches the input to Ask AI and
  focuses it. Research (P3-3) is a plain list item saying it works "In the AI sidebar";
  Automate and Memory (Phases 4 and 5) are plain list items marked "Coming later": no
  buttons, nothing focusable, no hover state.
- **Private windows** (D-050, D-128) show the private-browsing explanation and the input,
  with Ask AI (following `newTab.showAiElements`) going to the private window's own chat and
  opening the sidebar in that window only; no shortcuts, cards, wallpaper or customization.
- **Customization panel:** switches for `newTab.showShortcuts`, `newTab.showAiElements`
  (Ask AI mode and the cards) and `newTab.showWallpaper`, through `newtab:get-preferences` /
  `newtab:set-preference`, which accept only those three keys. They use the same
  `SettingsService` as the settings page, whose New tab section reuses these channels and
  the same hook (D-025). Other open new-tab pages pick changes up when they become visible
  again.
- **Wallpaper (D-024):** off by default, and none is bundled. "Choose image…" calls
  `newtab:choose-wallpaper`; main opens the native dialog on the tab's window (the page never
  supplies a path), accepts PNG, JPEG, WebP or AVIF by magic bytes up to 15 MB, and copies it
  to `<userData>/profile/wallpaper/image` (temporary file + rename). The file is the only
  state. Choosing turns the wallpaper on; the toggle hides it without deleting; Remove
  deletes the file. The page shows it as a fixed `<img>` from
  `dainamo://newtab/_wallpaper?v=<version>` (a hash of the bytes; that URL is served as
  immutable) under a dark gradient scrim.

### Settings page (M7)

`dainamo://settings` (`src/renderer/internal/settings/`) shows a section list on the left and
one section at a time: Search engine, On startup, New tab, Downloads, Privacy, Appearance, AI,
About. Each has a deep link (`dainamo://settings/privacy`); choosing a section pushes its
path, so back and forward move between sections. The app menu's **Settings…** item
(`CmdOrCtrl+,`, in the macOS app menu and the Windows/Linux File menu) keeps the active
tab if it shows settings, else activates the window's first settings tab
(`TabManager.activateInternalPage`), else opens one. With no window open (macOS), it and
Show History / Show All Bookmarks open a window whose first tab is that page.

- **Channels** (`dainamo://settings` only, D-025): `settings:get-all`; `settings:set {key,
value}`, whose key must be one of `PAGE_SETTABLE_SETTING_KEYS` and whose value main
  validates with that key's schema (`InvalidSettingError` → `invalid-request`, nothing
  stored); `settings:reset {key}`; `settings:choose-download-directory` (main opens the
  native folder dialog; `downloads.directory` is not page-settable); and
  `settings:clear-browsing-data`. `appearance.theme` accepts `dark`, `light` or `system`
  (D-059).
- **Keeping renderers in step** (`src/main/ipc/settings-events.ts`): on every settings
  change, main resolves the surface of every live webContents exactly as for incoming IPC
  (registered role + main frame URL). Settings pages get `settings:changed` with the full
  snapshot; browser UIs get `search:engine-changed`, so the address bar's hint and its
  navigation (main reads the engine per navigation) switch at once. New-tab pages refetch
  the engine when they become visible.
- **Writes** (`use-settings.ts`, `pending-writes.ts`) are shown at once and sent in order
  per key. Until the newest write of a key is answered, every snapshot (an older answer, an
  event, a reload) shows that write's value, so quick changes never flick back; a refused
  value is dropped and main's value reloaded.
- **Search engine:** the four presets or a custom name + template (`%s` once, http(s);
  `isValidSearchTemplate` in the page and again in main). While a custom engine is typed but
  not saved, the preset in use stays in use and is labelled so; a change made elsewhere (or
  a refused save) never closes the form or discards the draft.
- **On startup / Downloads:** read by session restore and the download manager (M8, see
  "Session restore" and "Downloads").
- **New tab:** the customize panel's three switches are ordinary settings here, so they
  follow `settings:changed` live (a new-tab page's own panel included). Whether an image
  exists, and choosing or removing it, go through the `newtab:*` wallpaper channels; the
  image's presence is re-read when `newTab.showWallpaper` changes (choosing an image anywhere
  turns it on) and when the page becomes visible. Removing it elsewhere sends no event.
- **Native file dialogs** (`src/main/windows/file-dialogs.ts`): one per window at a time
  (`dialog-guard.ts`), whichever page or channel asks (wallpaper, downloads folder); a
  second request gets `invalid-request`.
- **Privacy:** "Clear browsing data" (`src/main/services/browsing-data.ts`) clears history
  for a time range through the history service (favicon links included), and, for the
  `persist:browsing` session only, cookies and site data (`clearData` with the site data
  types, `clearStorageData()`, `clearAuthCache()`) and the cache (`clearData` 'cache',
  `clearCache()`, `clearCodeCaches()`). Electron cannot clear those by time, so the dialog
  says they are always cleared for all time (its time range applies to history and is
  disabled without it). The browser UI's default session, settings,
  bookmarks and shortcuts are never touched. **Site permissions** (M9) lists remembered
  decisions (origin, permission, Allowed/Blocked) with a remove button each
  (`permissions:list`, `permissions:revoke`).
- **Appearance:** Dark, Light or Match system (D-059, see "Theme"), and the bookmarks bar.
  **AI:** a placeholder card, no controls.
  **About:** versions from `app:get-info`, the `LICENSE` text bundled at build time
  (`?raw` import), and the project link (opened through `pages:open-url`).

### Navigation and input

- **`shared/url/classify-input.ts`** is a pure, tested function. It maps address-bar text to
  `{ kind: 'url' | 'search', url }`:
  - **URLs:** an explicit known scheme, `localhost[:port]`, IPv4/IPv6 addresses, a
    single-label host with a port, and `host.tld` without spaces.
    - Public hosts default to `https://`; local ones (localhost, IPs, `.local`, single
      labels) to `http://`. There is no automatic `http://` fallback (D-016).
  - **Searches:** everything else, and anything starting with `?`. They use the configured
    engine template (`https://…?q=%s`, `shared/search-engines.ts`). DuckDuckGo is the
    default; Google, Bing, Brave and a custom template are available. M6 adds the setting.
- **Navigating from the address bar:**
  - The browser UI sends the raw text (`tabs:navigate`), and the main process classifies it.
  - Only `isOpenableUrl()` targets load. Typed `file:`, `javascript:`, `data:` or
    `dainamo://ui` input is refused, and the UI says so.
  - A typed external link (`mailto:` etc.) opens directly, since the user asked for it.
- **Address-bar hint:** the address bar shows an inline hint of what Enter will do ("Go to
  example.com", "Search DuckDuckGo"), so the heuristic is never applied silently.
- **New-tab input (M6):** an explicit _Web_ / _Ask AI_ mode; _Web_ input is classified in main
  exactly like address-bar input (`newtab:navigate`). _Ask AI_ opens the AI sidebar. See
  "New-tab page".
- **Focus:** activating a new-tab page focuses the address bar (`browser:focus-address-bar`).
  Other tabs focus the page.
- **Load failures and TLS errors:**
  - A main-frame navigation that fails before committing (`did-fail-provisional-load`)
    sets `TabState.error`; aborted loads (`-3`) are ignored.
  - A page that committed and then failed, such as one with a truncated body, stays visible.
  - The error clears only when another document commits (`did-navigate`). A navigation away
    that never commits (stopped, 204, download) leaves the panel up, so the blank error
    document is never shown under the failed URL's indicator.
  - Error kinds include separate `certificate` and `tls` kinds (protocol, cipher and
    client-certificate failures).
  - The tab's view is detached, and the UI shows an error panel (`describeLoadError()`)
    with "Try again" and "Go back".
  - Chromium still commits an error entry, so back/forward revisit the failure.
  - Certificate errors are **never** bypassed, and the panel offers no way to proceed.
- **External apps:**
  - A tab's page navigating to an allowlisted external scheme (or opening one in a new
    window) sets `TabState.externalRequest`.
  - The browser UI shows a prompt bar above the content area (never over the page). Only
    the user's "Open" reaches `shell.openExternal`, which re-checks the allowlist.
  - Only one request is pending at a time, and after either answer new requests are ignored
    for 3 s. Navigating away drops the request (D-017).
  - "Open" ignores activation for 750 ms after a prompt appears and after the window's focus
    changes. A click only counts if the press started after that, because a page can raise
    the prompt right under a click it solicited.
  - `window.open` / `target=_blank` to an external scheme is denied outright. Electron does
    not say which frame asked, and subframes may not launch apps.
- **Address bar display:**
  - It shows the last committed URL (`getURL()`). Pending URLs are never shown, so slow or
    never-committing navigations cannot spoof it.
  - Popups show `about:blank` until their first commit, so a page-written popup never looks
    like a new tab.
  - Long hosts are cut from the left, keeping their registrable end visible.
- **User agent:** the user agent is Chrome's reduced UA string for the platform and Chromium
  major version, with no `Electron/` or app token. It is set on `app.userAgentFallback` and
  the browsing session. User-Agent Client Hints are Electron's and are not changed.

### Sessions and storage partitioning

| Session               | Used by      | `dainamo://` serves                    | Notes                                          |
| --------------------- | ------------ | -------------------------------------- | ---------------------------------------------- |
| default               | browser UI   | only `ui` (the browser UI document)    | holds no website data; denies permissions      |
| `persist:browsing`    | regular tabs | only internal page hosts (`newtab`, …) | cookies, cache, permission handlers            |
| `dainamo-private-<n>` | private tabs | only `newtab` and `downloads` (D-050)  | in memory; rotated per private session (D-049) |

Both browsing sessions are set up by one function, `setupBrowsingSession()`
(`src/main/app/browsing-session-setup.ts`): permission handlers, user agent, spell check,
the page protocol, the request gate (`security/request-gate.ts`: the internal request
gate and the local network gate behind Electron's one `onBeforeRequest` listener, D-060;
the local network gate's connected-address check on its one `onHeadersReceived` listener,
D-078) and `will-download`; on Windows, for the regular session, it also starts opening
the cookie database at once, since Chromium holds the first page load's request until it
is open (D-101; macOS and Linux open it on first use). A source-scanning test
(`src/main/app/browsing-session-guard.test.ts`) keeps every session handler there.

The scheme is registered separately on each session (`src/main/protocols`), so a tab cannot
even load the browser UI document, and the browser UI's session serves no internal pages.

### The `dainamo://` protocol

- **Privileges:** registered as `standard` and `secure`, with `supportFetchAPI` and
  `codeCache`. It does not get `bypassCSP`, `corsEnabled` or service workers.
- **Routing** (`internal-routes.ts`, pure and unit-tested):
  - `/assets/<file>` maps to Vite's flat, hashed assets.
  - In the `ui` zone, `/` is the browser UI document.
  - In the pages zone, client-side routes (`/`, `/search`, `/a/b`) all return the internal
    entry document. The host tells the page which screen to render.
  - Everything else is a 404, including traversal attempts, encoded characters, ports and
    credentials.
  - Data endpoints, handled before routing: `/_favicon?url=` on every internal page host
    (D-019), and `/_wallpaper` on `newtab` only (D-024), each with a sandbox CSP. Elsewhere
    those paths are just client-side routes.
- **Response headers:**
  - the production CSP (see [security.md](security.md))
  - `X-Content-Type-Options: nosniff`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Resource-Policy: same-origin`, which stops web pages from embedding
    internal resources
  - `Referrer-Policy: no-referrer`
- **Request gate:** on the browsing session, only top-level documents and requests from
  `dainamo://` frames may load `dainamo://` resources. The details are in
  [security.md](security.md#content-security-policy-internal-pages-and-browser-ui).
  Main-process `session.fetch()` of internal pages in that session is refused as well.
- **Builds:** production builds use absolute `/assets/` URLs, so a page works at any route
  depth. `scripts/verify-build.ts` enforces this.
- **Development:**
  - Internal pages are proxied to the Vite dev server, with documents mapped to
    `/internal/index.html`, so HMR works on `dainamo://` origins.
  - The browser UI loads straight from the dev server.
  - The dev server origin is read from `ELECTRON_RENDERER_URL` only when the app is not
    packaged.

### Shutdown

`src/main/app/lifecycle.ts` defers `will-quit`:

1. It runs the registered `onShutdown()` steps in reverse order, bounded to 3 s.
2. It flushes the log.
3. It quits again from a fresh task.

Modules register their cleanup there.

Both the window and every tab use the **same user agent string** with the `Electron/x` and
app tokens removed. Some sites (notably Google sign-in) refuse to work in browsers that
identify themselves as Electron.

### Session restore (M8)

- **What is saved** (`src/main/services/session.ts`, `storage/session-repository.ts`): for
  each window, its tabs in order, the active tab and each tab's navigation entries (URL and
  title only, no page state; D-026). Only http(s), `about:blank` and internal-page entries
  are kept, without credentials, at most 50 entries around the current one per tab and 500
  tabs in all (`session-entries.ts`). Error and crash pages are not entries, so they are
  never restored.
- **When:** only while `startup.behavior` is `restore`; choosing "Open a new tab" deletes
  the saved session. A save is scheduled when a window's tab order, active tab, or a tab's
  URL, title, pinned flag or back/forward availability changes (`sessionSignature`; not
  for spinners, icons, audio or muting), throttled to one write a second. At `before-quit` and when the last
  window starts closing, the session is written and then frozen, so windows closing during
  quit don't overwrite it; opening a window unfreezes it. A crash therefore restores the
  last write (at most about a second old).
- **Window placement** (D-063, migration 009): each regular window's normal bounds and
  state (`normal`, `maximized`, `fullscreen`) are saved in `session_windows` with its tabs;
  moves and resizes schedule a save (`window-placement.ts`, `watchPlacement`). Restore
  clamps them to the current displays (`clampToDisplays`: minimum 480 × 360; kept where
  it was while its title strip is on any display, otherwise moved onto the display it
  overlaps most or the nearest) and applies the state before showing the window.
  New windows cascade 24 px from the most recently focused one (`cascadeBounds`).
  macOS's own window restoration is off (`ApplePersistenceIgnoreState`, registered for the
  process at startup, D-068), so after a crash AppKit never blocks startup with its
  "reopen windows?" alert.
- **Restore:** at startup each saved window opens with `TabManager.restoreSession()`; the
  active tab loads immediately and the others stay unloaded (see "Unloaded tabs"). The
  restored load does not record a history visit, unless another navigation replaces it
  first. With nothing saved, one new-tab window opens.
- **Deleting history** (a row, a range, everything) removes the deleted pages' entries from
  open tabs' back/forward lists (keeping each current entry) and from closed tabs, then
  rewrites the session at once (D-029).
- **Reopen closed tab** (`History › Reopen Closed Tab`, Cmd/Ctrl+Shift+T, a command, so
  it works while a page has focus): an app-wide stack of the last 25 closed
  tabs (`closed-tabs.ts`), in memory only. A tab is reopened in the focused window at its
  old position with its back/forward entries. If its closing closed the window (the last
  tab, D-015), reopening opens a new window with it (macOS; elsewhere the app has quit).

### Downloads (M8)

- `will-download` on `persist:browsing` goes to the download manager
  (`src/main/downloads/download-manager.ts`). Main owns all state; pages act by download id.
- **Budget (D-028):** each tab may start one download when it opens or the user loads a URL
  in it, and up to three after each click or key press in its page
  (`download-budget.ts`). Other downloads are cancelled before anything is written, and
  logged. Only tabs download.
- **Where:** `downloads.directory`, or the OS Downloads folder when it is unset. The
  server-suggested name is sanitized (`filename.ts`: last path component; control, bidi,
  zero-width and separator characters removed; Windows-forbidden characters and device
  names neutralised; leading dots removed; cut to 200 bytes) and made unique
  (`report (1).pdf`).
- **Partial files (D-027):** a download is written to `<final name>.dainamo-partial` and
  moved to its final name when it completes, without replacing anything that appeared
  there meanwhile (hard link, else exclusive copy; a taken name gets a number). Cancelled
  and failed downloads, and those running at quit, have their partial file deleted; at
  startup, partial files of downloads a crash cut off are deleted.
- **Marked as downloaded** (`mark-downloaded.ts`): before it gets its final name a completed
  file gets `com.apple.quarantine` on macOS (`/usr/bin/xattr`) or a `Zone.Identifier`
  stream (Internet zone) on Windows, so Gatekeeper or SmartScreen check it when it is
  opened. A failure is logged and the file kept.
- **Ask where to save:** Electron needs the save path synchronously, so the file downloads
  into `<userData>/profile/downloads-pending/<uuid>` while the window's native save dialog
  is open. Save dialogs queue one at a time per window, at most 3 waiting per window
  (further downloads from that window are refused), and go through the per-window dialog
  guard (`dialog-guard.ts`): if another file dialog (wallpaper, downloads folder) is
  already open on that window, the download is cancelled and logged. Cancelling the dialog
  cancels the download; with no window to attach to, the default folder is used. A picked
  path where a file already existed replaces it (the OS dialog confirmed); otherwise
  nothing is replaced. The pending folder is emptied at startup.
- **History:** the `downloads` table (URL without credentials, `data:` URLs reduced to the
  scheme; name; stored path; size; state; times). At startup rows left `progressing` by a
  crash become `interrupted`, and the list is pruned to 1,000. At quit, downloads in
  progress are cancelled and recorded so. Clearing browsing history does not clear it.
- **Actions** (`downloads:*`, `dainamo://downloads` only): list, cancel, pause, resume,
  show in folder (`shell.showItemInFolder` on the stored path of a completed download whose
  file exists; never a path from the page), remove from the list, clear finished entries.
  Files are never opened. Progress events are throttled to 4 a second.
- **Browser UI:** a toolbar button appears once this run has started a download, with a ring
  showing combined progress; it opens (or focuses) `dainamo://downloads`, as does
  `History › Show Downloads` (Cmd+Shift+J on macOS, Ctrl+J elsewhere). The UI receives
  only a summary (`downloads:summary-changed`).

### Permissions (M9)

`src/main/permissions/`: a pure policy (`permission-policy.ts`) and the Electron glue
(`permission-handlers.ts`), installed on `persist:browsing`. The browser UI's default
session denies everything (`security/permissions.ts`). See D-032.

| Category                 | Permissions                                               | Behavior                                                   |
| ------------------------ | --------------------------------------------------------- | ---------------------------------------------------------- |
| Granted without a prompt | fullscreen, clipboard-sanitized-write                     | always allowed                                             |
| Prompted                 | geolocation, notifications, media (camera and microphone) | prompt bar; Allow / Block remembered per origin+permission |
| Prompted by the gate     | local network (`local-network`, D-060)                    | same prompt bar, raised by the request gate (below)        |
| Own picker (D18)         | screen capture (`display-capture`)                        | screen sharing picker every time; never stored             |
| Denied                   | everything else (MIDI, HID/serial/USB devices, idle, …)   | rejected without a prompt                                  |

- **Who may ask:** only tabs whose top-level page is https, or http on localhost,
  `*.localhost`, `127.x` or `[::1]` (`isPermissionOrigin`). Internal pages, other schemes
  and anything that is not a tab are denied. **Iframes:** a frame on the top-level origin
  shares its decisions; a cross-origin frame is denied without a prompt, even with
  `allow="geolocation"`, so an embed never borrows the site's name or its stored answer.
- **Prompting:** the request handler resolves the stored decision (block wins; allow is
  not asked again) and otherwise calls `Tab.requestPermission(origin, permissions)`. Media
  maps to `camera` / `microphone` from `mediaTypes`; only the undecided ones are asked.
  One prompt per tab: an identical request joins it, any other is answered "dismissed"
  (denied, not stored) while it shows. The start of a main-frame cross-document
  navigation, its commit (`did-navigate`: the leaving page can still ask in between), a
  renderer crash or closing the tab dismisses it. The prompt is the tab's
  `permissionRequest`; the UI answers with `permissions:resolve-request` (tab id + request
  id, so a stale answer is ignored), and the answer counts only while the tab's committed
  main frame is still on the prompt's origin.
- **Prompt bar** (`PermissionPromptBar.tsx`): above the content area (never over the
  page), the origin as plain text (`OriginText`: the host is cut from the left like the
  address bar's, so its registrable end stays visible; the external-app prompt uses it
  too), Block and Allow. Allow is not focused and uses the
  activation delay (`useActivationDelay`, as the external-app prompt).
- **Storage:** `site_permissions (origin, permission, decision, updated_at)`, migration 6,
  through `SitePermissionService` (in memory, written through, at most 2,000 rows, oldest
  pruned from storage and memory alike). Both answers are remembered; Settings → Privacy lists and revokes them.
- **Checks:** `setPermissionCheckHandler` agrees with stored decisions: true only for the
  top-level origin (or its same-origin frames) with a stored allow. Electron's check
  handler is boolean, so an undecided permission reads as `denied` (not `prompt`) in
  `navigator.permissions.query` and `Notification.permission`; requests still prompt.
  Service-worker checks come without a webContents; Electron 45 passes the worker's origin
  as `embeddingOrigin` (observed), so a worker sees its site's notification grant (e2e).
  A worker check without one is treated as first-party, for notifications only.
- **Devices:** `setDevicePermissionHandler` returns false (no WebHID/serial/USB).
- **Local network access** (D-060, D-061; docs/security.md): not a Chromium permission
  (Electron 45 does not enforce Chromium's LNA). `local-network-policy.ts` (pure) decides
  each http(s)/ws(s) request from the initiator's and target's address space
  (`shared/security/local-network.ts`; an opaque `"null"` initiator counts as public, a
  `file:` one as local, and only the PDF viewer stands for the tab's page);
  `local-network-gate.ts` holds the request while the tab prompts through
  `Tab.requestPermission` (at most once per page load per origin, reset on `did-navigate`;
  a `busy` answer, another prompt showing, does not count as asked), cancels requests made
  meanwhile, and stores the answer in the
  session's `SitePermissionService` (in memory for private windows). WebRTC is limited
  separately (`default_public_interface_only`, D-062).
  Addresses (D10; D-078, D-079): for hosts that are public by name, the gate also asks
  `local-network-resolver.ts`, one per session, before a gated request leaves. It caches
  `session.resolveProxy` routes per origin for 10 s (at most 512; cleared on
  `powerMonitor` `resume` through `setupBrowsingSession`'s `onNetworkChange`). It calls
  `session.resolveHost` for every lookup and keeps no answers of its own. `checkResponse`
  judges each response by `onHeadersReceived`'s connected `ip`, telling proxied responses
  apart by the proxies' addresses.
  The policy takes these as `AddressFacts`: `target`, and `requesterOf`. `requesterOf`
  reads `local-network-spaces.ts` tables of where each origin's documents came from: one
  per tab (256 origins), and one per session for requests without a tab (1,024). Public is
  sticky in them. Local is lost on a response from a public address, through a proxy or
  without one, and on a `did-frame-navigate` commit that the document's own local response
  did not verify.

### Screen sharing (D18)

`src/main/screen-share/` answers `getDisplayMedia()` (D-155–D-159):

- `share-policy.ts` holds the pure rules: who may ask, and the grant-time check.
- `capture-sources.ts` turns sources into bounded rows and opaque ids.
- `desktop-capture.ts` wraps `desktopCapturer`, macOS TCC and the e2e fakes.
- `screen-sharing.ts` is the Electron-free service: pending requests per window, active
  shares per tab, and the state per window.
- `setup.ts` is the Electron glue: tab lookups, the user-activation probe in isolated world
  1118, and navigation watchers.

The handlers are in `ipc/handlers/screen-share.ts`. `installWebPermissions` (permissions
above) installs the display-media handler with `useSystemPicker: false` on the regular and
private sessions and resets it on dispose. It routes `display-capture` requests to the
service.

1. **Request.** The permission request handler calls `request()`. The policy check runs
   (tab, secure origin, same-origin frame, shown, focused window, no open picker, no
   cooldown), then the activation probe. A pending request is registered for the window and
   the window is focused. The renderer gets `screen-share:state-changed` with `picker`,
   whose fields are listed below. Desktop sources are listed asynchronously
   (`loading: true` until then).
2. **Answer.** The browser UI sends one of:
   - `screen-share:choose` (`requestId`, `sourceId`, `audio`);
   - `screen-share:cancel`;
   - `screen-share:open-system-settings`.

   Each is checked against the sender's window. `choose` arms the request and calls the
   permission callback with `true`. Electron then calls the display-media handler
   synchronously, which re-checks with `checkGrant` and answers the chosen stream. If the
   grant did not reach the handler (a legacy request), the renderer is stopped with
   `forcefullyCrashRenderer`.

3. **Sharing.** The tab's `noteCaptureGranted()` runs and a share is recorded for the tab,
   tied to its document. `state.shares` drives `ScreenShareBar` and the tab's badge in
   every window. These end it:
   - navigation (`did-start-navigation` for a request, `did-navigate` for a share);
   - `render-process-gone` or `destroyed`;
   - a new document;
   - `screen-share:stop`, which reloads the sharing tab as the user's Leave
     (`allowNextUnload()` first). From a shared tab it reloads the tabs that share it.
   - The shared tab committing a navigation to another origin (D-158).

   A tab share also follows the captured tab (its own watcher). `state.captured` drives
   that tab's badge and "This tab is shared with" bar in its window. `state.stopped` names
   tabs whose page was stopped for a legacy request, for the crash panel's wording.

   A request also ends when its tab is hidden or moved (`onTabsPublished` →
   `tabsChanged()`) or its window closes (`windowClosed()`).

The picker's fields are:

- `requestId`, `tabId`, `origin`;
- `audioRequested`, `loading`, `screenAccess`, `canOpenSystemSettings`;
- `sources`: rows of id, kind, name, detail and thumbnail.

Which tabs are shareable depends on the platform, because Chromium cannot capture a view that
does not render:

- **macOS:** a tab whose view was attached at least once (`Tab.wasShown`).
- **Windows and Linux:** only a tab its window shows now (`Tab.isShownNow`), because a
  detached Aura view stops rendering. Nothing is stored: no table, setting
  or session field.

### Commands and keyboard shortcuts (M9)

`src/main/commands/` (D-030, D-031):

- **`bindings.ts`:** every `CommandId` with its label, key bindings per platform, whether
  it repeats while a key is held (zoom, tab cycling, back/forward) and whether it passes
  through to the page (only Esc / stop) or is **page first** (find, find next, find
  previous on macOS: left to the page and run from menu accelerators, D-037). `matchCommand()` matches by key value first, then
  by physical key (`code`) for layouts where the key value differs (shifted punctuation,
  AZERTY digits, non-Latin scripts). `acceleratorOf()` turns a binding into an Electron
  accelerator for the menu.
- **`command-registry.ts`:** `run(id, { windowId }, source)`. Handlers live in
  `browser-commands.ts` and act on the window's TabManager (or open a window when there
  is none, for New Tab). A failing handler is logged.
- **`keyboard-dispatcher.ts`:** `before-input-event` on every webContents a window owns:
  the browser UI and every tab view, including adopted popups (TabManager's
  `onTabContents`). A matching key-down runs the command and calls `preventDefault()`, so
  the page never sees it and cannot block it; other keys (S, P, editing keys) and, on
  macOS, the page-first find keys reach the page. Esc stops a loading tab without being consumed. Listeners go with the
  webContents; the browser UI's is detached when the window closes.
- **`menu.ts`:** the native application menu, built from the same definitions (item id =
  command id, accelerator from the first binding). An explicit Edit menu holds the editing roles
  and Find, Find Next and Find Previous. On macOS the app menu holds Settings;
  on Windows/Linux the File menu does. A Develop menu exists in unpackaged builds only.
- **No double firing:** `preventDefault()` in `before-input-event` also suppresses the
  menu accelerator for that key press. As a second guard the registry ignores a menu
  accelerator run of a command that ran from the keyboard within 300 ms.
- **Zoom** (`tabs/zoom.ts`): Chrome's steps (25 %–500 %), kept by Chromium's host zoom
  map per **host** (every scheme and port of a host shares it) in the browsing session.
  Observed: the level survives a restart with the same profile (Electron stores it with
  the partition). The address bar shows the level when it is not 100 %; clicking it
  resets. "Clear browsing data" does not reset zoom levels.
- **IME:** keys pressed during an input-method composition are left to it (Esc cancels the
  composition, it does not stop the page).
- **Held keys** repeat only back/forward, tab cycling and zoom; Close Tab never repeats, so
  holding Cmd/Ctrl+W closes one tab.

### Find in page (D1)

D-037. One `FindInPage` per loaded tab (`src/main/tabs/find-in-page.ts`, Electron-free and
unit tested against a fake target) owns the bar's state, published as `TabState.find`
(`null` while the bar is closed; unloaded tabs have none):

- **Intents:** the commands `find` (open the bar and ask the browser UI to focus and select
  its input with `browser:focus-find-bar`), `find-next` and `find-previous` (step, or open
  the bar when there is no query); the browser UI's `find:set-query`, `find:step` and
  `find:close` (chrome only, zod-validated, query ≤ 1,000 characters, the tab must belong to
  the sender's window).
- **Searching:** every request is a follow-up (`findNext: false`); the same text steps,
  new text re-searches. `found-in-page` results are applied only when their request id is
  the latest; the status becomes `done` on the final update. An empty query stops the
  session and clears the count.
- **Closing** (Esc, the close button) stops with `keepSelection` and focuses the page.
- **Navigation:** when a new main-frame document commits (`did-navigate`), the session
  stops (`clearSelection`) and the count clears; the bar keeps its query. Navigations that
  never commit keep the results. A crash closes the bar.
  The bar is hidden, and cannot be opened, while the error or crash panel shows.
- **Renderer:** `FindBar.tsx` is keyed by tab, keeps the typed text locally and sends each
  change; Enter / Shift+Enter step, Esc closes. The count reads "3/12" or "No results".

### Context menus (D1)

D-039. `src/main/context-menu/`:

- **`context-menu-items.ts`** (pure): `buildContextMenu(params, context)` returns entries
  (id, sanitized label, enabled, action) for spelling, link, image, editable, selection
  and page groups, and `buildTabContextMenu()` the tab strip menu. It first bounds the
  page's strings (selection prefix, URL length, suggestion count). Open Link uses the
  `window.open` rule (`isNewTabTarget` in `src/shared/security/openable-url.ts`).
- **`menu-text.ts`:** label and query sanitizing (bounded prefix, control, bidi and
  zero-width characters, one line, code-point truncation, `&` escaped).
- **`context-menu.ts`:** listens to `context-menu` on every tab webContents (from
  `MainWindow`'s `onTabContents`, whose returned detacher TabManager runs when the tab
  closes) and on the browser UI, pops the menu up over the window
  and runs the chosen action. Actions on the live page check the tab's document generation
  first. The tab strip asks for its menu with `tabs:show-context-menu`; each window keeps
  its own handler in a map keyed by browser UI webContents id, removed when it closes.
- **Save Image** uses `webContents.downloadURL` with a one-off grant in the tab's download
  budget (`DownloadBudget.userRequested`, one per request), matched against the download's
  first URL.
- **Spelling** (D-038): `src/main/security/spellcheck.ts` switches spell checking off on
  every session as it is created (`session-created`), except on macOS.

### Address-bar suggestions (D2)

D-040 to D-044. Local sources only: nothing is sent anywhere while the user types.

- **Ranking** (`src/shared/suggestions/`, pure and unit tested):
  - `match.ts` parses typed text (words, prefixes without scheme and `www.`, the punycode
    form of IDN hosts) and classifies a page as `host-prefix`, `url-prefix`, `word` or
    `substring`.
  - `rank.ts` merges history, bookmark and tab candidates by history key. It ranks by tier,
    then by frecency plus bonuses for bookmarks and open tabs, and builds at most 8 rows:
    an inline-completed host root, the "what you typed" row (`classifyInput` and
    `addressHint`, as Enter), pages, and a "Search <engine>" row for URL-like text.
  - `inline.ts` holds the typing-forward rules; `request-sequence.ts` the stale-answer
    guard; `layout.ts` the overlay's geometry.
- **Sources** (`src/main/suggestions/suggestion-provider.ts`):
  - `HistoryService.suggestionCandidates`: a prefix range seek on
    `history_urls.match_key`, plus a word search among the 5,000 most recently visited
    pages; 40 rows each.
  - `BookmarkService.search`: the 5,000 newest bookmarks.
  - The window's other http(s) tabs from its tab snapshot.
- **Session** (`suggestion-session.ts`, one per window, in a map keyed by the browser UI's
  webContents id):
  - keeps the 4 newest results by request id (the UI may act on an older one);
  - resolves `open` and `remove` by index;
  - checks that the tab belongs to the window;
  - re-validates URLs (http(s) and openable), builds searches with the current engine, and
    activates tabs (`switched`, no reload) or loads with `TabManager.openTyped`;
  - relays overlay clicks for rows it shows.
- **Overlay** (`suggestion-overlay.ts`, `src/renderer/suggestions`,
  `src/preload/suggestions.ts`):
  - a lazily created `WebContentsView` (role `suggestions`) on `dainamo://ui/suggestions`;
  - added on top of the content view while open and removed when closed;
  - transparent with rounded corners, sized from the address bar's rectangle;
  - hands the focus straight back to the browser UI.

  Main dismisses it on window blur, resize, fullscreen changes, a tab's page getting the
  focus, and an active-tab change.

- **Browser UI** (`AddressBar.tsx`, `address-suggestions.ts`, `state/suggestions.ts`):
  - asks on every edit;
  - applies only the latest answer (without its completion if the caret moved);
  - shows the highlighted row's text in the bar;
  - handles Up/Down, Enter, Esc and Shift+Delete. The dropdown is shown only when there is
    at least one page row.
- **Typed visits:** `TabManager.navigate` and `openTyped` load with `typed = true`. The tab
  keeps that flag through redirects until the commit (`TypedNavigation`; a same-document
  load ends it), and history stores it on the visit (`history_visits.typed`) and recounts
  `typed_count` from the visits.
- **Overlay stacking:** `TabManager` calls `onViewAttached` after attaching a tab view, and
  the window re-raises an open overlay above it.
- **Removing** a history row calls `HistoryService.deleteUrl`: all the page's visits, its
  favicon link (unless it is bookmarked), and the D-029 removal announcement.

### Printing (D3)

D-045. The command `print` (File → Print…, Cmd/Ctrl+P, the page context menu) runs
`TabManager.print(tabId)`, which takes the window's `PrintGuard` slot and calls
`Tab.print()` → `webContents.print({}, callback)`. The slot is released once: by the
callback (dialog closed), or by the tab navigating to a new document, crashing or closing;
`PrintGuard` also takes it back after 10 minutes. `isPrintablePage()` excludes the new-tab
page; a tab showing the error or crash panel does not print. Page-initiated
`window.print()` (and the PDF viewer's Print button) never reaches main (Chromium opens its
own app-modal panel and throttles scripted prints in the renderer).

### HTTP authentication (D3)

D-046. `installHttpAuth(app, { tabOf })` (`src/main/navigation/http-auth.ts`, installed by
`index.ts`, removed at shutdown) handles `login` for every webContents:

- `evaluateAuthChallenge` (`src/shared/http-auth.ts`, pure) decides prompt or cancel, and
  whether the challenge is the main frame's own, from the request URL, whether it is a
  navigation request, whether it is for a proxy, the tab's top-level URL and its pending
  main-frame target (`Tab.pendingMainFrameUrl`, kept from
  `did-start-navigation`/`did-redirect-navigation` until commit or failure).
  `authRequestOf` adds what the prompt shows: origin or proxy, cleaned realm, `retry`
  (`firstAuthAttempt` false) and `insecure` (plain http, not loopback).
- `Tab.challengeAuth` hands it to the tab's `AuthPrompts` (`src/main/tabs/auth-prompts.ts`,
  Electron-free, unit tested), which publishes `TabState.authRequest`:
  - a main-frame site challenge is cancelled and remembered; when that URL commits
    (`did-navigate`, the 401 page) the prompt appears; Sign in stores the credentials
    (≤ 30 s) and reloads, and the reload's challenge for that URL is answered with them;
  - any other allowed challenge holds Electron's callback while the prompt shows, for at
    most 3 minutes; further challenges are cancelled;
  - navigation start, commit, failure, a crash and `dispose()` end the prompt.
    `takeFocus` is set when the page had the focus (`isFocused()`), or when the user's own
    answer was just refused; `TabManager` then focuses the browser UI.
- The browser UI's `AuthPromptBar.tsx` (keyed by request id, fields kept locally) focuses
  its user name field only for `takeFocus`, and not while another browser UI field was
  typed in within 2 s; it submits only after the user engaged with it, and answers with
  `auth:resolve-request`; `TabManager.resolveAuthRequest` → `Tab.resolveAuth` →
  `AuthPrompts.resolve` checks the request id.

### PDF viewer (D3)

D-047. Electron's built-in viewer (a component extension) renders PDFs in place: the
document's child frame is `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html`,
and the PDF itself renders in the viewer's child frame on the PDF's origin. The navigation
policy allows that extension only as a subframe navigated from itself
(`isPdfViewerUrl`, `PDF_VIEWER_ORIGIN` in `navigation-policy.ts`). `Tab` watches
`did-frame-navigate`: for the viewer frame under the main frame it titles the tab with the
file name (`fileNameTitle`) when the document has no title of its own and records it in
history; when the viewer's PDF frame has the tab's own URL it tells the tab's
`DownloadBudget` (`pdfViewerShows`), which then allows downloads of that URL up to 5 a
minute (viewer clicks never reach `input-event`). Downloads from the viewer go through the
normal `will-download` pipeline.

### Windows, private browsing and links from other apps (D4)

- **Windows** (D-048). `openWindow(content?, kind)` in `index.ts` creates a `BrowserWindow`
  with its own `TabManager`. `WindowOrder` (`src/main/windows/window-order.ts`) tracks
  focus recency; commands go to the sending window, then the focused one, then the most
  recent one (`browser-commands.ts`, `targetOf`). Moving a tab: `TabManager.release(id)`
  detaches the live view (or the saved entries of an unloaded tab) and the new window's
  manager `adoptMoved` it; `Tab.setHooks` points the tab at its new manager.
- **Window menu** (D-063): on Windows and Linux, `installApplicationMenu(commands, windows)`
  lists the open windows (`window-menu.ts`, `windowListItems`: focused one checked, private
  ones marked, titles through `menuLabelText`) and returns a `refresh()` that `index.ts`
  calls on window open, focus, close and tab changes; it rebuilds the menu at most every
  200 ms and only when the list changed. Private windows are listed as "Private window N".
  macOS keeps the native `windowMenu` role. There is no native menu bar on Windows and
  Linux (the title bar is the browser UI's), so the toolbar's menu button
  (`AppMenuButton`, not on macOS) calls `window:show-app-menu` and main pops the
  application menu up at the button.
- **Private windows** (D-049 to D-051). `createPrivateBrowsing()`
  (`src/main/private/private-browsing.ts`) opens a private session on the first private
  window (`open(windowKey)`) and ends it on the last (`close`): it disposes the session's
  download manager and session setup, clears the partition and moves to the next
  partition number. A private window's `TabManager` has `isPrivate`, the private
  partition, no history service, the session's own store-less favicon loader, loggers
  wrapped in `privateLogger()`, no "Add to Dictionary", a separate closed-tab
  stack and `openElsewhere`, which sends internal pages other than `newtab`/`downloads` to
  the most recent regular window. The window state carries `isPrivate` to the browser UI
  (badge, `data-window="private"` surfaces) and `pages:get-window-kind` tells the new-tab
  and downloads pages. Download IPC channels resolve the sender's session's manager
  (`downloadsFor(senderId)`).
- **Incoming URLs** (D-052). `src/main/app/incoming-urls.ts` checks and queues URLs from
  `open-url` (registered before `ready`), argv at startup and `second-instance`; once the
  startup windows exist the queue drains into `openInRegularWindow(urls)`. `open-file` is
  refused; `second-instance` is listened to from `start()`, before `ready`.
  `src/main/app/default-browser.ts` reads and sets the default protocol client for http
  and https (packaged builds only): read each time on macOS, cached on Linux (Electron
  runs xdg tools synchronously), and on Windows replaced by opening
  `ms-settings:defaultapps` with the status unknown.

### Tab groups, dragging, discarding and per-site mute (D7)

- **Strip model** (D-064). `TabManager` keeps its strip in a `StripModel`
  (`src/main/tabs/strip-model.ts`, Electron-free): tab order, pinned tabs, groups (id,
  name, colour, collapsed) and members. Every operation keeps the invariants (pinned tabs
  first and never grouped, a group's tabs contiguous, empty groups removed) and ends with
  `normalizeStrip` as a safety net. Group ids are process-wide, so they never clash; a group
  moved to another window is made again there with a new id. The snapshot carries
  `TabState.groupId` and `TabsSnapshot.groups`. Collapsing the active tab's group activates
  the nearest tab outside it (a new tab if there is none); activation by keyboard and on
  close skips hidden tabs. Closing or moving a whole group never activates its own tabs on
  the way (`whileLeaving`), so unloaded ones are not loaded. New tabs opened from a grouped
  tab join its group. Session restore and reopen-closed-tab carry groups (reopened tabs of
  a closed group share one recreated group; `session_tab_groups`,
  `session_tabs.group_key`, migration 010). The strip draws a chip per group (`TabGroupChip.tsx`: click or Enter collapses,
  right click opens main's group menu, "Rename" emits `tab-groups:edit` for an inline
  editor) and a line in the group's colour under its tabs (`--group-*` tokens).
- **Dragging** (D-065). The browser UI drags along its strip itself: the dragged tab or
  chip (with its tabs) follows the pointer and a marker shows the drop; the drop goes to
  main as `tabs:move(tabId, toIndex, groupId)` or `tab-groups:move`. Where a drop lands is
  shared code (`src/shared/tab-drop.ts`) so main and the UI agree. Pinning follows the drop
  (`StripModel.move`: before a pinned tab pins, after an unpinned tab unpins). Dragged
  30 px above or below the strip, the item leaves it (`tabs:drag-detach`): main's
  `TabDragController` (`src/main/windows/tab-drag.ts`, windows identified by their UI's
  webContents id) polls
  `screen.getCursorScreenPoint()` every 16 ms, finds the topmost window under the pointer
  whose reported strip (`tabs:set-strip-layout`, client CSS px) is there, and shows that
  window's marker (`tabs:drag-marker`). On release (`tabs:drag-drop`) it moves the tabs with
  D4's `release`/`adoptMoved` (no reload) into that strip, pinned by its place there
  (`StripModel.pinnedAt`), into a new window at the pointer (kept on a display), or, when
  every tab of the window is dragged, moves the window; back on its own strip it is a plain
  `move`. Esc, a lost pointer, the source window closing or its UI crashing cancel; a drag
  running 2 minutes, or replaced by another window's drag, is cancelled and its UI told
  (`tabs:drag-ended`).
- **Discarding** (D-066). `createTabDiscarder()` (`src/main/tabs/tab-discarder.ts`) checks
  memory every 30 s and when another tab is activated (at most every 2 s), only while
  `performance.discardTabs` is on. Memory is low below min(3 % of RAM, 512 MB) available
  (`availableMemory`: macOS free + file-backed + purgeable, Linux MemAvailable, Windows
  free). Then it discards one least-recently-activated tab per check across all windows
  (private ones too) that has a page, has been in the background for 10 minutes, and is
  not active, the tab just left, pinned, audible, loading, crashed, waiting on a prompt,
  granted camera/microphone/screen capture in its current document (the permission handler
  calls `Tab.noteCaptureGranted`; Electron has no "capturing now" signal, D-083) or typed
  into (`isTyping` on the tab's `input-event`, `src/main/tabs/typing.ts`), and is not
  being unloaded or held. Unpackaged builds expose
  `globalThis.__dainamoTabDiscarder.check(at?)` (a promise of the number discarded) for
  e2e tests (main only, no IPC; `at` stands in for the clock).
- **Asking the page before discarding** (D11, D-081, D-082). `attemptDiscard()` (in
  `tab-discarder.ts`) goes through the `DiscardTarget` the `TabManager` implements:
  `checkUnsavedInput(id)` runs `Tab.checkUnsavedInput`, the fixed read-only script of
  `src/main/tabs/unsaved-input.ts` in isolated world 1081 (main document, open shadow
  roots, same-origin frames; a boolean back, 2 s timeout); `unload(id)` runs
  `Tab.unloadForDiscard`, `webContents.close({ waitForBeforeUnload: true })` with a 5 s
  wait, after the tab is checked to still qualify. A refusal arrives as
  `will-prevent-unload`; `unloadVerdict` (`src/main/tabs/unload-policy.ts`) overrules it
  (`preventDefault()`) unless the user acted on the document (`Tab.userActed`, from
  `input-event`) or the page had activation when checked; otherwise the unload is
  cancelled, no dialog. A pending unload ends (`skipped`) on close, crash or a new
  document. When the page
  lets go, the `destroyed` listener in `TabManager.register` sees `Tab.discarded` (what the
  tab read before the unload) and calls `replaceDiscarded`, which swaps in the
  `UnloadedTab` (loading it again at once if the user activated the tab meanwhile)
  instead of closing the tab. Unsaved input, a refusal or no answer put a `DiscardHold`
  on the `Tab` (`unsaved`, `beforeunload`, `unanswered`), cleared when a new document
  commits (not by same-document navigations) and when the tab is activated; `unanswered`
  also expires after 10 minutes. A check tries at most 3 tabs, discards at most 1, and
  checks never overlap (the timer and tab switches skip while one runs).
- **"Leave site?"** (D-081). `Tab.load/reload/goBack/goForward` and
  `closeWithBeforeUnload` record the action (and abandon a discard still waiting on the
  page, as activating the tab does); `Tab.userActed` follows Chromium's activation rule
  (`activatesPage` in `unload-policy.ts`: no modifier keys alone, no Escape). A
  `will-prevent-unload` outside a discard goes through `unloadVerdict`: proceed when the
  user never acted on the page, else `TabHooks.onLeaveRefused` → `TabManager.askToLeave`.
  Every dialog of a window, this one and those of `confirmClose`, runs through
  `TabManager.queuePrompt` (one at a time); `confirmLeaveOf` activates the tab right
  before `options.confirmLeave` (the window's async `dialog.showMessageBox`, fixed
  `LEAVE_DIALOG`) and marks it (`setLeavePromptShowing`: no fullscreen through
  `PromptingTab.mayGoFullscreen`, no popups through `onWindowOpen`). On Leave:
  `Tab.settleUnload`, `allowNextUnload` (expires after 10 s) and the action again.
  `TabManager.close` uses `closeWithBeforeUnload` (5 s, then closed anyway) for tabs the
  user acted on, `closeNow` otherwise; a tab still closing is never the successor. The
  window's `close` handler (`main-window.ts`) prevents the close while
  `needsLeaveConfirmation` (live acted-on tabs, not closing, not in `leaveAgreed`) unless
  the app is quitting, and runs `confirmClose()` (each such tab unloaded in turn via
  `unloadForLeave`; Stay → `closeCancelled()`, which forgets agreements).
  `installLeaveOnQuit` (`src/main/windows/leave-on-quit.ts`), registered before the
  session save (which skips a prevented quit), holds `before-quit` while any window
  needs asking, saves the session (`flush`, not `freeze`), asks windows until none needs
  it, then sets `quitting` and quits from `setImmediate`. `powerMonitor` 'shutdown' and a
  window's 'session-end' call `systemEnding()`: save and quit, nothing asked. Fullscreen
  requests from a tab its window does not show are denied.
- **Per-site mute** (D-067). `MutedSites` (`src/main/services/muted-sites.ts`) holds the
  muted origins (http(s) only) in memory and stores them in `muted_sites`. A `Tab` asks
  `isSiteMuted` when a navigation commits and mutes itself (remembering that the site muted
  it, so unmuting the site only unmutes such tabs); changes reach open tabs through
  `TabManager.applySiteMute`. Tabs without a page (`UnloadedTab`) keep the user's mute and
  their site's mute apart (`muted` vs `setSiteMuted`), so a site unmuted while its tab was
  discarded or moved is not muted again when the tab loads. Private windows use `createPrivateMutedSites()`, an
  in-memory overlay of the profile's list per private session. Settings → Privacy lists and
  removes muted sites (`muted-sites:list`/`remove`).

### Ad and tracker blocking (D15)

`src/main/adblock/`, wired by `setupAdblock` (`setup.ts`) from `index.ts` before the
browsing sessions are set up (D-095 to D-099):

- **Engine** (`engine-file.ts`, `engine-store.ts`): `@ghostery/adblocker`'s `FiltersEngine`.
  The build parses `resources/filter-lists/` into `out/main/adblock/engine.bin`
  (`scripts/vite/filter-engine.ts`). The store reads it and `<userData>/adblock/engine.bin`
  (the last list update), deserializes the one with newer lists and exposes `current()`,
  `ready` and `replace(file)` (checked, then written with a rename).
- **Blocker** (`request-blocker.ts`): `decideRequest` is the pure decision;
  `createAdBlocker` gives each browsing session a `SessionBlocker` that the request gate
  (`src/main/security/request-gate.ts`) calls before the local network gate. Requests
  wait for the first engine load (top-level navigations never do). It tracks each tab
  webContents it sees: the blocked count (blocks after a tab's top-level non-redirect
  response count for the next page once `did-navigate` commits it, or go back to the
  shown page on `did-stop-loading` without a commit; the gate's `onHeadersReceived` reports
  responses through `SessionBlocker.responseStarted`; reported throttled to 150 ms), and
  element hiding on `dom-ready`/`did-finish-load` (`insertCSS` of CSS main builds from
  validated selectors, plus the isolated-world token collector for generic rules). A
  blocker that throws blocks nothing; the local network gate still runs.
- **Rule checks** (`engine-file.ts`): `buildEngine` keeps only plain hiding rules with
  safe selectors and bounded regular expressions (D-098); `engineIsSafe` re-checks a
  downloaded engine in main before `replace` stores it, and `hidingCss` checks each
  selector again.
- **Exceptions** (`exceptions.ts`, `storage/adblock-exception-repository.ts`, migration
  011): host names, in memory and in the profile; a private session gets an in-memory
  overlay created with its gate and disposed with it.
- **Updates** (`list-updater.ts`, `list-download.ts`, `parser-protocol.ts`,
  `parser/filter-parser.ts`): the `adblock.updateLists` setting schedules at most one check
  a day; downloads go through the `dainamo-filter-lists` in-memory partition's
  `session.fetch`; a `utilityProcess` (its own import-free bundle, empty environment)
  parses, and is killed when updates are turned off or on dispose; the store switches
  engines. State (`lastCheckAt`, `lastOutcome`) is in `<userData>/adblock/update-state.json`,
  read at startup whatever the setting.
- **UI:** the browser UI's `ShieldButton` (toolbar) and `ShieldPanel` (a bar above the
  page, D-020) mirror main's per-tab state (`state/shield.ts`, `adblock:get-tab-state`,
  `adblock:set-site-allowed`, event `adblock:tab-state-changed`). Settings → Privacy's
  `AdBlockingCard` uses `adblock.enabled`, `adblock.updateLists` and
  `adblock:list-exceptions`, `adblock:remove-exception`, `adblock:get-lists`.

### Password manager (D17)

- `src/main/passwords/`: `login-cipher.ts` (safeStorage wrapper, Linux keyring check by
  the probe's tag, e2e substitute), `login-store.ts` (encryption, in-memory set of origins
  with logins), `page-scripts.ts` (the fixed isolated-world scripts, world 1104, and the
  pure `chooseLogin` heuristic), `tab-logins.ts` (one per tab webContents: when to read the
  page, what counts as a successful sign-in, opaque origins, filling), `password-manager.ts`
  (offers, filling, HTTP prompts, reveal/copy/edit/export/import; Electron-free),
  `reauth.ts` (Touch ID or none), `concealed-clipboard.ts` (the OS's "concealed" clipboard
  markers), `login-csv.ts` and `setup.ts` (wiring, dialogs, files, the smoke test's
  encryption check). `page-testing.ts` is a fake DOM for running the page scripts in unit
  tests. Storage: `storage/login-repository.ts` (deletes and replaced values with
  `secure_delete`), migration 012.
- Flow: capture → `submitted` → an offer kept in main with its password (3 min) → the
  browser UI shows `LoginTabState` (no password) → `passwords:resolve-offer`. The key
  (`LoginKeyButton` in the address bar) and its chooser bar (`LoginChooserPanel`) ask
  `passwords:accounts` and `passwords:fill`; the offer bar is `LoginOfferBar`. The HTTP
  sign-in prompt asks `passwords:auth-saved` and `passwords:auth-sign-in`, and
  `auth:resolve-request` tells the manager of typed credentials (`AuthAnsweredHook`).
- `dainamo://passwords` (`renderer/internal/passwords/`) is its own IPC surface; Settings →
  Privacy → Passwords holds the offer switch and a link.

### Window chrome

Every platform uses `titleBarStyle: "hidden"` plus `titleBarOverlay`, which turns on the
Window Controls Overlay API.

| Platform | Native controls                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------- |
| macOS    | traffic lights, vertically centred in the 40 px strip (`trafficLightPosition`)                        |
| Windows  | caption buttons drawn by the OS in the theme's colors (`setTitleBarOverlay` on theme changes)         |
| Linux    | same as Windows; untested so far. Behavior varies by desktop environment and between Wayland and X11. |

**How the UI uses it:**

- The browser UI places its strip content inside the `env(titlebar-area-x/width)`
  rectangle. On macOS this measured x = 88 px, which clears the traffic lights. On
  Windows/Linux the rectangle ends before the caption buttons.
- In fullscreen it uses the full width.
- The strip is the window drag region (`app-drag` utility); interactive controls opt out
  with `app-no-drag`.

## IPC

- **One contract** (`src/shared/ipc/contract.ts`) lists every channel with:
  - direction: invoke (request/response) or event (main → renderer)
  - a zod schema for the payload
  - the response type
  - the surfaces allowed to use it: `chrome`, or a list of `internal:<host>` hosts
- **Router** (`src/main/ipc/router.ts`): `ipcMain.handle` wrappers. Each handler
  1. resolves the sender's _surface_ from `event.senderFrame` (top-level frame only,
     origin checked),
  2. rejects calls whose surface is not allowed for the channel,
  3. parses the payload with the schema,
  4. calls the domain handler.

  Unknown channels and invalid payloads are rejected and logged.

- **Surfaces** are resolved in `surface-resolver.ts` from main-process facts only:
  - the sender webContents' registered role (`browser-ui`, `tab` or `suggestions`, from
    `contents-registry.ts`)
  - the URL of the sending frame, which must be the sender's current `mainFrame`

  The browser UI must be on its own origin, and so must the suggestion overlay (surface
  `suggestions`, D-040). Tabs only count as `internal:<host>` while
  showing a valid `dainamo://<host>` page. Unregistered webContents are never trusted, even
  on a `dainamo://` URL.

- **Responses** use an `IpcResult` envelope, `{ ok, value } | { ok: false, error: { code,
message } }`, with codes `forbidden`, `invalid-request` and `internal`. Handler
  exceptions are logged in main, and only a generic message reaches the renderer.
- **Preloads** expose small typed façades (`window.dainamo.app.getInfo()`), never
  `ipcRenderer` itself and never a generic `invoke(channel, …)`. They import the contract
  with `import type` only, so zod is never bundled into them (`verify-build.ts` checks).
  Event listeners receive only the payload, never the Electron event object.
- **Renderers** reach their bridge through `src/renderer/<app>/bridge.ts`, not a global
  `Window` augmentation. The two apps share one TS project but get different bridges.
- Events from main → renderer are sent with `router.emit`. It refuses targets whose
  surface is not allowed to receive that event.

## Storage

- **Engine:** Node's built-in `node:sqlite` (`DatabaseSync`), from the Node version that
  ships with Electron. No native addon has to be rebuilt for each platform. Verified on
  Electron 45.5 (Node 24.22.3, SQLite 3.54.1), including loading `sqlite-vec` v0.1.9 and
  running a KNN query; Electron 45.6.1 ships Node 24.23.0 with the same SQLite 3.54.1.
- **Profile directory (`<userData>`):** Electron's default for the product name
  (`~/Library/Application Support/Dainamo Browser` on macOS) in packaged builds;
  unpackaged runs use `Dainamo Browser Dev` next to it (D-034,
  `src/main/app/profile-location.ts`); `--user-data-dir` overrides both.
- **File:** `<userData>/profile/dainamo.db`, WAL mode, `synchronous = NORMAL`,
  `foreign_keys = ON`. Opened once at startup (`src/main/storage/profile.ts`) and closed as
  the last shutdown step.
- **Migrations:**
  - `src/main/storage/migrations/NNN_name.sql`, imported as strings (Vite `?raw`) and
    listed in `migrations/index.ts`; a test checks the list matches the files.
  - Each one runs in its own `BEGIN IMMEDIATE` transaction together with its
    `PRAGMA user_version` bump (SQLite makes the bump transactional), and
    `PRAGMA foreign_key_check` must be clean before it commits.
  - Migrations run with `foreign_keys` off, so a table rebuild cannot cascade-delete rows;
    enforcement is switched on afterwards. A migration may not contain its own
    `BEGIN`/`COMMIT`/`ROLLBACK`; the runner rejects it.
  - Migrations only move forward and are never edited once released. Unit tests upgrade a
    database seeded with data from **every** prior version and compare it with a fresh one.
- **Failures at open (D-018):**
  - If SQLite reports corruption while opening, migrating, loading settings or pruning
    favicons (these startup reads cover the header and most tables), the file is renamed
    with its `-wal`, `-shm` and `-journal` files to `dainamo.db.corrupt-<timestamp>`. A fresh
    profile is then created and the error logged. The user is not told yet. There is no
    `PRAGMA quick_check` at startup (its cost grows with the profile), so corruption in
    pages those reads don't touch surfaces later as failed queries.
  - A profile from a newer version (`user_version` above the newest migration) is
    detected before anything is written and left byte-for-byte untouched. The app explains
    this in a dialog and quits.
- **Settings:**
  - `src/shared/settings/schema.ts` defines every key with a zod schema and a default.
  - One row per key (`key → JSON`), so each key is validated on its own when read. A
    corrupt or invalid value falls back to its default, and a warning naming the key (not
    the value) is logged; other keys are unaffected. Unknown keys are ignored.
  - Writes are validated and rejected (`InvalidSettingError`) without storing anything.
  - `SettingsService` (`src/main/services/settings.ts`) loads them once and serves them
    synchronously, with change listeners. The settings page uses the general `settings:*`
    channels (M7, see "Settings page"); the new-tab page only its three toggles (M6).
- **Favicon store** (`favicon-store.ts`):
  - `favicon_images` holds icon bytes by icon URL (inline `data:` icons by SHA-256), and
    `favicon_pages` holds the icon each page last used. Pages are keyed by http(s) URL
    without credentials or fragment.
  - Internal pages read icons from `/_favicon?url=<page URL>` on their own host
    (`dainamo://history/_favicon?…`). Same-origin is required because internal responses
    send `Cross-Origin-Resource-Policy: same-origin`; this replaces the
    `dainamo://favicon/…` host sketched in the plan (D-019).
  - **Bounds:** at most 5,000 linked pages and 32 MB of icons, most recently used first.
    They are enforced at startup and after every 4 MB written. Relinking a page deletes its
    previous icon once nothing uses it.
  - **Write budget:** across all tabs, at most 30 writes / 2 MB a minute. A page can change
    its icon as fast as it likes; every icon is shown, but beyond the budget none are
    stored. An identical inline icon is never rewritten.
  - The page map is browsing history, including query strings, so deleting history clears
    the links of the pages that left it (bookmarked pages keep theirs). See "History and
    bookmarks".
- **Ids that pages act on** (visits, bookmarks) are `AUTOINCREMENT`, so a deleted id is
  never reused and a stale list cannot delete a newer row.
- **Repositories** expose `Promise`-returning interfaces even though the current
  implementation is synchronous; SQLite errors reject the promise rather than throw. Phase 5 workloads (FTS, embeddings) can then move into a
  `utilityProcess` or worker without changing callers.
- **Phase 1 tables:**

  | Table                              | Contents                                                                                                                                             |
  | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `settings`                         | key → JSON, validated by the shared settings schema (M4)                                                                                             |
  | `history_visits` + `history_urls`  | visit log (`url_id`, `visited_at`, indexed; `typed`, D2) and per-URL title, visit count and last visit (M5); typed count and match key (indexed, D2) |
  | `bookmarks`                        | `parent_id` (folders: rows without a URL), `url` (indexed), title, position (M5); `root` marks the two root folders, folder index (008, D-053)       |
  | `shortcuts`                        | new-tab shortcuts: url, title, position (M6); defaults inserted by the migration                                                                     |
  | `favicon_images` + `favicon_pages` | icon bytes by icon URL, and each page's icon (M4); served same-origin as `/_favicon?url=…` on each internal host                                     |
  | `session_tabs`                     | per-window ordered tabs: active flag, title, entries (JSON URL + title) and current index (M8); pinned flag (008, D-055)                             |
  | `session_windows`                  | per-window placement: window ordinal, normal bounds, state (`normal`, `maximized`, `fullscreen`) (009, D-063)                                        |
  | `downloads`                        | download history: URL, file name, stored path, sizes, state, start/end times (indexed) (M8)                                                          |
  | `site_permissions`                 | remembered permission answers: origin, permission, allow/block, updated (indexed) (M9)                                                               |

- **Secrets** (Phase 2 API keys): encrypted with `safeStorage` and stored as ciphertext. On
  Linux, if `safeStorage.getSelectedStorageBackend()` returns `basic_text`, the app refuses
  to store secrets and explains why rather than silently storing them weakly.

## AI infrastructure

`src/core/ai/types.ts` (M9) defines provider-agnostic types:

- `ModelProvider`: `id`, `displayName`, `location` (local or remote), `listModels()`,
  `capabilities(model)`, and `chat(request, { signal }) → AsyncIterable<ChatEvent>`
- `ChatMessage` (system, user, assistant with tool calls, tool results) with content parts;
  page text enters as an `untrusted-text` part carrying its source, never as instructions
- `ChatEvent`: text deltas, tool calls, usage, `done` with a reason, errors with a code
- `ModelCapabilities`: streaming, tools, vision, context window, max output tokens

`AbortSignal` handles cancellation throughout.

### Model connections (P2-1)

Providers run in the main process, never in a renderer, so API keys never reach one
(D-110 to D-114):

- **Pure parts** (`src/core/ai`, Electron-free):
  - `stream-parsers.ts`: bounded, incremental line, SSE and NDJSON parsers.
  - `chat-stream.ts`: `orderedChatEvents` enforces the `ChatEvent` order contract;
    `ModelProviderError` carries a code and a user-safe message.
  - `untrusted-text.ts`: `prepareConversation` merges system messages and frames
    `untrusted-text` parts with a per-request boundary, for every adapter (D-113).
- **Shared** (`src/shared/ai-providers.ts`): the kinds and their presets, `checkEndpoint`
  (the https/loopback/confirmed-LAN policy, D-112), and key and name checks.
- **Main** (`src/main/ai`):
  - `adapters/`: one adapter per wire format (D-111). Ollama native; OpenAI-compatible
    (LM Studio, llama.cpp, generic, OpenAI); Anthropic Messages; Gemini.
  - `provider-http.ts`: requests with timeouts, size limits, cancellation and user-safe
    errors.
  - `provider-store.ts`: configurations from the profile and keys through the password
    manager's cipher, bound to their origin.
  - `model-registry.ts`: the `ModelRegistry` seam (D-110), one adapter per provider with a
    lifetime signal and a memory (model limits, capabilities) renewed only on connection
    changes; the default model is the user's choice or none, never a fallback.
  - `model-listing.ts`: the browser UI's model list, coalesced, kept 60 s per provider
    connection unless refreshed, 10 s per provider.
  - `plain-http-guard.ts`: resolves host names before plain-http requests and refuses
    public addresses.
  - `setup.ts`: wiring, with the `dainamo-ai-providers` in-memory partition as the
    transport.
  - IPC handlers in `ipc/handlers/ai.ts`.
- **Storage:** migration 013. `ai_providers` holds id, kind, name, base URL, enabled,
  allow-private-http, default model, `is_default` (exactly one provider holds a default
  model; choosing one clears the others), position and times.
  `ai_provider_keys` holds the encrypted key, the origin it is bound to and its hint.
- **IPC:**
  - `ai:*` for `internal:settings`: get, add, update and remove providers, set and clear a
    key (write-only), list models (Test connection), set the default model.
    `ai:providers-changed` pushes the snapshot to settings pages.
  - For the browser UI, read-only: `ai:list-available-models` (the enabled providers'
    models, local/remote, the default; no keys or addresses; `refresh` to bypass the 60 s
    reuse) and `ai:models-changed`, sent only when the model list can have changed (not on
    renames). Listeners must not re-list automatically, only when the user opens the
    picker.
- **UI:** Settings → AI (`renderer/internal/settings/AiSection.tsx` and `ai/`):
  - the default model;
  - providers with This device / Local network / Remote badges, an on/off switch, and an
    add form with presets per kind;
  - per provider: address editing (plain http on the LAN only after a confirmation), a
    write-only key field showing "ends in …", Test connection with its result, the model
    list to pick the default from, and removal;
  - where data goes, in words.

The AI sidebar (M9, `AiSidebar.tsx`) is a panel on the right of the browser UI. It is
toggled by the toolbar button, Cmd/Ctrl+Shift+. and the new-tab page's Ask AI, and resized
by dragging (or the arrow keys on) its left edge, between 280 and 560 px and at most half the
window (clamped in `layout/sidebar-width.ts`, so the drag, the arrow keys and
`aria-valuenow` agree; the saved width comes back when the window is wide enough again). Its
open state and width are the settings `aiSidebar.open` and `aiSidebar.width`, global to all
windows, served to the UI by `sidebar:*` channels; main sends `sidebar:state-changed` when
they change. Its width is part of the right layout inset.

### Chat (P2-2)

The sidebar holds a streaming chat (D-115 to D-119) over the models of Settings → AI
(P2-1). The whole path, from a provider the user adds to an answer in the sidebar:

```
Settings → AI (dainamo://settings/ai)
  ai:add-provider / ai:set-key /     →  provider store (profile, keys via safeStorage, D-112)
  ai:set-default-model                    → ModelRegistry (one adapter per enabled provider,
                                            the user's default or null, D-110)
                                          → onChange: ai:models-changed to browser UIs,
                                            ChatService → every session re-checks its model
browser UI picker opened             →  chat:list-models → ModelCatalog → ModelListing
                                          (P2-1's: shared calls, 60 s per provider, 10 s each)
```

Then, for each message:

```
browser UI (ChatPanel)          main (src/main/ai/chat)                 provider adapter
  chat:send {conversationId,  →  ChatService.owned(uiId, id)
             text}               ChatSession.send → buildChatRequest  →  chat(request, {signal})
                                                                     ←  text-delta / done / error
  chat:delta {offset, text}   ←  DeltaCoalescer (first at once, ≤ 1 per 50 ms)
  chat:state-changed snapshot ←  every status change (sent, ended, stopped, new chat)
  chat:stop / Esc             →  abort the signal; the answer ends "stopped"
```

- `ChatService` (`chat-service.ts`) keeps one `ChatSession` per browser window, keyed by the
  browser UI's webContents id, creates it on first use and disposes it when the window
  closes. It holds the app-wide stream gate (at most 4 answers at once), the
  `ModelCatalog` and the registry subscription: when connections, enabled providers or the
  default change (not on a rename, D-110), every session re-checks its model, and an answer
  whose provider was removed ends with its own error. Nothing is listed again then.
- `ModelCatalog` (`model-catalog.ts`) lists through P2-1's `ModelListing` (whose cache is
  the only one) when the picker opens, and remembers only the last answer: to name models,
  and to accept only a model the user was shown, or the default (D-118).
- `ChatSession` (`chat-session.ts`) is the state machine: messages, the streaming answer,
  bounds and timeouts (D-116), and one `finish` path for every ending (complete, stopped,
  error, timeout, truncated). `chat-request.ts` turns the conversation into a `ChatRequest`
  (system prompt, alternating roles, `untrusted-text` context parts first: P2-3's page text, D-124).
- `setup.ts` wires the service to IPC (`ipc/handlers/chat.ts`), opening links and Settings →
  AI in the window's tab manager and copying through Electron's clipboard (the browser UI
  has no clipboard permission).
- The renderer mirrors the snapshot in `state/chat.ts` and appends deltas with
  `applyDelta` (`state/chat-deltas.ts`), re-reading the snapshot when an offset does not
  line up. Model output is rendered by `ui/markdown/Markdown.tsx` from the tree
  `shared/markdown/parse.ts` builds (D-117); while an answer streams it is re-parsed at
  most every 150 ms (`use-streaming-source.ts`), and exactly once it ends.
- **Ask AI from the new-tab page (P2-4, D-125, D-129):** `setup.ts` also registers
  `ipc/handlers/new-tab-ai.ts`. `newtab:ask-ai {text, expected}` is allowed for
  `dainamo://newtab` only; main then finds the sender's tab (`tabForContents`), checks from
  its own state that the tab shows the new-tab page, is its window's active tab and that the
  window is focused, that `expected` (the model the page showed) is the model the window's
  chat would use now (else `model-changed`, nothing sent) and that the window did not ask in
  the last second (else `too-soon`). It then calls `ChatSession.send` on that window's
  session, opens the sidebar (the app-wide `aiSidebar.open` setting; a private window opens
  its own sidebar only, through `chat:focus-input {open}`, D-128), focuses the window's
  browser UI and emits `chat:focus-input`. When the outcome is not `sent` (`no-model`,
  `busy`, `full`), the event carries the question as `draft`, which the browser UI puts in
  the chat input (after any text there). Every answer carries the window's current status.
  `newtab:get-ai-status` returns the window's session's model and whether providers exist,
  from memory (D-126).

  ```
  dainamo://newtab                 main                                   browser UI
    newtab:ask-ai             →  router: surface is internal:newtab
      {text, expected}           placeOfTab(sender): its window, active, focused, newtab
                                 expected = window's model?  else model-changed
                                 not within 1 s?             else too-soon
                                 ChatSession.send(text) on that window ──→ chat:state-changed
                                 regular: aiSidebar.open = true         ──→ sidebar:state-changed
                                 ui.focus(); chat:focus-input           ──→ input focused
                                   {draft? (not sent), open? (private)}    (draft appended)
    ← {outcome, status}
  ```

- `src/main/index.ts` passes the chat P2-1's registry and listing (`setupAi`), set up
  first so the chat is disposed before them at quit. Unpackaged e2e runs may swap in fake
  providers and an uncached fake listing instead (D-119). The adapters frame untrusted
  context parts (D-113) and enforce the provider-side bounds (D-112); the chat's own
  bounds (D-116) apply on top.

### Saved conversations (P3-1)

Regular windows' chats are kept in the profile (D-135 to D-139); private windows' stay in
memory (D-115).

```
ChatSession (regular window)      ChatService                  ConversationStore      SQLite (015)
  onChange (any state change) →   schedule(window)          →  ≤ 1 write/s per chat →  ai_conversations
  New chat / open / close /   →   onReplace(record) ────────→  write now (stopped)  →  ai_messages
    quit: stop the answer
browser UI ConversationList
  chat:list-conversations     →   conversations(uiId, q, after) → flush, list (50, keyset)
  chat:open-conversation      →   open: move from another window (busy if it answers there),
                                  load (skip bad rows) → session.restore
  chat:rename / chat:delete   →   rename (cleaned) / remove → reset windows showing it
Settings → AI, Clear browsing data → ai:count / ai:delete-all / clearConversations(since)
```

- `conversation-record.ts` is the session's plain record of a conversation (messages with
  their page records and model); `ChatSession.record()` writes a streaming answer as a marker
  without text, `restore()` loads one back (no D-122 "already sent" records, so remote
  providers ask again), and `title`/`rename()` hold its title (first question, D-137).
- `conversation-format.ts` encodes a message as role, text and versioned JSON `data`
  (attachments are a list, the seam for P3-2/P3-3) and decodes it with a strict zod schema,
  naming the problem of a row it refuses (D-136).
- `conversation-store.ts` batches writes (1 s), diffs against fingerprints of what it last
  wrote, keeps tombstones of deleted ids, caps the count at 500 (never evicting one open in a
  window), and loads within CHAT_LIMITS. It never sees a private window: `ChatService` gives
  their sessions no history (`isPrivate ? undefined : deps.history`).
- `storage/ai-conversation-repository.ts` runs the SQL: upsert/delete per write in one
  transaction, a bounded `LIKE` search over titles and message text (D-138), and deletes under
  `scrubbing()` (D-139). `ipc/handlers/conversations.ts` maps the service's refusals
  (`not-a-window`, `private`, `not-saving`) to `forbidden` and unknown ids to
  `invalid-request`.
- The setting `ai.saveConversations` gates it: off, sessions report `saved: false`, nothing is
  scheduled, and the list answers `{saving: false}`. Turning it off writes each chat as it is
  (`record(true)`: a streaming answer as stopped). A chat that gains a message while it is off
  is held (`SavingState` in `chat-service.ts`) and never saved until New chat or opening
  another one; each `WindowChat` records whether its window is private when it is created. `chat:conversations-changed` tells
  regular windows to re-read an open list.
- Renderer: `AiSidebar.tsx` toggles between the chat and `chat/ConversationList.tsx` (search,
  paging, rename, delete with a confirmation; arrow keys move between items); Settings →
  AI has `settings/ai/ConversationsCard.tsx`; the Clear browsing data dialog has the "AI
  conversations" kind.

### Page awareness (P2-3)

The sidebar can attach the active tab's page to a message, summarize it, and act on a
selection from the page's context menu (D-120 to D-124). Main does the reading; the browser
UI only sends intents and renders the snapshot's `attachments` and `confirmation`.

```
sidebar button                    main                                         tab
  chat:attach-page {conv}     →  PageActions.attach(uiId)
  chat:summarize-page {conv}  →    readableTab(window's active tab)  ──run──→ isolated world
                                   readPageText: support check, 5 s,          1120 (fixed
                                   validate, clean, ≤ 60,000 chars       ←──  script, top
                                   ChatSession.attach → snapshot.attachments  frame only)
page context menu item       →  PageActions.fromMenu(uiId, contentsId, request)
  (main's menu, same document)    selection: params.selectionText ≤ 10,000
  chat:send {…, attachmentIds} → ChatSession.dispatch: current? (tab, webContents,
                                   document, URL) · consent? (remote, D-122)
  chat:confirm-send / cancel  →    → "needs-confirmation" card, or the request with an
                                     untrusted-text part per attachment (D-113 framing)
```

- `src/main/ai/page/`: `page-text-script.ts` (the reader, world 1120),
  `page-text.ts` (support check, answer validation, bounds, staleness), `page-reader.ts`
  (runs it with a timeout and re-checks the page), `tab-page.ts` (a `Tab` as a
  `ReadableTab`), `page-actions.ts` (attach, summarize, the menu actions, the
  `siteAllowed` hook), `page-consent.ts` (the confirmation rule and the per-provider store
  over `ai_page_consents`, migration 014), `ui-language.ts` (the "Translate to" language).
- `ChatSession` keeps the composer's attachments (since P3-2 several: see below) and one
  pending confirmation. A send names the attachments it shows (`attachmentIds`); the
  session refuses the send if one is not current or not attached (`page-changed`). Sent attachments stay on their user message as context parts
  and in the message's display summary (a selection's text too); the session records which
  remote destinations (provider id, endpoint origin from `PageAccess.originOf`, location)
  already received each, so switching to another remote provider, or re-pointing one, asks
  again. A pending confirmation is bound to its destination and re-checked when answered.
- `setupAi` prunes stored "Don't ask again" choices (`PageConsentStore.retain`) whenever
  the registry changes, so a moved or removed provider asks again.
- `ChatService.pagesChanged(uiId)` runs whenever the window publishes its tabs
  (`MainWindowDeps.onTabsPublished`), so a chip shows it went stale at once.
- The page context menu gets an `ai` context only on http(s) pages without an error or a
  crash (`context-menu.ts`); its actions go through `MainWindowDeps.pageAi` to
  `PageActions.fromMenu`, which opens the sidebar (`aiSidebar.open`), focuses it when the
  user must act, and reports other outcomes with `chat:notice`.
- Settings → AI shows a remote provider's stored choice with "Ask again"
  (`ai:ask-before-page-text`; `ProviderView.pageTextWithoutAsking`).

### Tab organization (P3-4)

The tab strip's menu asks the default model to group the window's ungrouped tabs; a panel
previews the groups and Apply makes them (D-150 to D-154). Main owns the request, the
proposal and the apply; the browser UI renders the panel state and sends intents.

```
tab strip menu (native)            main (TabOrganizer, per window)                model
  "Organize Tabs with AI…"     →  organize(uiId): offeredTabs (numbers 1..N bound
                                    to tab id + webContents id)
                                   remote and not consented? → panel "confirm"
  tab-organizer:start {id,     →  begin: buildOrganizeRequest (untrusted-text   ──→ stream
    remember}                       list, D-113)                                ←──  JSON
                                   parseProposal → panel "proposal" | "error"
  tab-organizer:apply {id,     →  edits ⊆ proposal? re-check each bound tab →
    groups[{index,name,tabs}]}      TabManager.createGroup per group → "applied" | idle
  tab-organizer:cancel {id}    →  stop the request, close the panel
          ←  tab-organizer:state-changed (to the window's browser UI)
```

- `src/main/ai/tab-organizer/`: `organize-request.ts` (which tabs, numbering, title and
  address cleaning, the request), `proposal-parser.ts` (lenient extraction, zod schema,
  dropping unknown or repeated numbers, name and colour cleaning), `tab-organizer.ts` (panel
  states, consent, timeouts, run limit, apply), `window-tabs.ts` (a window's `TabManager` as
  an `OrganizerWindow`), `setup.ts` (wiring and state events).
- `ipc/handlers/tab-organizer.ts`: browser UI only; checks the sender is a window,
  focus for start and apply, one start and one apply per window per second.
- The menu item is built in `context-menu-items.ts` (`organize-tabs`) and enabled from
  `organizableCount`; `main-window.ts` passes the click to `TabOrganizer.organize`.
- Consent reuses `page-consent.ts` over a second table, `ai_tab_list_consents` (migration
  016), through `createAiTabListConsentRepository`; `ai/setup.ts` prunes both stores when
  providers change. Settings → AI shows it on remote providers' cards
  (`tabListsWithoutAsking`, `ai:ask-before-tab-lists`).
- Renderer: `state/tab-organizer.ts` (store and intents) and
  `components/organizer/TabOrganizerPanel.tsx`, a bar above the content area like the shield
  panel, since native views paint over DOM popovers.

### Several tabs and the tab list (P3-2)

The sidebar can attach several of the window's tabs and a list of its tabs to one message
(D-140 to D-144). Main still does every read; the browser UI sends tab ids it was shown.

```
composer                               main (PageActions, per window uiId)
  "Add tabs" → chat:list-tabs      →  listTabs: windowTabs(uiId) → title, host, refusal,
                                        unloaded, attached (no page read)
  TabPicker → chat:attach-tabs     →  attachTabs: busy guard per window; ids resolved in
    {conv, tabIds ≤ 8, load: 1 id}      windowTabs(uiId) only (else missing); unloaded →
                                        unloaded, or loadTab (loadInBackground + ≤ 15 s);
                                        readPageText per tab in parallel; same conversation?
                                        canAttachPage? → ChatSession.attach
  "My open tabs" → chat:attach-tab-list → buildTabList(windowTabs) → attachTabList
  chat:send {…, attachmentIds}     →  dispatch: all current · caps = shareBudget(sent) ·
                                        asks per kind (page-text, tab-list) → one card
```

- `src/shared/tab-list.ts` holds the tab list rules (listable schemes, cleaned titles that
  never show the address, host-and-path addresses, bounds, the line format); `src/shared/
page-context.ts` holds `MAX_PAGES_PER_MESSAGE`, `MAX_MESSAGE_PAGE_TEXT` and `shareBudget`.
- `ChatSession` holds a list of attachments: pages and selections (`PageAttachment`, bound to
  their tab) and at most one tab list (`TabListAttachment`, always current). Attaching a
  tab's page again replaces its chip; `canAttachPage` enforces the page limit. The snapshot's
  `attachments` show each page's text cut to its share of the budget over all of them (what
  the composer sends; while a card waits, over the send it holds), and `dispatch` computes
  the shares over exactly the attachments it sends. `PageAccess.consented`/`remember` take
  the `ConsentKind`; the confirmation card (`ChatConfirmation`) carries `pages`, `tabs`,
  `earlier` (the kinds earlier messages add) and `asks`, and confirming with "Don't ask
  again" remembers each asked kind. A card whose send carries earlier content is always
  `several`, so it lists everything.
  Removing an attachment drops a pending send card.
- `setup.ts` routes `remember`/`consented` by kind: page text to `PageConsentStore`
  (`ai_page_consents`), tab lists to P3-4's `tabListConsent` (`ai_tab_list_consents`, the
  same store tab organization uses).
- `organize-request.ts` (P3-4) re-exports its title and address rules from
  `@shared/tab-list`, so tab organization and "My open tabs" send the same lines.
- `index.ts` supplies `windowTabs` (from the window's `TabManager`), `tabById` (bound to the
  window) and `loadTab` (`TabManager.loadInBackground` + `nextLoadEnd` in `tab-page.ts`).
- Stored messages are format version 2 (`conversation-format.ts`), adding `tab-list`
  attachments and still reading version 1 (D-144).
- Renderer: `chat/TabPicker.tsx` (checkboxes, "Load and attach", per-tab notices),
  `chat/TabListChip.tsx`, the chips list in `ChatComposer.tsx`, the item list in
  `PageConfirmation.tsx`, and `SentTabList` in `ChatMessage.tsx`; the store keeps the
  picker's state (`picker`).

### Research across pages (P3-3)

One question across 2 to 8 attached pages, answered with numbered citations (D-145 to
D-149). It runs in the window's `ChatSession`, as a variant of a send:

```
composer (Research toggle)              main (ChatSession of the window)
  snapshot.research {pages, requests,   ←  planResearch(chip lengths, model location)
    perPage, blocked}                       (shown as the plan line)
  chat:research {conv, text, ids}   →  dispatch: pages only, all current · bindings
                                        (tab, contents, document, url) · card once for
                                        all requests (remote) · start(run)
                                        one request:  buildResearchRequest → stream
                                        per page:     runResearchSteps (≤ 2 in flight)
                                                        buildStepRequest(one page) → notes
                                                      buildFinalRequest(notes) → stream
                                        finish: resolveCitations(answer, text sent) →
                                          citations, invalid, quotes → snapshot + record
  click [n] → chat:open-citation    →  citation(messageId, n): binding current in this
    {conv, messageId, n}                  window? → activate tab : moved-on {title, host}
  "Open in new tab" → chat:open-source → sourceUrl → safeChatLinkUrl → new tab
```

- `src/shared/research.ts`: limits, budgets, timeouts, and the marker scanner
  (`scanCitations`, `citationInlines`, `citationMarkers`) that main and the renderer share,
  over the same parsed Markdown tree (`src/shared/markdown/parse.ts`).
- `src/main/ai/research/`: `research-plan.ts` (one request or one per page),
  `research-request.ts` (prompts and request builders), `research-steps.ts` (`collectAnswer`
  with its own timeouts and abort, `runResearchSteps` as a bounded worker pool) and
  `citations.ts` (resolution and quote checks).
- `ChatSession` keeps a run's research state on its entry (sources with their bindings and
  the text sent, progress) and stops a run whose destination changes (`modelsChanged`). A
  research run holds one stream-gate slot, but its per-page steps may have up to 2 requests
  in flight, so `CHAT_LIMITS.maxConcurrentStreams` (4) bounds concurrent chats and runs, not
  open provider connections (at most 2 per run). `failureOfThrown` moved to
  `chat-failures.ts`.
- Stored messages are format version 3 (`conversation-format.ts`), adding the answer's
  `research` record and still reading versions 1 and 2 (D-149). Bindings are not stored.
- `setup.ts` gives the handlers `switchTab` (the window's `TabManager.has`/`activate`);
  `index.ts` passes the e2e-only `DAINAMO_E2E_RESEARCH_BUDGET` (`testResearchBudget`).
- Renderer: the toggle and plan line in `ChatComposer.tsx`, the request count in
  `PageConfirmation.tsx`, progress in `ChatMessage.tsx`, citations through `Markdown`'s
  `citations` prop, and `ResearchSources.tsx` (sources list, notices, "Open in new tab");
  the store keeps `researchMode` and the moved-on notice.

### LLM Hub (P2-5)

[LLM Hub](https://github.com/William-Kruta/LLMHub) is a local app that runs llama.cpp
servers. Dainamo talks to its HTTP API only and never starts a process itself (D-130 to
D-134):

```
Settings → AI / sidebar picker        main                                   LLM Hub
  (card open, picker open)
  ai:hub-status {id}             →  HubService.status: shared, reused 1 s  →  GET /api/configs
  ai:hub-status-all                   (enabled hubs only for the picker)
  ai:hub-control {id, configId,  →  start/restart, or stop while streaming:
    action, confirmation: null}       ← needs-confirmation {token, streaming}
  (the UI asks the user)              token: this sender, hub, config,
  ai:hub-control {…, confirmation →    action; 60 s; once · 1 per config  →  POST …/{id}/start
    : token}                          per 3 s, 1 start per hub address        |stop|restart
                                    start/restart → wait: every 2 s, ≤ 3 min →  GET /api/configs/{id}
  ai:hub-changed {providerId,    ←  each step and the end of the wait,
    config}                         and every control result
  ai:hub-cancel-wait             →  ends the wait (the hub keeps loading)
chat:send (a hub model)          →  ChatSession → LlmHubProvider.chat       →  POST …/{id}/v1/chat/
                                    (P2-1's OpenAI stream, no model field,      completions (the
                                    include_usage; on 502/503/404 reads the     hub's proxy)
                                    config to say "isn't running"/"loading")
```

- **A provider kind** (`llmhub` in `src/shared/ai-providers.ts`, preset
  `http://127.0.0.1:8005`, no key). It goes through P2-1 unchanged: the store, the endpoint
  policy (loopback, or the LAN after the plain-http confirmation and the resolution check),
  the registry, the coalesced 60 s listing and the providers' partition. Its models are the
  hub's configs (id: the config id, name: the config name). Each config also has its own
  place (`ModelProvider.modelPlace`, kept in the adapter's memory): where the hub's proxy
  forwards it (the config's `host`), local or remote. `src/main/ai/model-place.ts`
  (`modelPlaceOf`) combines it with the provider's location for the listing, the chat's
  `ModelCatalog.describe` (picker, sidebar, new-tab destination) and the page text
  destination (`ChatSession`, whose key includes the host); `setupAi`'s
  `onModelPlacesChanged` makes every chat re-check its model when a place changes.
- **`src/shared/llm-hub.ts`**: the states Dainamo shows (`ready`, `loading`, `unreachable`,
  `stopped`, `failed`), the config id pattern (it goes into URL paths), bounds, the cleaning
  of names and reasons (bidi and zero-width characters removed, file paths replaced by
  "…", D-131), a config host's location, the wait's interval and limit, the status UIs'
  refresh rule (`hubRefreshStep`) and the confirmation texts.
- **`src/main/ai/llmhub/`**:
  - `hub-api.ts` parses the hub's `ServerStatus` objects with zod, reading only the
    config's id, name and host, `running`, `health`, the failure summary and the exit code,
    and maps them to a state (a stop by SIGTERM is `stopped`; SIGKILL, or any other exit with
    a summary, `failed`). At most 200 configs, from at most 800 entries looked at.
  - `llmhub-adapter.ts`, the `ModelProvider` (made by `createAdapter` for the `llmhub`
    wire) plus `hub`: `configs`, `config` and `control`, on P2-1's transport
    (`provider-http.ts`). Chat reuses `streamOpenAiChat` from the OpenAI-compatible adapter
    with the hub's dialect.
  - `hub-service.ts`, the status reads, the controls (confirmation tokens, rate limits, a
    SIGKILL after Dainamo's own stop shown as `stopped`) and the waits, ended by the provider
    changing or the app quitting; `setup.ts` registers `ipc/handlers/llm-hub.ts` after the
    chat (it asks `ChatService.isStreamingFrom` before a stop) and is disposed first.
- **Renderers:** Settings' provider card shows `HubSection` instead of Test connection for
  a hub: every config with its state, Start, Stop and Restart with inline confirmations,
  a "Remote" mark, and the default-model radio. It reads states while mounted, and the
  browser UI's `state/hub.ts` when the picker opens; both re-read through
  `ui/hooks/use-hub-refresh.ts` (every 4 s while focused and visible, about 5 minutes at
  most; events otherwise); `ModelPicker` shows them, offers to
  start a stopped model when chosen and has Restart and Stop for the chosen one, and
  `HubModelStatus` under the input shows a chosen model that is loading or not running.

## Browser automation (seams only in Phase 1)

Agents will reach the browser **only** through a typed tool layer, for example
`page.readText`, `page.accessibilityTree`, `page.screenshot`, `tab.open`, `input.click`.
That layer runs in main and checks every call against a permission policy. Low-level access
uses each tab's `webContents.debugger` (Chrome DevTools Protocol attached in-process).
**No remote debugging port is ever opened.** Page content is untrusted data and never
becomes instructions. Sensitive actions need explicit user approval (see
[security.md](security.md)).

## Packaging (M10)

- **Tool:** electron-builder with one TypeScript config, `electron-builder.config.ts`
  (D-035). `npm run dist*` builds `out/`, then `scripts/dist.ts` runs electron-builder
  (forwarding extra arguments) and `scripts/verify-package.ts`. Targets: macOS dmg + zip
  (host architecture), Windows NSIS (x64), Linux deb only (no AppImage, D-036). Only macOS
  arm64 has been built and run; arm64 and x64 debs were built on macOS and inspected, not
  run.
- **Contents:** `app.asar` holds `out/**` without source maps and `package.json`: every
  library, `zod` included, is bundled by Vite and listed in `devDependencies`, so no
  `node_modules` ship (D-036; `scripts/verify-build.ts` checks the main bundle imports only
  `electron` and Node built-ins, and that the import sandbox's bundle,
  `out/main/chunks/import-sandbox-<hash>.js`, is the only chunk and imports nothing and
  uses no Node names; D-087; the filter list parser's bundle,
  `out/main/chunks/filter-parser-<hash>.js`, is the other allowed chunk under the same
  rules, and `out/main/adblock/engine.bin` must decode, hold the bundled lists' versions
  and block a known ad script; D-095). The
  main process, preloads and renderer files all load from inside the archive:
  `buildPaths` resolves from `import.meta.dirname`, and the `dainamo://` handler reads
  renderer files with `fs.readFile`, which Electron serves from asar. Migrations are
  inlined into `out/main/index.js` (`?raw`), and the LICENSE text into the internal pages'
  bundle. `asarUnpack` covers `node_modules/sqlite-vec*/**` for Phase 5's loadable library
  (no such dependency yet). `npmRebuild` is off: there are no native addons.
- **Fuses** are flipped in `afterPack` with the project's `@electron/fuses` (strict), before
  any signing; on macOS the bundle is then ad-hoc re-signed. See
  [security.md, "Packaged builds"](security.md#packaged-builds).
- **Identity:** the app id `com.dainamolabs.browser` (an unconfirmed placeholder) is
  `APP_ID` in `src/shared/project.ts`, used by the builder config and, in packaged Windows
  builds, by `app.setAppUserModelId`.
- **Signing:** unsigned by default (`mac.identity: null`, `win.signExecutable: false`);
  `DAINAMO_SIGN=1` enables
  electron-builder's normal signing and notarization (see
  [development.md](development.md#signing-and-notarization-prepared-not-exercised)).
- **Packaged-only behavior:** refuses to start with a sandbox-disabling switch
  (`src/main/security/sandbox-guard.ts`, the first thing `index.ts` runs; D-036), no
  Develop menu, `ELECTRON_RENDERER_URL` ignored. The browser UI logs `browser UI loaded`
  once its document has loaded (read by the packaged smoke test). With
  `--dainamo-check-import-process` and `DAINAMO_SMOKE_IMPORT_CHECK=1` (both required), the
  app runs one tiny import through the import sandbox at startup (a bookmark file and a
  Firefox database whose visit is only in its write-ahead log) and logs `import process
check passed`, then probes the sandbox's isolation and logs `import sandbox isolation
check passed` (the smoke test's proof that the sandbox's page, script and SQLite load
  from `app.asar`, parse, and reach nothing; D-089).

## Design system

- **Tokens** are CSS variables (`--surface-0…3`, `--border`, `--text`, `--text-muted`,
  `--accent`, …) consumed through Tailwind v4 `@theme`. Dark is the default; the light set
  is defined inside `@media (prefers-color-scheme: light)` in `ui/styles/theme.css`.
- **Theme** (D-059, `src/main/app/theme.ts`): main sets `nativeTheme.themeSource` from
  `appearance.theme`; every renderer (and web content) follows through
  `prefers-color-scheme`, live and from the first paint, with no IPC. Main repaints window
  backgrounds and (Windows/Linux) title-bar overlay colors on `nativeTheme` `updated`,
  with a private window's own surfaces (`PRIVATE_THEME_COLORS`, mirroring `chrome.css`).
  `THEME_COLORS` mirrors the frame and page surfaces; a unit test compares it with
  `theme.css`. Shadows and dialog backdrops are tokens (`shadow-overlay`, `bg-backdrop`).
- **Palette:** near-black and charcoal surfaces, hairline borders
  (`rgba(255,255,255,0.08)`), restrained shadows, and an orange accent sampled from the logo.
- **Typography:** the platform UI font (SF Pro, Segoe UI Variable, or the system sans on
  Linux), so the app feels native. No bundled web fonts.
- **Icons:** Lucide for all icons, at consistent stroke and size.
- **Motion:** short, purposeful transitions only (tab open/close, sidebar).
