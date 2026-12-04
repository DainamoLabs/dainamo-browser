# Phase 1 implementation plan

Goal: a stable, secure, good-looking browser foundation. Each milestone ends with a
validation step, and we don't start the next milestone until that step passes. In each
milestone's status line, record "done" only for work that is implemented and tested.

## Target versions (checked 2026-11-29)

| Package                         | Version    | Notes                                                               |
| ------------------------------- | ---------- | ------------------------------------------------------------------- |
| electron                        | 45.6.x     | Chromium 156, Node 24.23                                            |
| electron-vite                   | 6.x        |                                                                     |
| vite                            | 8.x        |                                                                     |
| react / react-dom               | 19.x       |                                                                     |
| typescript                      | **6.0.x**  | pinned, see D-001                                                   |
| tailwindcss + @tailwindcss/vite | 4.x        |                                                                     |
| zustand                         | 5.x        |                                                                     |
| lucide-react                    | latest     |                                                                     |
| zod                             | 4.x        |                                                                     |
| electron-builder                | 26.x       |                                                                     |
| @electron/fuses                 | latest     |                                                                     |
| vitest                          | 5.x        |                                                                     |
| @playwright/test                | 1.65.x     | uses `_electron`                                                    |
| eslint + typescript-eslint      | 10.x / 8.x |                                                                     |
| prettier                        | 3.x        |                                                                     |
| sqlite-vec                      | 0.1.9      | spiked only (D-004); not installed yet, `asarUnpack` prepared (M10) |

Package manager: **npm**.

## Milestones

### M0 — Repository bootstrap

- Set up `package.json`, the electron-vite config, strict TS configs (one per process),
  ESLint with an import-boundary rule (`core`/`shared` must not import `electron`),
  Prettier, Vitest and Tailwind v4.
- Create the folder structure from the [architecture](architecture.md).
- Move brand assets:
  - `Orange%20D-Shaped%20Turbine%20Emblem.png` → `resources/brand/dainamo-logo-source.png`
  - `mockups/` → `docs/design/mockups/`
- Trace a clean `resources/brand/dainamo-logo.svg` (drops the speckle artifacts in the
  PNG). Generate app icons from it.
- **Validate:** `npm run typecheck`, `lint`, `test` and `dev` all pass, and an empty window
  opens.

**Status: done (2026-11-29).** Verified results:

- `npm run check` passes: typecheck in 5 environments, lint, format check, 15 unit tests.
- `npm run test:e2e` passes 5 smoke tests:
  - the window opens with its UI loaded
  - the app uses the isolated profile directory
  - the browser UI is context-isolated, with no `require` or `process` and a frozen bridge
  - the OS reports renderer processes as sandboxed
  - the production CSP is present
- `secureWebPreferences()` is the single source of `webPreferences`, with unit tests
  showing callers cannot weaken it.
- `npm run dev` launches.
- Lint rules were checked against deliberate violations: `electron` imported in shared code
  or a renderer, `window` or `process` used in shared code, `dangerouslySetInnerHTML`,
  default exports, and an empty `catch` are all rejected.
- The logo was redrawn as a parametric SVG (`scripts/brand/generate-logo.py`, about 94%
  overlap with the source shape). Accent `#fc8f01` was sampled from the source.

Notes:

- Renderer bundles are not minified. They load from local disk, so this has negligible
  impact; revisit in M10.
- Only tested on macOS arm64.

### M1 — Window shell and security baseline

- BrowserWindow with platform title-bar handling (see the architecture doc).
- Browser UI renderer with design tokens.
- Global `web-contents-created` hardening.
- `dainamo://` privileged scheme. In dev it proxies to the Vite server. In prod it serves
  files with a CSP header.
- IPC contract, router, sender policy, and both preloads.
- Logger with redaction.
- Single-instance lock and orderly shutdown.
- **Validate:** unit tests for sender policy, schema rejection and scheme guards. Manual
  launch on macOS.

**Status: done (2026-11-29).** Verified results:

- **Checks:** `npm run check` passes (166 unit tests), and `npm run test:e2e` passes
  (16 tests: 4 smoke, 12 security).
- **Security e2e coverage:**
  - context isolation and the OS sandbox
  - the CSP header, with inline scripts and Trusted Types sinks both blocked
  - the browser UI cannot navigate or open windows
  - protocol zones are separated per session
  - path traversal is refused
  - the internal preload is present only on `dainamo:` pages
  - unregistered contents get `[forbidden]` over IPC
  - web content cannot navigate to `dainamo://` or `file://`
  - websites cannot embed `dainamo://` resources. A mutation test confirmed this test
    fails when the gate is disabled.
- **Dev mode:** the UI loads from Vite. Internal pages load through the proxy, with the HMR
  websocket connected and no CSP violations.
- **Window Controls Overlay** on macOS: the title-bar area starts at x = 88 px, clearing
  the traffic lights.
- **Independent security review** (sub-agent; no exploitable path found in the current
  code). Its latent and hardening findings were fixed:
  - the `dainamo://` request gate and dev proxy allowlist (D-013)
  - TLS client certificates declined
  - URL redaction gaps closed, and logs keep only origin and path
  - navigations without an initiator are treated as untrusted, and the guard fails closed
  - an explicit app menu, with DevTools only in development
  - `senderFrame` must be the sender's current `mainFrame`
  - Trusted Types required
  - `safeDialogs`
- **Bug found and fixed:** the app hung on quit when shutdown steps settled
  synchronously, because a re-entrant `app.quit()` is ignored during `will-quit`
  (`lifecycle.ts`).

Not verified: Windows and Linux title bars (no hosts available), and packaged-build
behavior (packaging arrives in M10).

### M2 — Tabs

- TabManager with one WebContentsView per tab. Attach and detach on switch. Inset-based
  layout.
- Create, switch and close tabs, and reorder by dragging.
- Title, favicon, loading spinner and progress.
- `render-process-gone` → crashed-tab panel.
- Popups open as tabs. State updates to the UI are coalesced.
- **Validate:** e2e tests for create, switch and close (including closing the last tab) and
  for a popup opening a tab. Resizing doesn't leave gaps. Profiling shows no leaked views
  or listeners after 50 open/close cycles.

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (255 unit tests), and `npm run test:e2e` passes (29
  tests: 4 smoke, 12 security, 13 tabs).
- **Tab e2e coverage:**
  - create, switch and close, including closing the last tab (the window closes) and pages
    calling `window.close()` in background and last tabs
  - reorder through `tabs.move`
  - only the active view is attached
  - after three window resizes, the view fills the content area with no gaps
  - `window.open` and `target=_blank` open tabs next to the opener, keep `window.opener`,
    and return to the opener on close
  - popup floods and self-replicating popup chains stay within budget
  - popup tabs get the secure webPreferences, even with a hostile features string, plus the
    internal preload
  - favicons are fetched without cookies or referrer
  - a crashed tab shows the crash panel and recovers on reload
  - 50 open/close cycles return to the baseline count of webContents, window listeners and
    child views. A mutation test confirmed the check fails when tabs are not disposed.
- **Visual check** on macOS: tab strip with favicons, title fade, internal-page mark, and
  narrow tabs with 25 open. Dev mode works with HMR.
- **Independent review (sub-agent).** Its findings were fixed and covered by tests:
  - a crash when a page closed its own tab
  - credentialed, SameSite-bypassing favicon requests
  - unbounded favicon buffering, a main-process out-of-memory risk
  - popup chains multiplying the rate limit
  - popups missing `safeDialogs` and the preload
  - transient favicon failures being cached
  - unbounded titles

Limitations:

- **No progress bar:** Electron exposes no load-progress event, so tabs show a spinner.
- **Popup rate limit:** it also applies to user modifier-clicks, because Electron reports no
  user gesture.
- **Drag to reorder** is verified through the `tabs.move` IPC call and the pure drop-index
  tests, not by an e2e pointer-drag test.
- **Windows and Linux** are not verified.
- **COOP severing `window.opener`** when an opener tab navigates to a `dainamo://` page is
  only reachable from M3 (address bar). An e2e test is planned there.

### M3 — Navigation and address bar

- Back, forward, reload, stop and hard reload.
- Address bar: shows the URL, selects all on focus, Esc reverts, shows a security
  indicator.
- `classifyInput` and search-engine presets (DuckDuckGo default; Google, Bing, Brave, and a
  custom template).
- Error panel for failed loads and TLS errors.
- External-protocol confirmation and a Chrome-compatible user agent.
- **Validate:** unit tests for the classifier, including edge cases (`localhost:3000`, IPv6,
  `foo.local`, `what is 2+2`). e2e tests navigate against a local fixture server, cover
  back and forward, and check that the failure panel appears.
- **Also validate (carried over from M2):** an e2e test that a popup loses its
  `window.opener` once its opener tab navigates to a `dainamo://` page (COOP).

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (358 unit tests), and `npm run test:e2e` passes (44
  tests: 4 smoke, 12 security, 13 tabs, 15 navigation; three consecutive green runs).
- **`classifyInput`** is covered by 50 unit cases, including `localhost:3000`, `[::1]:8080`,
  `foo.local`, `what is 2+2`, `1.5`, `user@example.com`, forced `?` searches and explicit
  schemes. Search-engine presets and custom templates are validated.
- **Navigation e2e coverage**, all against local fixture servers:
  - typing an address, link navigation, back and forward with button states
  - the address-bar hint ("Search DuckDuckGo"), and Escape reverting
  - typed `file:`, `javascript:` and `dainamo://ui` refused
  - internal pages opened from the address bar
  - Reload turning into Stop while loading
  - the error panel for refused connections, with the view detached and retry/back
  - certificate errors from a self-signed HTTPS fixture: no page content served, no proceed
    option
  - the error panel staying up when a navigation away never commits
  - a page that fails after rendering staying visible
  - the external-app prompt: deny, cooldown, ignored immediate click, then allow (with
    `shell.openExternal` stubbed)
  - `window.open('tel:')` denied
  - page-written popups showing `about:blank`
  - the Chrome UA in `navigator.userAgent` and the request header
  - a new tab focusing the address bar
  - **COOP carry-over from M2:** a popup loses `window.opener` once its opener navigates to
    `dainamo://settings`
- **Mutation-checked:** the clickjacking guard and the commit-based error clearing (each
  test fails when its fix is removed).
- **Visual check** on macOS: toolbar, "Not secure" chip, search hint, external-app bar and
  error panel. Dev mode works with HMR.
- **Independent review (sub-agent).** It found no way to bypass certificate errors, the
  scheme allowlist or the classifier. Fixed:
  - clickjacking of the external-app prompt
  - a padlock showing over a rejected certificate after a stopped navigation
  - iframe `window.open` external-scheme requests credited to the top-level origin
  - committed pages hidden by a late body error
  - TLS protocol errors described as certificate errors
  - long-host truncation hiding the registrable domain
  - `about:blank` popups looking like new tabs
  - lint boundaries tightened (all Node built-ins; shared/core and preload cross-imports)

Limitations:

- **No http:// fallback** for typed hosts (D-016).
- **The padlock is scheme-based.** Passive mixed content still shows a lock.
- **User-Agent Client Hints** report `Chromium` without a `Google Chrome` brand.
- **External apps:** `getApplicationNameForProtocol` and `openExternal` are verified on
  macOS only.
- **Windows and Linux** are not verified.

### M4 — Storage

- `node:sqlite` connection, migration runner, settings repository with a zod schema and
  defaults, and the favicon cache served via `dainamo://favicon/…`.
- **Validate:** migration tests on an in-memory DB, including an upgrade from each prior
  version. Settings round-trip tests. Corrupt or invalid setting values fall back to
  defaults, and that fallback is logged.

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (414 unit tests), and `npm run test:e2e` passes (50
  tests, including 6 new storage tests).
- **Migrations:**
  - unit tests on in-memory databases
  - an upgrade from every prior version (0 and 1), seeded with data, compared with a fresh
    schema
  - a failing migration rolls back its version bump
  - foreign key violations and transaction control in migrations are rejected
  - newer profiles are refused, byte-for-byte untouched
  - a test checks that the migration list matches the `.sql` files
- **Settings:**
  - Round-trip tests for every value kind.
  - Corrupt JSON, invalid values and unknown keys fall back per key, with a logged warning
    naming the key but not the value.
  - Prototype-pollution attempts are rejected, and served settings are frozen.
  - e2e: a setting written to the profile is used after a restart (the address bar searches
    Google); an invalid one falls back to DuckDuckGo and is logged.
- **Recovery (D-018):**
  - An unreadable file, or one corrupted behind a readable header, is moved aside and the
    browser starts (unit tests and e2e).
  - A newer profile shows a dialog and stays untouched (e2e).
- **Favicon store (D-019):**
  - e2e: an icon survives a restart without being fetched again.
  - e2e: it is served to internal pages at `/_favicon?url=…`, with a sandbox CSP, and 404s
    for unknown pages.
  - e2e: an `<img>` probe from a web page fails while the same probe from an internal page
    loads.
  - e2e: a page cycling inline icons as fast as it can leaves one stored icon. This test
    fails when the write budget and orphan deletion are removed (mutation-checked).
- **Independent review (sub-agent).** Fixed:
  - unbounded favicon writes
  - corruption behind a readable header crashing startup
  - `ROLLBACK` after SQLite's own rollback hiding the real error
  - foreign keys enforced during migrations
  - a `-journal` file left behind
  - the "too new" check writing WAL files
  - `__proto__` keys reaching `SETTINGS`
  - a web-probe test that didn't exercise the gate

Limitations:

- **No settings UI or IPC yet:** that is M7. Corruption recovery is silent.
- **No `quick_check` at startup:** corruption in pages the startup reads don't touch shows
  up later as query errors.
- **macOS only:** verified on macOS. File renames on Windows can fail if another process
  (antivirus, indexer) holds the file, which is untested. Windows and Linux are not
  verified.

### M5 — History and bookmarks

- Record a visit on each top-level navigation, excluding `dainamo://`.
- `dainamo://history`: grouped by day, searchable, delete one entry, clear by time range.
- Bookmarks: star button in the address bar, toggled with Cmd/Ctrl+D. Edit-name popover.
  `dainamo://bookmarks` lists bookmarks with edit, delete and open. The schema supports
  folders, but the UI is flat.
- **Validate:** repository unit tests. e2e tests: visit → appears in history; bookmark →
  appears on the bookmarks page → remove.

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (531 unit tests), and `npm run test:e2e` passes (59
  tests, including 7 history and 2 bookmark tests; those specs also passed three repeated
  runs, 27/27).
- **Storage:** migration 003 (`history_urls`, `history_visits`, `bookmarks` with
  `parent_id` for future folders) is covered by the upgrade-from-every-version tests, with a
  version 2 seed (and a version 3 seed for the next migration). Repository unit tests cover
  paging with a cursor (including equal timestamps), case-insensitive search, `LIKE`
  wildcard and escape-character escaping, single-visit, run (300 visits) and range
  deletion (boundary included, aggregates recomputed), replacing a visit, expiry, clearing,
  folder rows being left alone, and that listing, cursor paging, search and range deletion
  seek with indexes (`EXPLAIN QUERY PLAN`, no `SCAN` of visits). On a 500k-visit scratch
  database, URL-first search took 3–16 ms against about 50 ms for the previous join scan.
- **Recording e2e:** visited fixture pages appear on `dainamo://history` with their titles,
  newest first, under "Today". A pushState URL is a visit; a fragment change is not.
  `dainamo://settings` and a refused connection are not recorded. A URL typed with
  `user:secret@` is stored without credentials (Chromium does commit them).
- **History page e2e:** search filters (and `%` matches literally); deleting an entry
  survives a reload and removes the page's stored favicon (`/_favicon` returns 404); a
  middle click opens a background tab and a click opens in the same tab; "Clear browsing
  history…" with Cancel, "Last hour" (a 3-day-old visit and its icon survive) and "All
  time" (history, favicon pages and icons all empty in the database afterwards).
- **Bookmarks e2e:** star → "Bookmark added" editor → rename → the bookmarks page shows it →
  edit name and URL (a `javascript:` URL is refused by the page and, sent directly, by main)
  → Cmd/Ctrl+click opens a background tab → delete. Cmd/Ctrl+D via its menu item
  (accelerator `CmdOrCtrl+D`) bookmarks the active tab and focuses the name field; the
  editor closes on tab switch; each tab's star follows its own page; on a bookmarked page
  Cmd/Ctrl+D edits and Remove unstars. Internal pages show no star.
- **Review fixes (D-022):** a page running 120 pushState calls with 4 KB URLs, 40
  replaceState calls and a 9 KB pushState leaves exactly its own visit plus one (the last
  replaced URL), and the 9 KB URL is not stored (e2e). Unit tests flood 1000 pushState and
  1000 replaceState changes and two hours of self-navigation (60 visits in the first
  minute, 1200 after two hours). A 91-day-old seeded visit and its favicon link are gone
  after startup. Deleting a 250-visit row (more than one loaded page) deletes every visit
  of it. After history is cleared, reloading a page records it with its title. Escape in
  the bookmark editor keeps the old name; `bookmarks:bookmark-tab` with a URL the tab does
  not show is refused (unit and e2e). Removing or re-pointing a bookmark forgets its
  favicon link unless the page is in history (unit).
- **Access e2e:** web pages have no bridge; `dainamo://settings` gets `[forbidden]` from
  every history, bookmark and open-url call; the history page cannot list bookmarks; even
  the history page cannot open `javascript:`, `dainamo:` or `file:` URLs.
- **Mutation-checked:** granting `history:*` to `dainamo://settings` fails the handler
  unit test and the e2e access test; keeping URL passwords fails 5 unit tests and the
  recording e2e test; disabling visit coalescing and budgets fails 3 unit tests and the
  flood e2e test (162 rows instead of 3); removing the 8192-character limit fails 2 unit
  tests and the flood e2e test; recording an empty title at commit fails the reload e2e
  test.
- **Visual check** on macOS (window and page screenshots): star and editor bar, history
  list with day header, time, icon or letter tile, title and host, the clear dialog, and the
  bookmark edit form.

Limitations:

- **Cmd/Ctrl+D** was exercised through its menu item, not a real keypress (Playwright
  keystrokes do not reach the native menu). The accelerator with page focus was not checked
  by hand on Windows or Linux, where the hidden title bar may affect menu accelerators.
- **Expiry runs only at startup** (90 days, not configurable yet). No full-text index:
  search scans `history_urls` with `LIKE`.
- **Fast single-page-app navigation** (URL changes less than 3 s apart) keeps only the last
  URL of each burst (D-022).
- **The editor bar** pushes the page down while open, and focus stays in the browser UI
  after Done (D-020).
- **Lists refresh** when their tab becomes visible, not live while visible.
- **No undo** for deleting history entries or bookmarks.
- **Windows and Linux** are not verified.

### M6 — New-tab page

- Logo, centered input with an explicit Web / Ask AI mode and an Enter hint.
- Shortcuts:
  - add, edit, remove, reorder
  - default set: YouTube, GitHub, Reddit, X
  - cached favicons with a letter-tile fallback
- Feature cards (Ask AI, Research, Automate, Memory), shown with a **"WIP"** badge and
  non-interactive.
- Customization panel with separate toggles for shortcuts, AI elements and wallpaper.
  The wallpaper is off by default; users can pick an image, which is copied into the
  profile and served via `dainamo://wallpaper`.
- **Validate:** e2e tests: add, edit and remove a shortcut; mode toggle; navigate from the
  new-tab page; toggles hide their sections. Visual check against the mockup.

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (645 unit tests), and `npm run test:e2e` passes (66
  tests, including 7 new-tab tests; the new-tab spec also passed three repeated runs, 21/21).
- **Storage:** migration 004 (`shortcuts`) is covered by the upgrade-from-every-version
  tests (with a version 3 seed and a version 4 seed for the next migration). Unit tests: the
  defaults are installed by the migration, on upgrade too, and never again after the user
  removes them; add at the end, the 24-shortcut limit, update, remove, move with clamping and
  dense positions; URL normalisation (`github.com`, `localhost:3000`, credentials dropped) and
  refusal of `javascript:`, `file:`, `data:`, `dainamo:`, `about:`, `mailto:`, searches and
  8 KB+ URLs; titles cut without splitting emoji. Wallpaper store: magic bytes for PNG, JPEG,
  WebP and AVIF (major or compatible brand); SVG, HTML, GIF, HEIC, WAVE, text and truncated
  PNGs refused; the 15 MB limit (exactly 15 MB accepted); directories refused; replace,
  copy semantics, no temporary files left, remove.
- **IPC:** handler tests for every new channel (valid call, malformed payloads, forbidden for
  the browser UI, history, bookmarks, settings and unknown senders); `newtab:set-preference`
  refuses other settings keys and `__proto__`; one file dialog per tab at a time;
  `search:get-engine` is open to the new-tab page but `tabs:*` are not.
- **New-tab e2e:**
  - a fresh profile shows the logo, wordmark and subtitle, the four default shortcuts as
    letter tiles, and four feature cards with WIP badges and nothing focusable in them; the
    address bar keeps focus on a new tab
  - mode toggle and hints ("Search Fixture or go to an address", "Go to example.com",
    "Search Fixture", "Ask Dainamo"); Enter in Ask AI mode shows the WIP note and stays on
    the page; `file:///etc/hosts` is refused with an error; `mailto:` opens the external app
    (stubbed `shell.openExternal`); a search with a custom engine pointing at the fixture
    server loads `…/search?q=hello%20world` in the same tab; back returns to the new-tab page;
    a fixture URL loads in the same tab
  - add (a `javascript:` URL refused by the dialog, and `file:` / `dainamo:` by main),
    rename, move left twice in the dialog, drag a tile onto another, remove; the order
    survives a reload; Cmd/Ctrl+click opens a background tab and a click opens in the tab;
    after removing every shortcut, a restart shows none
  - a visited page's stored favicon shows on its tile, and unvisited sites keep letter tiles
  - each toggle hides its section (AI elements also hide the Ask AI mode) and the state
    survives a reload and a restart
  - wallpaper with a stubbed `dialog.showOpenDialog`: cancel changes nothing; an SVG named
    `.png` is refused with a message; a PNG is copied into the profile, shown (and still
    shown after the original is deleted and after a restart), served with
    `default-src 'none'; sandbox` and `nosniff`; the current `?v=<hash>` URL is served as
    `immutable` and unversioned or stale ones as `no-cache`; hiding keeps the file; Remove
    deletes it
  - web pages have no bridge, and an `<img>` and `fetch` of `dainamo://newtab/_wallpaper`
    from a web page fail while the same `<img>` loads on the new-tab page, and an `<img>`
    probe from `dainamo://settings` fails cross-host; the settings page
    gets `[forbidden]` from every new-tab, shortcut and search call and is not served the
    image
- **Review fixes:**
  - Untouched default shortcuts no longer keep favicon links when history is cleared
    (`user_chosen`, D-023); a unit test opens a real profile and clears history with a
    default, a user-added shortcut, a re-pointed default, a bookmark and a plain page.
  - The wallpaper version is a hash of the bytes (unit test: same size and timestamps, new
    bytes, new version; same bytes, same version, also after a restart).
  - The source file is opened non-blocking and checked on the handle (unit test: a FIFO is
    refused without hanging).
  - Preference answers read settings last, so a slow answer never carries older settings
    than a later one (unit test with a delayed disk).
  - A drag that did not start on the page (synthetic drop carrying a shortcut id) moves
    nothing; editing a tile's URL shows the new page's icon at once (e2e).
- **Mutation-checked:** removing the magic-byte check fails a unit test and the wallpaper
  e2e test; granting `shortcuts:list` to `dainamo://settings` fails the handler unit test
  and the access e2e test; counting default shortcuts as saved fails the profile and service
  unit tests; reading settings before the wallpaper check fails the ordering unit test;
  taking the dragged id from the drag data fails the e2e test, and not keying the tile icon
  by URL fails the favicon e2e test.
- **Visual check** on macOS (1440×900 screenshots of the page, the customize panel, a
  synthetic wallpaper and the edit dialog) against `docs/design/mockups/homepage.png`: same
  composition (mark left of the "Dainamo Browser" wordmark with the tracked "AI-FIRST
  BROWSING" subtitle, a large rounded input with an orange ring, a row of square tiles ending
  in "Add site", four cards with orange Lucide icons, a top-right control). Differences, by
  design: no mountain photo (dark background unless the user picks one), letter tiles instead
  of brand logos, a visible Web / Ask AI switch and Enter hint, WIP badges on the cards, one
  customize button instead of the mockup's two icons, and a slightly smaller wordmark.

Limitations:

- **Ask AI** only shows a note; M9 opens the AI sidebar from it (done in M9).
- **Settings sync between open new-tab pages** happens when a page becomes visible again,
  not live.
- **Drag to reorder** was exercised with Playwright's `dragTo` in the tab's page; touch and
  trackpad gestures were not checked by hand.
- **Default shortcuts** show letter tiles until their sites are visited, and again after
  history is cleared (no icons are fetched or bundled).
- **Immutable caching** of the versioned wallpaper URL is declared, but whether Chromium's
  HTTP cache keeps custom-scheme responses across documents was not measured; main may still
  read the file for each new tab.
- **Wallpaper decoding** is bounded by file size only, not image dimensions. Replacing the
  image with a rename is untested on Windows, where another process holding the file may
  make it fail.
- **Windows and Linux** are not verified.

### M7 — Settings

- `dainamo://settings` sections:
  - Search engine
  - On startup (restore session or open new tab)
  - New tab
  - Downloads (location, ask each time)
  - Privacy (clear browsing data, site permissions)
  - Appearance (dark; light marked WIP)
  - AI (placeholder)
  - About (versions, license)
- **Validate:** e2e tests: change the search engine → the address bar uses it; settings
  persist across a restart.

**Status: done (2026-11-30).** Verified results:

- **Checks:** `npm run check` passes (706 unit tests), and `npm run test:e2e` passes (74
  tests, including 8 new settings tests; the settings and new-tab specs also passed three
  repeated runs, 45/45).
- **IPC (D-025):** handler unit tests for every `settings:*` channel: valid values stored
  and answered with the full snapshot; invalid search engines (unknown preset,
  `javascript:`/`file:` templates, no `%s`, empty name, extra keys), invalid startup and
  download values, `appearance.theme: 'light'`, `downloads.directory` from the page,
  `__proto__`/`toString` keys and malformed clear requests all refused with nothing stored;
  reset; the folder dialog (chosen, cancelled, refused while the window shows a dialog,
  non-tab caller, no path argument); every channel `[forbidden]` for the browser UI, history, bookmarks, new-tab,
  downloads and unknown senders. The new-tab preference and wallpaper channels answer
  settings but `newtab:navigate` does not. Broadcast unit tests, with the real surface
  resolver and a fake `roleOf` (frames that are new objects on every read, so the sender's
  frame identity check is exercised): settings pages get `settings:changed`, browser UIs
  only `search:engine-changed`, web pages, new-tab pages and unregistered contents nothing;
  a throwing target listed before two settings pages does not stop them; destroyed targets
  are skipped. Pending-write unit tests: writes of a key go out in order, a stale answer or
  event never replaces the newest unanswered value, a refused one stops overriding. The
  per-window dialog guard is unit-tested.
  Clear-data unit tests: history by range, site data and cache calls only when chosen.
- **Settings e2e:**
  - the Settings menu item (accelerator `CmdOrCtrl+,`) opens one settings tab and later
    returns to it instead of opening another; with two settings tabs it keeps the active
    one; on macOS with no window open it opens a window whose only tab is settings
  - choosing Google switches the address-bar hint at once; choosing Custom keeps Google in
    use (labelled "In use until a custom engine is saved", the custom row "Not saved yet",
    the hint unchanged); a custom engine shows page
    errors for a missing name, no `%s`, `ftp:` and `javascript:`; main refuses
    `javascript:` and `file:` templates sent directly; a custom template on the fixture
    server gives "Search Fixture", Enter loads `…/search?q=hello%20world`, and a new
    new-tab page's hint names it
  - deep links (`dainamo://settings/privacy`), section switching changes the path and back
    returns; a second settings tab in the background follows a change made in the first;
    a custom engine being typed keeps its form and draft when the engine is changed from
    another settings page; turning shortcuts off in settings hides them on a new new-tab
    page, and the new-tab page's own panel turning AI elements off updates the background
    settings page live
  - one native file dialog per window: while the downloads-folder dialog (stubbed, held
    open) is up, a wallpaper dialog from the same settings page and from the new-tab page is
    refused; after it closes the next one opens
  - startup "Continue where you left off" and the Downloads section are marked WIP; the
    folder comes from a stubbed native dialog (cancel changes nothing; options are
    `openDirectory`, `createDirectory`); "Ask where to save" toggles; the page cannot set
    the folder itself; all of it (and the custom engine) is in the profile and shown after
    a restart, which still opens the new-tab page; resetting the folder removes the row
  - clear browsing data: the time range is disabled while "Browsing history" is unchecked;
    "Last hour" with all three kinds: the fixture's cookie and
    `localStorage` are gone, a cookie in the browser UI's default session is kept, history
    holds only the page visited afterwards, and the bookmark, the four shortcuts and the
    search engine setting are unchanged
  - Light is disabled and WIP and main refuses it; the AI card has no controls; About shows
    the app, Electron, Chromium and Node versions of the running app and the MIT license text
  - web pages have no bridge; new-tab, history, bookmarks and downloads pages get
    `[forbidden]` from every settings call and nothing changes; the browser UI has no
    settings façade
- **Mutation-checked:** granting `settings:set` to the new-tab page fails the handler unit
  test and the access e2e test; making `downloads.directory` page-settable fails a unit
  test; not sending `search:engine-changed` to browser UIs fails the address-bar e2e test;
  moving the broadcast's try/catch outside its loop, or passing the webContents itself as
  the sender (frame read twice), fails the broadcast unit tests; driving the New tab
  switches from the new-tab preferences again fails the live-update e2e test; not
  preferring the active settings tab fails the menu e2e test.
- **Visual check** on macOS (1280×820 screenshots of every section and the clear-data
  dialog): left section list with icons, one card per group, WIP badges, native radios and
  checkboxes in the accent color.

Limitations:

- **Startup and download settings** are stored but unused until M8 (labelled WIP).
- **Cookies, site data and the cache** are always cleared for all time; Electron offers no
  time range for them. Site permissions are a WIP note until M9 (done in M9).
- **Background new-tab pages** pick up a changed engine or toggles only when they become
  visible again. Removing the wallpaper image sends no event: an open settings page shows
  it gone when it becomes visible again.
- **Multiple windows** were not exercised (the UI opens one); cross-window sync relies on
  the same broadcast the tab tests cover.
- **The project link** points at a placeholder URL (see "Open items"); it was not opened in
  tests (no internet).
- **Cmd/Ctrl+,** was exercised through its menu item, not a real keypress; the Windows/Linux
  File-menu placement was not checked by hand.
- **Windows and Linux** are not verified.

### M8 — Session restore and downloads

- Save session continuously (debounced) and when the app quits.
- Restore tabs with navigation history (`navigationHistory.restore`). Restored tabs load
  lazily.
- Reopen closed tab (Cmd/Ctrl+Shift+T).
- Downloads: progress indicator in the toolbar, `dainamo://downloads`, cancel, pause,
  resume, show in folder.
- **Validate:** e2e tests: open 3 tabs → restart → tabs and back history restored. Download
  a fixture file → it completes and appears in the list.

**Status: done (2026-11-30).** Verified results:

- `npm run check` passes (typecheck in all five environments, lint, format, 870 unit tests
  in 72 files) and `npm run test:e2e` passes (88 tests, 14 of them in the new
  `session.spec.ts` and `downloads.spec.ts`), on macOS.
- **Session restore** (e2e, against the local fixture server):
  - with "Continue where you left off" chosen in the settings page: three tabs (one with
    back history A → B), C active → quit → relaunch with the same profile: same URLs,
    titles, order and active tab; the database holds 3 rows (the closed settings tab is
    not saved)
  - only the active tab loads: the fixture server sees no request for the other tabs and
    only one http(s) webContents exists; the unloaded tab reports Back enabled from its
    saved entries; activating it makes one request; Back goes to A, then to the new-tab
    page, and Forward is enabled; closing an unloaded tab works and makes no request
  - restoring a page records no history visit (B has 1 visit, A has 2 after going back);
    a restored tab whose slow page the user leaves for D before it commits records D's visit
  - after `SIGKILL` the last throttled save is restored (same tabs and active tab)
  - default startup: three tabs → restart opens one new-tab page and `session_tabs` is
    empty; switching back to "Open a new tab" deletes a saved session at once
  - clearing all history from the history page rewrites the saved session at once: the tab
    A → B keeps only B, and its Back button is disabled
  - Reopen Closed Tab (menu item, the Cmd/Ctrl+Shift+T accelerator): a tab A → B → D
    closed from the middle comes back at position 1 on D, Back goes to B; with the stack
    empty nothing happens; on macOS, reopening the tab whose closing closed the window
    opens a window with it (B, Back enabled)
- **Downloads** (e2e, folder chosen through the settings page with a stubbed folder dialog):
  - `Content-Disposition: attachment; filename="../../evil.sh"` is saved as `_.._evil.sh`
    inside the folder (Chromium's renaming), nothing appears in its parent; `con.txt`,
    which Chromium passes through, is saved as `_con.txt` (main's sanitizer); downloading
    `report.pdf` twice gives `report.pdf` and `report (1).pdf` with the right bytes
  - on macOS the completed file carries `com.apple.quarantine` (`0081;<hex>;<agent>;<UUID>`)
  - a download in progress exists only as `slow.bin.dainamo-partial`; after `SIGKILL` and a
    relaunch the partial file is deleted, no `slow.bin` exists, and the entry shows as
    interrupted
  - a page that starts five downloads when loaded from the address bar gets one; a click
    on its button (five more) gets three; nothing more arrives in the next second
  - the toolbar button appears with the first download of a run; the page lists entries
    newest first as completed with their host; "Show in folder" calls
    `shell.showItemInFolder` with the stored path; a file deleted outside the browser shows
    as deleted without the button; remove from list keeps the file; the list survives a
    restart and "Clear list" empties it
  - a streamed 800 KB download: the button reports `data-active` and a progress fraction;
    the menu item opens the page; pause stops progress for 1 s, resume continues, the file
    completes with 800 KB; a second one cancelled leaves no file and shows Cancelled
  - "Ask where to save": the stubbed save dialog gets the folder + suggested name as
    default; the file lands at the chosen name and the pending folder is empty; picking
    that existing file again replaces it; cancelling the dialog cancels the download (no
    file, not listed)
  - web pages have no bridge; `dainamo://settings` gets `[forbidden]` for list, show in
    folder and clear; the downloads page gets `[invalid-request]` for a path instead of an
    id, an unknown id, and cancelling a finished download; the browser UI's façade has
    only `getSummary`, `onSummaryChanged` and `showPage`
  - M7's WIP badges on On startup and Downloads are gone (settings e2e); site permissions
    keep theirs. The M5 test that reloaded and went Back after clearing history now checks
    that Back is disabled (D-029).
- **Unit tests** cover entry sanitizing, windowing and history removal; the session and
  download repositories and migration 5 (seeded upgrade); the save throttle, freeze and
  session signature; the closed-tab stack; file-name sanitizing (bidi, separators,
  `con .txt`) and uniquifying; the download budget; quarantine and Zone.Identifier values
  and commands (faked); the download manager (partial names, never replacing a file that
  appeared meanwhile, confirmed replace, marking failure keeps the file, per-window dialog
  queues capped at 3, quit and crash cleanup); the history service's removal events; the
  IPC handlers (valid, invalid payload, every other surface forbidden) and the event
  fan-out.
- **Mutation-checked:** granting `downloads:list` to the settings page fails the handler
  unit test and the access e2e test; saving to the plain suggested path instead of a unique
  one fails two download-manager unit tests; not marking downloads fails the quarantine
  e2e test; ignoring the budget fails the download-loop e2e test; writing under the final
  name fails the crash e2e test (and 7 unit tests); dropping the new ways a restore ends
  fails the "navigates away" e2e test.
- **Visual check** on macOS (screenshots of the downloads page with a download in progress
  and a completed one, the toolbar progress ring, and the Downloads and On startup settings
  sections).

Limitations:

- **Restored tabs lose page state** (scroll position, form contents) by design (D-026).
- **Multiple windows:** saving and restoring several windows, and per-window save-dialog
  queues across real windows, are implemented but only the single-window case and the
  macOS reopen-in-new-window case were exercised end to end.
- **Download budget:** more than three downloads per click are refused without a prompt
  (D-028); blocked downloads are only logged. Whether real (non-Playwright) clicks raise
  `input-event` the same way was not checked by hand.
- **Ask where to save** is cancelled if another file dialog is already open on that window.
  Replacing a confirmed file relies on the OS dialog's own confirmation (stubbed in tests).
  Moves across file systems (copy, then re-mark) were not exercised.
- **Marking:** the macOS attribute was verified to be set, not that Gatekeeper then
  prompts. The Windows Mark-of-the-Web is unit-tested only. Linux gets no mark.
- **No dangerous-type warnings or Safe Browsing**; files are never opened from the browser.
  Interrupted downloads cannot be resumed after a restart. The downloads list is not
  cleared by "Clear browsing data".
- **Keyboard shortcuts** (Cmd/Ctrl+Shift+T, Cmd+Shift+J / Ctrl+J) were exercised through
  their menu items, not real keypresses.
- **Windows and Linux** are not verified (including reserved-name handling, the
  Zone.Identifier stream and the Windows/Linux menu placement).

### M9 — Permissions, keyboard shortcuts, AI sidebar

- Permission prompt panel; decisions stored per origin.
- Command registry; native app menu on macOS; `before-input-event` dispatch on every
  webContents so shortcuts work even when page content has focus.
- AI sidebar: collapsible and resizable, with placeholder content. The Ask AI mode on the
  new-tab page opens it.
- `core/ai` types.
- **Validate:** e2e tests: shortcuts work while focus is inside page content; sidebar
  toggles and resizes the content view; geolocation prompt allow and block.

**Status: done (2026-11-30).** Verified results:

- `npm run check` passes (979 unit tests in 85 files) and `npm run test:e2e` passes (101
  tests, 13 of them new for M9), on macOS.
- **Shortcuts** (`shortcuts.spec.ts`, keys sent with `webContents.sendInputEvent` while a
  page's text field has focus): new tab (one tab per press, also from the browser UI; these
  keys never reach menu accelerators, so this does not test menu double-firing),
  close, reopen closed, focus address bar (⌘L and F6), reload and hard reload (fixture
  request counts), back/forward (⌘[ / ⌘]), next/previous tab with wrapping (Ctrl+Tab,
  Ctrl+Shift+Tab, ⌘⌥←), tab 1, 2 and last (⌘9), zoom in (⌘= and ⌘⇧=), out, reset and the
  address-bar indicator. A page calling `preventDefault` on every Cmd/Ctrl key neither
  blocked nor saw them; Cmd+F, Cmd+S, Esc and plain letters did reach it. Shortcuts work in
  a tab opened by `window.open`. Menu items carry the expected accelerators.
- **Sidebar** (`sidebar.spec.ts`): the toolbar button, the close button and ⌘⇧. from page
  content toggle it; the tab view's right edge moves by exactly the sidebar width (360 px
  default; 440 after an 80 px drag; arrow keys step 16 px, clamped at 560); open state and
  width survive a restart. The new-tab page's Ask AI opens it (`newtab.spec.ts`). The
  settings page gets `[forbidden]` for `newtab:open-ai-sidebar` and has no sidebar API.
- **Permissions** (`permissions.spec.ts`, location faked with CDP
  `Emulation.setGeolocationOverride`): a raw click on Allow right after the prompt appears
  does nothing; Allow then returns a position and is stored; a reload asks nothing; Block on
  a second origin (localhost vs 127.0.0.1) gives PERMISSION_DENIED and is remembered;
  Settings lists both and removing one makes the site ask again. A second request while a
  prompt shows is denied; navigating drops the prompt without storing anything;
  notifications get their own prompt and `Notification.permission` becomes `granted`. A
  cross-origin iframe with `allow="geolocation"`, the new-tab page and the browser UI are
  denied without a prompt; the new-tab page gets `[forbidden]` for `permissions:*`. A
  200-character host (`accounts.google.com.….localhost`) is cut from the left in the
  permission and external-app prompts: its end is visible, its start clipped. A prompt
  raised by a page after its navigation started disappears when the next page commits. A
  service worker reads `Notification.permission` as `granted` after Allow (Electron 45
  passes the worker's origin as `embeddingOrigin`; a manual probe also saw
  `showNotification` resolve).
- **Unit tests** cover the bindings on all three platforms (one command per binding,
  layouts, accelerators), the registry's duplicate guard, the dispatcher (consumed, passed
  through, auto-repeat, Close Tab not repeating, IME composition), the permission policy
  and handlers (including worker checks), origin splitting for display, the repository, service and
  migration 6 (seeded upgrade), memory following storage pruning, zoom steps, sidebar
  width clamping (bounds and half the window), the new IPC handlers
  (valid, invalid, other surfaces forbidden), the sidebar event fan-out and `core/ai` types
  (an echo provider and abort).
- **Mutation-checked:** removing the dispatcher's `preventDefault` fails 3 dispatcher unit
  tests and 2 shortcut e2e tests (the page saw the keys); removing the cross-origin frame
  check fails 2 policy unit tests and the iframe e2e test; granting
  `newtab:open-ai-sidebar` to settings fails the handler unit test and the sidebar e2e test;
  a plain (left-to-right) host span fails the long-host e2e test; letting Close Tab repeat
  fails 4 unit tests; not dismissing the prompt on commit fails the "page is leaving" e2e
  test. Removing the worker-check fallback fails its unit test but not the service-worker
  e2e test, since Electron 45 supplies `embeddingOrigin` there.
- **Downloads:** the M8 download budget (fed by `input-event`) still passes its e2e tests
  with the new `before-input-event` dispatcher.
- **Visual check** on macOS: screenshots of the open sidebar with a location prompt (Allow
  dimmed, then armed) and of the zoom indicator.

Limitations:

- **Real key presses** were not automated: e2e keys come from `sendInputEvent`, which never
  reaches menu accelerators, so not firing a command twice (menu accelerator plus
  dispatcher) rests on the registry's unit tests and Electron's documented
  `preventDefault` behavior only. IME composition handling is unit-tested only.
- **Zoom** is per host and, observed, survives a restart; "Clear browsing data" does not
  reset it or site permissions (revoke those in Settings).
- **Camera and microphone** prompts are unit-tested only (no e2e media device); macOS
  usage descriptions in `Info.plist` arrive with packaging (M10), so the OS may still deny
  access the user allowed. Notification display was not checked.
- **Electron reports undecided permissions as `denied`** (no `prompt` state); pages that
  query before asking will not ask (D-032). Cross-origin iframes cannot get permissions.
- **Find in page** (stretch) and tab muting are not built. (Find in page shipped later, in
  D1.)
- **The sidebar** is a placeholder (WIP), global to all windows; resizing by mouse was
  exercised with Playwright's mouse, not by hand.
- **Windows and Linux are untested**, including their bindings (Alt+←/→, Alt+D, Ctrl+H,
  Ctrl+PageUp/Down), the File-menu placement of Settings and Quit, and AltGr layouts.

### M10 — Packaging, tests and docs

- electron-builder config (mac dmg/zip, win nsis, linux AppImage/deb), fuses, `asarUnpack`
  for sqlite-vec.
- `docs/development.md` covering host setup, Docker/Xvfb, testing, building and
  troubleshooting.
- Fill the remaining test gaps.
- **Validate:** an unsigned macOS build launches and passes a smoke test. Run
  `npm audit --omit=dev`.

**Status: done (2026-11-30).** Verified results:

- `npm run check` passes (1014 unit tests in 91 files) and `npm run test:e2e` passes (101
  tests), on macOS arm64.
- **Packaging** (`electron-builder.config.ts`, D-035, D-036): `npm run dist` built
  `dainamo-browser-0.1.0-mac-arm64.dmg` and `.zip` (about 120 MB each) with
  electron-builder 26.18.0 and Electron 45.5.0, unsigned. The app inside the dmg and the
  unzipped app both passed `codesign --verify --deep --strict` (ad-hoc signature, re-applied
  after the fuses flip). Extra arguments reach electron-builder through `scripts/dist.ts`
  (`npm run dist:mac -- --dir` produced only the unpacked app, `npm run dist:linux -- --x64`
  an x64 deb). Bundle id
  `com.dainamolabs.browser` is **an unconfirmed placeholder** (`APP_ID` in
  `src/shared/project.ts`, the only place it is defined).
- **Fuses** read back from the built binary with `npx @electron/fuses read --app`:
  RunAsNode Disabled, EnableCookieEncryption Enabled, EnableNodeOptionsEnvironmentVariable
  Disabled, EnableNodeCliInspectArguments Disabled, EnableEmbeddedAsarIntegrityValidation
  Enabled, OnlyLoadAppFromAsar Enabled, LoadBrowserProcessSpecificV8Snapshot Disabled,
  GrantFileProtocolExtraPrivileges Disabled, WasmTrapHandlers Enabled.
- **`scripts/verify-package.ts`** (runs after every `dist*`): fuses read back; `app.asar`
  holds 11 files (`out/**` without source maps, and `package.json`) and no
  `node_modules`, since zod is now bundled into the main process (D-036); nothing unpacked;
  `Info.plist` has the bundle id, our camera, microphone and location descriptions, accurate
  Bluetooth and audio-capture texts, and `ElectronAsarIntegrity`.
- **Linux deb** (`npm run dist:linux`, arm64, and `-- --x64`, built on macOS): unpacked and
  inspected. Its
  desktop entry runs `"/opt/Dainamo Browser/dainamo-browser" %U` with no extra switches, it
  ships the AppArmor profile, and `verify-package.ts` passed it. No AppImage is built
  (D-036): electron-builder's AppImage adds `--no-sandbox` to its desktop entry and
  launcher. `verify-package.ts` fails on a dropped-in AppImage and on a desktop entry with
  `--no-sandbox` (checked).
- **Smoke test** (`npm run test:packaged`, `scripts/smoke-packaged.ts`, with a temporary
  `--user-data-dir` and `--use-mock-keychain`):
  - the packaged binary logs "browser UI loaded" (served from the archive by the
    `dainamo://` handler), migrates a fresh database to schema 6 with `node:sqlite`, stays
    up 5 s, quits with exit code 0 on SIGTERM after logging its shutdown, and logs no
    warning or error
  - with `ELECTRON_RUN_AS_NODE=1`, `NODE_OPTIONS=--require …`, `--inspect` and
    `ELECTRON_RENDERER_URL` set it starts normally, runs no injected code and opens no
    debugger
  - with `--no-sandbox` it logs its refusal, shows an error and never loads the UI
- **Mutation-checked:**
  - flipping RunAsNode or EnableNodeCliInspectArguments back on in the built app fails the
    smoke test and `verify-package.ts`; NODE_OPTIONS on fails `verify-package.ts` only
    (Electron filters NODE_OPTIONS in packaged apps anyway)
  - honouring `ELECTRON_RENDERER_URL` when packaged fails the smoke test
  - setting RunAsNode on in the fuse table fails 4 unit tests
  - a sandbox guard that never refuses fails 2 unit tests and the `--no-sandbox` smoke
    launch (the UI then loaded); with the guard placed after `app.enableSandbox()` the
    switch went unseen, so it now runs first
  - externalizing zod again fails `scripts/verify-build.ts`
- **Packaged archive renders:** the same `app.asar` run under stock Electron 45.5.0 with
  Playwright shows the new-tab page and Settings → About (Electron, Chromium, Node
  versions; the license text is bundled into the internal pages). Screenshots taken.
- **Profiles** (D-034): an unpackaged run without `--user-data-dir` wrote its log to
  `~/Library/Application Support/Dainamo Browser Dev`. Packaged builds keep Electron's
  default (`…/Dainamo Browser`, derived from the product name). The packaged app was not
  launched without `--user-data-dir`, to leave the real profile alone.
- **`npm audit --omit=dev`:** found 0 vulnerabilities. Since D-036 the app has no
  production dependencies, so this covers nothing; the bundled libraries are in the full
  `npm audit`, which reports only 6 moderate findings in electron-builder's build-time tree
  (`minimatch` ReDoS via `app-builder-lib`, `@electron/universal`, `dmg-builder`). None of
  that ships in the app, and the only "fix" offered is a downgrade to electron-builder 25.
- **Unit tests added:** fuse table and comparison, asar index parsing, archive rules (no
  `src/`, `tests/`, `docs/`, scripts, configs, source maps, development packages; only
  `sqlite-vec` unpacked), Linux launch files, the sandbox switch guard, development profile
  location.
- `docs/development.md` written (host setup, profiles, testing, packaging, signing,
  Linux/AppArmor, Docker, troubleshooting).

Limitations:

- **The fused binary's window was not screenshotted:** the terminal has no Screen
  Recording permission, so screenshots come from the same archive under stock Electron;
  the fused build's UI load is shown by its log only.
- **Unsigned:** Gatekeeper blocks downloaded copies (documented workaround). Signing
  (macOS and Windows, off unless `DAINAMO_SIGN=1`), hardened runtime entitlements and
  notarization are configured but never run.
- **The Windows installer was never built, and the deb never installed or run.** The deb's
  AppArmor profile and conditional SUID `chrome-sandbox` come from electron-builder's
  scripts and are unverified. AppImage is dropped for Phase 1 (D-036). electron-builder
  warns that `desktopName` is unset (window association on some Linux desktops).
- **`docker/e2e.Dockerfile` is unverified** (no Docker on the development machine).
- **The packaged Develop menu's absence** rests on `app.isPackaged` and was not observed
  in the packaged app (Playwright cannot attach to it).
- The smoke test is POSIX only; on macOS its `--no-sandbox` launch briefly shows the error
  dialog. `sqlite-vec` is still not a dependency (the target-versions table planned it for
  Phase 1); the `asarUnpack` pattern for it is in place but untested.

## Phase 1 summary

All Phase 1 milestones (M0–M10) are done on macOS arm64. Open before a public release:

- **Bundle/app id** `com.dainamolabs.browser` is a placeholder (`src/shared/project.ts`).
- **Project URL** was a placeholder; D14 set it to the public repository,
  `https://github.com/DainamoLabs/dainamo-browser`.
- **Title bar logo:** whether to restore the Dainamo logo in the title bar (removed in M2;
  a one-line change in `src/renderer/chrome/components/TitleBar.tsx`).
- **Signing and notarization** (macOS Developer ID, Windows certificate): prepared, never
  run.
- **Windows and Linux:** since D14, CI runs the unit and e2e tests, builds the installers,
  installs them (NSIS, deb) and smoke-tests the installed apps there, with the Linux
  sandbox checked. Still unverified: what tests cannot see (title bar look, real key
  presses and drags, OS dialogs, installer UI), and the Docker e2e image.
- **Linux AppImage:** dropped until electron-builder can build one without its
  `--no-sandbox` fallback (D-036); Linux ships as a deb.
- Known gaps carried from milestones: real key presses (menu accelerators) not automated,
  camera/microphone prompts not exercised end to end, `sqlite-vec` not yet installed.

## Keyboard shortcuts (Cmd on macOS, Ctrl elsewhere)

| Action                              | Shortcut                                                                         |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| New tab / close tab / reopen closed | ⌘T / ⌘W / ⌘⇧T                                                                    |
| New window / new private window     | ⌘N / ⌘⇧N (D4)                                                                    |
| Focus address bar                   | ⌘L, F6, Alt+D (Win/Linux)                                                        |
| Reload / hard reload / stop         | ⌘R, F5 / ⌘⇧R / Esc                                                               |
| Back / forward                      | ⌘[ / ⌘], Alt+← / Alt+→ (Win/Linux)                                               |
| Next / previous tab                 | Ctrl+Tab / Ctrl+Shift+Tab, ⌘⌥→ / ⌘⌥← (macOS)                                     |
| Go to tab 1–8 / last tab            | ⌘1–8 / ⌘9                                                                        |
| Bookmark page                       | ⌘D                                                                               |
| Toggle bookmarks bar                | ⌘⇧B (D-054)                                                                      |
| Focus bookmarks bar                 | ⌘⌥⇧B (macOS), Alt+Shift+B (Win/Linux) (D-077)                                    |
| History / downloads / settings      | ⌘Y, ⌘⇧H (macOS), Ctrl+H (Win/Linux) / ⌘⇧J (Ctrl+J on Win/Linux) / ⌘,             |
| Zoom in / out / reset               | ⌘+ / ⌘- / ⌘0                                                                     |
| Toggle AI sidebar                   | ⌘⇧. (confirmed, D-031)                                                           |
| Find / find next / find previous    | ⌘F / ⌘G, F3 (Win/Linux) / ⌘⇧G, Shift+F3 (Win/Linux); page first on macOS (D-037) |
| Print                               | ⌘P; page first on macOS (D-045)                                                  |

## Daily-driver milestones (post-Phase 1)

Features a browser needs for daily use, built after Phase 1 (see `MISSING_FEATURES.md`).

### D1 — Find in page and context menus

- Find in page: Cmd/Ctrl+F opens a find bar for the active tab (focused, text selected);
  Cmd/Ctrl+G and Shift+Cmd/Ctrl+G (F3 and Shift+F3 on Windows/Linux), Enter and
  Shift+Enter step; Esc closes and returns focus to the page. "3/12" or "No results". Main
  owns per-tab state; stale results are ignored. Works on internal pages. On macOS the page
  gets the keys first; on Windows/Linux they are reserved (D-037).
- Context menus (native): links, images, selections, editable fields (edit flags, macOS
  spelling suggestions), the page (Back, Forward, Reload; Inspect in development only), the
  browser UI's fields, and the tab strip (new tab to the right, reload, duplicate, close,
  close others, close to the right, reopen closed tab) over a new chrome-only channel
  (D-038, D-039).

**Status: done (2026-11-30).** Verified results: on macOS arm64, `npm run check` passes (1,108
unit tests in 96 files; new: the find state machine, menu builders, input bounding and
label sanitizing, the per-request download-budget grant, session spell-check setup, the
new-tab target rule, find and tab-menu IPC valid/invalid/forbidden) and
`npm run test:e2e` passes (112 tests; new: 5 find, 6 context menu). The e2e tests cover the
find flow (1/N, Enter/Shift+Enter, buttons, Cmd/Ctrl+G items, "No results", Esc returning
focus to the page with the match kept selected, per-tab state, same-document, stopped and
cross-document navigation, internal pages, the error panel) and every menu group through
the real `context-menu` event (right clicks sent to the page): open link in a background
tab to the right, unsafe links copy-only, copy link, save image into the configured folder
after the page spent its download budget, open and copy image, search with a custom
engine, edit flags, the stale-page guard, and the tab strip menu. Mutation checks: the
Open Link URL guard (unit and e2e tests fail), the stale find-result guard (unit test
fails; the e2e tests do not catch it), the selection bound (the 20-million-character unit
test fails at 455 ms against a 50 ms budget), and clearing find results when navigation
starts instead of on commit (the stopped-navigation e2e check fails). An independent review
found the unbounded selection, the session spell checker, the "Go to" label, the shared
Save Image grant and the internal-link mismatch; all fixed.

Limitations: **Windows and Linux were never run.** Find keys there are reserved through
the dispatcher (no menu route needed), but the bar, the menus and the spell-check shutdown
(that no Hunspell dictionary download starts; check in the Linux container with
`spellcheck-dictionary-download-begin`) are unverified. On macOS, that an unhandled **real**
Cmd+F opens the bar while a page that prevents it keeps it rests on Chromium's key routing:
synthetic keys never reach menu accelerators, so tests run the menu items (D-037); check by
hand. macOS spelling suggestions were not observed end to end (Chromium reported no
misspellings in the test environment; D-038). Native menus are captured by replacing
`Menu.prototype.popup` in tests, so the menus were never seen on screen. A Save Image grant
can be used by the page's own download of the same URL (D-039). The tab menu opens at the
pointer even from the keyboard. Not built: media items, Save Link As, Look Up/Services,
Cmd+E (use selection for find), Windows/Linux spell check.

### D2 — Address-bar suggestions

- Local sources only, with no network while typing (D-044):
  - history, ranked by frecency (visits, recency, typed visits), with host and prefix
    matches above mid-string and title-word matches;
  - bookmarks;
  - the window's open tabs ("Switch to tab" activates the existing tab);
  - a "what you typed" row, always present (`classifyInput`/`addressHint`).

  Rows are deduplicated by URL, at most 8; input is zod-bounded (D-041).

- Pure, unit-tested ranking. Queries are indexed and bounded: migration 007 adds a typed
  flag per visit, `typed_count` (recounted from the visits) and `match_key`, plus three
  indexes. Stale answers are dropped by request id in the UI; main keeps the 4 newest
  results so the one the UI acts on still resolves.
- Inline completion to a host root, only when typing forward with the caret at the end, not
  composing, and on a host typed before or bookmarked. It never extends a host the user
  typed into another one (lookalikes, IP addresses). Enter accepts the completion. Esc
  removes it first and then restores the URL (D-042).
- A dropdown in an overlay `WebContentsView` above the tab, attached only while open
  (D-040). It supports Up/Down, Enter, Esc, Shift+Delete or the x button to remove history
  rows (through `HistoryService.deleteUrl`, D-029), hover and click. Tab keeps its normal
  behavior. Rows have Lucide icons, text-only content and emphasised matches (D-043).
- Navigation goes through main: rows are resolved by request id and index against the
  window's kept results and re-validated with the navigation policy, and the tab must
  belong to the sender's window. Web content and internal pages get nothing new.

**Status: done (2026-11-30).** Verified results on macOS arm64:

- `npm run check` passes: 1,251 unit tests in 105 files. New tests cover:
  - matching and ranking: prefix vs substring, scheme and `www.` stripping, punycode/IDN,
    frecency order, dedupe, the typed and search rows;
  - the inline rules, including lookalike hosts (`paypal.com` vs `paypal.com.evil.io`),
    dotted names, IP addresses and link-visit confidence, and the stale-request sequence;
  - the address bar's answer handling with a faked bridge (stale answers, a caret moved
    before the answer);
  - the 007 backfill against `urlMatchKey`;
  - the repository's candidate queries, typed counts recounted after deleting visits and
    moved with replaced visits, typed over-budget commits, the typed flag of a tab's
    navigation (same-document loads end it), and `deleteUrl`, with index query plans
    and a 50,000-page time budget (each lookup under 50 ms; about 5 ms measured);
  - bookmark search through the `created_at` index;
  - the session's id resolution against its 4 newest results (Down, then Enter, while a
    newer answer arrived) and re-validation;
  - credentials never in a tab row;
  - IPC valid/invalid/forbidden for both surfaces, the surface resolver, the
    `/suggestions` route and the overlay geometry.
- `npm run test:e2e` passes: 122 tests, 10 of them new in `suggestions.spec.ts`. They
  check against the fixture server:
  - visited pages listed in the overlay's DOM, with the overlay as the topmost view over
    the tab and detached when closed;
  - inline completion when typing forward but not after Backspace, and Enter opening the
    host root;
  - no completion of `paypal.com` or `paypal` to a seeded, more visited and typed
    `paypal.com.evil.io` (listed, never preselected);
  - Up/Down showing rows in the bar, and Enter opening the highlighted one;
  - Esc restoring first the typed text, then the URL;
  - a never-visited bookmark;
  - "Switch to tab" with no new request to the fixture server;
  - Shift+Delete and x-button removal, checked in the database after quitting;
  - the search row using a custom engine template;
  - the new channels `[forbidden]` from web content and unregistered views.

  The bridge-key list in `security.spec` was updated, and the e2e `browserUi()` helper now
  matches `dainamo://ui/` exactly.

- Mutation checks, all restored and checked with `shasum`/`git diff`:
  - skipping the http(s) re-check on `open` fails the re-validation test;
  - removing the address bar's `isLatest` guard fails both renderer stale-answer tests;
  - after an independent review (below): removing the exact-host rule fails the lookalike
    unit test; removing all three lookalike rules fails it and the lookalike e2e test;
    keeping only main's newest result fails 2 session tests; not recounting `typed_count`
    from the visits fails 2 repository tests.

  Apart from the lookalike rules, no e2e test catches these.

- An independent review found: inline completion of a typed host into a longer lookalike
  (and within IP addresses), with link visits counting as confidence; Down or Shift+Delete
  then Enter failing with the address error while a newer answer arrived; typed counts
  surviving "clear recent history" and visit replacement; a typed same-document load
  marking a later page load as typed; a crashed overlay never closed; credentials in a tab
  row's fill; a missing bookmark `created_at` index; a completion applied after the caret
  moved; the overlay not re-raised over a replaced tab view. All fixed with tests.

Limitations:

- **Windows and Linux were never run**: the overlay's transparency, rounded corners,
  stacking and focus hand-back there are unverified.
- Playwright's clicks do not move the focus between views. The tests only approximate a
  real mouse click in the overlay (`webContents.focus()` plus native input events). The
  rule that a click bouncing the focus keeps the dropdown open rests on reasoning, so check
  it by hand.
- SQLite's ASCII `lower()` misses uppercase non-ASCII title words.
- A partly typed IDN label does not prefix-match its punycode host.
- Mid-string matches only cover the 5,000 most recent pages and bookmarks.
- A dotted name is never extended inline (`mail.google` does not complete to
  `mail.google.com/`), and IP addresses complete only their port.
- Visits recorded before 007 count as not typed, so nothing completes inline until a host
  is typed again or bookmarked. The 007 backfill rewrites every history page once at the
  first start (about 0.1 s for 100,000 pages, measured in memory).
- A same-document navigation started by the old page while a typed load is pending
  (pushState) ends the typed flag, so that load is not counted as typed.
- The re-raise of the overlay over a replaced (crashed) tab view and the overlay's crash
  recovery were not exercised by tests.
- Favicons appear only on tab rows that already have a `data:` icon.
- There is no middle-click or modifier-click disposition, no Tab navigation through rows,
  and no remote suggestions.
- Screenshots are of the UI and overlay views separately, not a composite.

### D3 — Printing, HTTP authentication and PDF viewing

- Printing: Cmd/Ctrl+P, File → Print… and the page context menu print the active tab with
  the system dialog; page-first on macOS, reserved on Windows/Linux (as D-037); one
  browser-started dialog per window; internal pages print, the new-tab page and the error
  panel do not; page `window.print()` left to Chromium (D-045).
- HTTP authentication: a sign-in bar for Basic/Digest and proxy challenges with the origin
  (or proxy host:port) and the realm as attributed text; main-frame and same-origin
  challenges only; main-frame prompts over the committed 401 page (Chrome's model); the
  keyboard never taken from the user; one per tab; cancelled by navigation, crash, tab
  close or a 3-minute timeout; credentials over a chrome-only channel, never stored or
  logged (D-046).
- PDF viewing: Electron's built-in viewer in place, without `plugins`; the tab keeps the
  PDF's URL, takes its file name as title; find, print and the viewer's Download button
  work; attachment PDFs still download (D-047).

**Status: done (2026-11-30).** D2 and D3 were built in parallel and merged; after the
merge, `npm run check` passes with 1,310 unit tests and `npm run test:e2e` with 140 tests
(macOS arm64). Verified results for D3 alone: on macOS arm64, `npm run check` passes
(1,167 unit tests in 101 files; new: the auth policy, the login handler, the tab's sign-in
prompts (commit-then-prompt, the one-shot reload answer, the timeout, focus), auth IPC
valid/invalid/forbidden, the print guard and its timeout, print bindings and the
context-menu item, the viewer navigation exception, the viewer's save allowance, file-name
titles, user-name redaction) and `npm run test:e2e` passes (130 tests; new: 4 print, 9 HTTP
authentication, 5 PDF; the page context-menu test now also checks Print and its stale-page
guard). The e2e tests cover printing through the File menu, the context menu and internal
pages with `WebContents.prototype.print` stubbed (one dialog per window, slot freed on
close, on tab close and on navigation, no Print on the new-tab page or the error panel, the
macOS page-first key); the sign-in flow (origin, realm, the prompt over the 401 page,
focus, the activation delay against clicks and Enter, wrong then right credentials with
"Wrong user name or password.", no secrets in the log file, Cancel, a redirect to another
site whose prompt, address bar and page are that site's and whose credentials go only
there, typing in the address bar never landing in the prompt, a bare Enter sending nothing
before the user engages, cross-origin image, iframe and script never prompting while a
same-origin fetch does, navigation and tab close dismissing the prompt, one prompt per
tab, a wrong request id ignored, a proxy named as the proxy); and PDFs (in place on their
URL, file-name title in the tab and history, the viewer frames, find, print, the viewer's
Download button through the pipeline twice, attachment PDFs downloading, a PDF in a
cross-origin iframe). Mutation checks: removing the cross-origin check in
`evaluateAuthChallenge` fails 3 unit tests and the cross-origin e2e test; showing a
main-frame prompt before the commit fails 3 unit tests and the redirect e2e test; the
browser UI focusing the prompt unconditionally fails the address-bar e2e test; dropping
the engagement check fails the Enter e2e test; main always taking the focus fails 2 unit
tests (the e2e tests still pass on the browser UI's guard); dropping the viewer's save
allowance fails the second-download e2e check; removing `PrintGuard`'s busy check fails
its unit test and the File → Print e2e test. `window.print()`'s throttle is Chromium's,
not ours, so it could not be mutation-checked.

Limitations: **Windows and Linux were never run** (the reserved Ctrl+P path there is
unverified). Real print dialogs were stubbed in tests and never driven: page-initiated
`window.print()` was observed to open an app-modal panel that main cannot see, from any
tab including background ones, and its throttle was read from Chromium's source, not
measured; the viewer's own Print button bypasses the one-dialog rule. `isFocused()` is
stubbed in the e2e tests (the test window may lack the OS focus). The viewer's Download
button was clicked from inside the viewer frame (synthetic pointer events do not reach its
out-of-process frame); check by hand that a real double click on it saves twice.
Cross-origin frames that need a password fail with 401 instead of prompting; signing in
over a 401 page reached by POST re-submits it (D-046). The PDF title comes from the URL,
not a `Content-Disposition` name. Not built: print preview, saving HTTP credentials,
NTLM/Kerberos testing.

### D4 — Multiple windows, private windows and default browser

- Multiple windows: Cmd/Ctrl+N and File → New Window; commands act on the window they come
  from, then the focused one, then the most recent one; session restore covers every
  regular window (window bounds are not saved: that needs a migration); Move Tab to New
  Window keeps the page running; macOS keeps running with no window and `activate` opens
  one, Windows/Linux quit with the last window; the macOS Window menu lists windows (D-048).
- Private windows: Cmd/Ctrl+Shift+N and File → New Private Window; one in-memory partition
  per private session, cleared and rotated when the last private window closes, set up by
  the same `setupBrowsingSession()` as regular browsing (D-049); only the new-tab and
  downloads pages are served there, other internal pages open in a regular window (D-050);
  no history, favicons, session, permission decisions or downloads list on disk, no reads
  of the profile's icon store, no "Add to Dictionary", downloads marked without their
  source, page addresses and file names in logs replaced by `[private]` (at any depth and
  in error messages), a Private badge and an explanatory new-tab page (D-051).
- Logs for every window: URLs inside logged strings lose their query and fragment.
- Default browser and links from other apps: a Settings card with the status and "Make
  default" (disabled in development runs; on Windows "Open Windows Settings" with the
  status unknown; on Linux the status read once); http/https URL types, HTML document types,
  Linux MIME types and `NSLocalNetworkUsageDescription` in packaging; `open-url`,
  startup argv and `second-instance` URLs checked (http(s), at most 20 per event) and
  opened in the most recent regular window; `open-file` refused (D-052).

**Status: done (2026-11-30).** Verified results (macOS arm64): `npm run check` passes with
1,352 unit tests in 118 files (new: the shared session setup (both kinds install the
same handlers; private serves only `newtab`/`downloads`), a source-scanning guard that
session handlers are installed only through it, private session lifecycle and clearing
(each session its own favicon loader), memory permissions and download repository, incoming-URL checks and queue,
default-browser status and refusal when unpackaged (Windows opens Settings and reports
unknown, Linux asks the system once), the default-browser and window-kind channels (valid,
invalid, forbidden surface), window order, the private logger (errors, nested values,
messages) and `urlForLogFrom`, query stripping in all logged strings, the store-less
favicon loader, no "Add to Dictionary" in private windows, the private Mark-of-the-Web
without `HostUrl`, bindings and the tab menu item).
`npm run test:e2e` passes with 155 tests (new: 4 windows, 7 private, 4 default-browser):
a new window and Cmd/Ctrl+N, shortcuts acting on their own window, a menu command acting
on the most recent window, Move Tab to New Window without a new request, with page
state kept and no listener left behind by the old window, restore of two regular windows with a private one never saved; private
cookie isolation both ways, the badge and explainer, no history/favicon/session/download/
permission rows in the profile while the downloaded file is saved (on macOS quarantined
with no source URL), a log file without the private window's host, path, query or file
name and without the regular window's query after failed loads in both, the private window
fetching an icon the profile had stored, a permission asked and
not stored, certificate errors refused, the partition's cookies gone after the last
private window closes and a new private window starting empty, reopen never crossing
kinds, settings/history from a private window opening in a regular one (and one created
when none is left), the private session answering 404 for them; the default-browser
button disabled in development and its channel refusing; `open-url` and
`second-instance` URLs opening in the regular window, never the private one, and
non-http(s), credentialed and oversized URLs refused; macOS opening a window for a link
when none is open. `npm run dist:dir && npm run test:packaged` passes and checks the new
Info.plist keys (`CFBundleURLTypes` http/https, `public.html`,
`NSLocalNetworkUsageDescription`). Mutation checks: skipping the request gate for private
sessions in `setupBrowsingSession` fails its unit test; giving private windows the history
service fails the "nothing reaches the profile" e2e test (a second history row); letting
the private favicon loader persist fails the same test; giving the private loader the
profile's store fails that test and the icon test; passing Errors through `privateLogger`
unchanged fails 2 unit tests and the log check (host in the log); keeping URL queries in
logged strings fails a unit test and the log check (the regular query in the log); a
module installing a `will-download` handler on `browsingSession()` fails 2 guard tests; collecting private windows into
the saved session failed the restore e2e test (found and fixed during D4).

Limitations: **Windows and Linux were never run**: their last-window behavior, argv and
`second-instance` handling were only emulated, and NSIS/deb registration as a browser is
unverified. Window positions and sizes are not restored. The Window menu lists windows
only on macOS. Old private partitions are cleared but stay in memory until quit. A partial
download interrupted by a crash in a private window stays on disk. Real default-browser
registration (and the macOS confirmation dialog) was not exercised: only packaged builds
can register. On Windows the status is always "unknown" and the button only opens
Settings; on Linux a change made outside Dainamo shows after a restart. Local HTML files
opened from other apps are refused. "Add to Dictionary" in private windows was checked in
unit tests only.

### D5 — Tab conveniences, bookmark folders and the bookmarks bar, bookmark import and export

- Tab conveniences (D-055):
  - Mute: the speaker button on audible or muted tabs and the tab menu's Mute/Unmute call
    `setAudioMuted`. Main owns `isMuted` in the snapshot; it is not persisted.
  - Pinned tabs: Pin/Unpin in the tab menu. Pinned tabs are compact (icon only, the title in
    the tooltip and `aria-label`) and always leftmost: main enforces the order, and the strip
    drags a tab only within its group. Close others and close to the right skip them.
    Cmd/Ctrl+W closes them, as in Chrome, and Cmd/Ctrl+1–8 count them. They are restored
    pinned (session, migration 008) and reopened pinned.
- Bookmark folders (D-053): migration 008 makes bookmarks a tree under "Bookmarks bar" and
  "Other bookmarks"; Phase 1's bookmarks move into "Other bookmarks". The bookmarks page
  shows the folder tree and a folder's contents: create, rename and delete folders
  (non-empty ones after a confirmation), move by drag and drop or "Move to…", reorder
  (Alt+Up/Down), edit; a folder lists 500 rows at a time with "Show more". The star's
  editor has a folder picker; new bookmarks go to the bar or to the last folder chosen
  there.
- Bookmarks bar (D-054): under the toolbar, shown by `bookmarksBar.visible` (default off),
  toggled with Cmd/Ctrl+Shift+B, the Bookmarks menu, Settings → Appearance or its own
  menu. Items open by id through main (http(s) only; Cmd/Ctrl or middle click opens a
  background tab). Folders and "»" open bounded native menus; right click offers open,
  edit, delete, the bookmark manager and hiding the bar.
- Import and export on the bookmarks page (D-056, D-057): Netscape bookmark HTML import and
  export through native dialogs main opens (a bounded tokenizer, web URLs only, atomic
  export), and import from a Google Chrome profile on request (read-only, listed profiles
  only). Imports land in a new folder on the bar.

**Status: done (2026-11-30; review fixes 2026-12-01; rebased onto D4 2026-12-01).**
Verified results on macOS arm64, after the rebase onto D4:

- `npm run check` passes: 1,457 unit tests in 124 files. New tests cover the 008 migration
  (the move into "Other bookmarks", dense positions, the triggers), the tree repository
  (add, move, cycles, depth and count bounds, subtree removal without orphans, query
  plans, paging by position), the service (default folder, released URLs in one batch,
  imported-tree URL check, title cleaning of control/bidi/zero-width/BOM characters without
  splitting surrogate pairs, empty folder names refused), deleting a 5,000-bookmark folder
  beside 5,000 others in under 1.5 s (profile storage), the
  Netscape parser (browser exports, every non-web scheme, entities, malformed nesting,
  CRLF, BOM, UTF-16, charsets, huge attributes, unterminated tags and quotes, 20 MB
  hostile inputs under 5 s, limits, round trip), Chrome profiles and JSON, transfer
  (atomic writes, outcomes, the largest allowed import in under 1.5 s), bounded file reads
  (a FIFO refused), the bar's menu builder (nesting, bounds), the folder outline,
  drop indexes, the tab menu, `pinnedFirst`, the session's pinned column and signature, the
  new binding, and IPC valid/invalid/forbidden for every new channel.
- `npm run test:e2e` passes: 163 tests (D4's included). With D4: a pinned, muted tab
  moved to a new window stays pinned and muted and pinned tabs stay first in both windows;
  the bookmarks bar in a private window opens items in its in-memory session, and its
  "Bookmark Manager" opens in the regular window (`windows.spec.ts`). New: 2 in `tab-conveniences.spec.ts` (pin and
  unpin order, main refusing mixed moves, close others/right keeping pinned tabs, Cmd+1,
  pinned tabs across a restart and reopen, muting a restored tab before it loads; mute from the menu checked against
  `isAudioMuted()`, the speaker button unmuting) and 4 in `bookmark-folders.spec.ts`
  (folder CRUD, Move to…, Alt+Up/Down, drag and drop, cycle and root refusals, the delete
  confirmation; the bar toggled by Cmd/Ctrl+Shift+B moving the page view by 32px, items
  opening through main, a folder id refused, nested folder menus, the item menu and its
  editor, "»" with the right items, hiding; HTML import with dropped schemes, export,
  re-import of the export, a cancelled dialog, Chrome import from a fixture profile under
  a temporary home and a path-like profile refused; a 505-bookmark folder shown 500 at a
  time with "Show more"). Updated: the tab-strip menu, the
  bridge keys (`security.spec.ts`), the database version and a seeded bookmark.
- Mutation checks: accepting any URL in the import builder fails 7 unit tests; dropping
  the service's imported-URL check fails its unit test; dropping `pinnedFirst` fails 2
  unit tests and the pinned e2e test; releasing a deleted folder's URLs one at a time
  again fails the big-folder test (about 16 s against its 1.5 s budget). Each file was
  restored and compared with its backup.

Limitations: **Windows and Linux were never run**, including Chrome's profile paths there
(documented, not verified) and the bar's key. Chrome import was checked only against a
fixture profile, never a real Chrome install. Muting was checked through the menu, the
button and `isAudioMuted()` on silent pages; a page actually playing sound was not
tested. Native menus were captured by replacing `Menu.prototype.popup`, so they were
never seen on screen. Markup inside an imported title cuts the title there. Imports
parse and insert on the main process (D-056), so files are limited to 10 MB and 25,000
items (at most about 0.3 s measured); a Firefox export with icons can pass 10 MB. The
bookmarks page renders the whole folder tree unpaged. Short reads in the bounded file
reader are handled but not unit-tested. Not built:
drag and drop on the bar, arrow keys between bar items, duplicate detection on import,
per-site mute, tab groups and discarding, Firefox and Safari import.

### D6 — Light theme, window placement, local network access

- Light theme (D-059): Settings → Appearance offers Dark, Light and Match system (no WIP
  label). Main sets `nativeTheme.themeSource`; every renderer (browser UI, internal pages,
  suggestions overlay, prompt bars, find bar, bookmarks bar, private windows and their
  new-tab page) switches live through `prefers-color-scheme` tokens, and web pages'
  `prefers-color-scheme` follows. Window backgrounds and (Windows/Linux) title-bar overlay
  colors repaint on `nativeTheme` updates. The light palette keeps WCAG AA (accent text
  ≥ 4.87:1, white on accent 5.35:1); shadows and dialog backdrops became tokens.
- Window placement (D-063, migration 009): each regular window's bounds and maximized or
  full-screen state are saved with the session (never private windows) and restored
  clamped to the connected displays (off-screen windows move to the nearest display,
  minimum 480 × 360). Cmd/Ctrl+N cascades 24 px from the focused window.
- Window menu on Windows and Linux (D-063): lists open windows (focused one checked,
  private ones as "Private window N", never their page titles), titles through
  `menuLabelText`, rebuilt only when the list changes. Those windows have no native menu
  bar, so a toolbar menu button (Windows and Linux only) pops the application menu up
  (`window:show-app-menu`).
- Local network access (D-060, D-061): a public site needs the "Local network" permission
  to reach loopback or local addresses (fetch, images, iframes, websockets, redirects).
  The prompt bar asks at most once per page load per origin; the first request waits for
  the answer and others meanwhile are cancelled (another prompt showing does not use up
  that one prompt); decisions are remembered (in memory in private windows) and revocable
  in Settings → Privacy. Opaque (`"null"`) initiators count as public, so a frame on a
  local page cannot borrow its access. Typed and browser-initiated navigations and
  top-level GETs are allowed; a public page's form POST into the local network is
  cancelled unless allowed. One `onBeforeRequest` listener per session now runs both the
  internal request gate and this gate (`security/request-gate.ts`).
- WebRTC (D-062): `default_public_interface_only` on every webContents, so pages see no
  local addresses.

**Status: done (2026-12-01; review fixes 2026-12-01).** Verified results on macOS arm64:

- `npm run check` passes: 1,606 unit tests in 131 files. New tests cover address-space
  classification (IPv4 ranges, IPv6 forms including mapped, translated, NAT64 and
  local-use NAT64, malformed literals, special names, trailing dots), the local network
  policy (requester and target spaces, initiators, opaque initiators on local, file and
  internal pages, the PDF viewer, `file:` initiators, frames, insecure origins, service
  workers, navigation methods, the e2e origin override and its packaged-build refusal),
  the gate (holding the first request, cancelling during the prompt, once per page load,
  a `busy` answer not counting, reset on navigation, remembering answers, dispose, both
  listeners removed on destroy), both session kinds installing the merged request gate,
  the theme (effective theme, repainting, overlay only off macOS, `THEME_COLORS` matching
  `theme.css` and `PRIVATE_THEME_COLORS` matching `chrome.css`, private windows painted
  with their own surfaces), window placement (display choice, clamping including stacked
  displays, cascade, plausibility), migration 009 with stepwise seeding (seed for 008),
  session placements (saved, loaded, implausible ones skipped), the theme setting (each
  value stored, invalid ones refused), permission handlers treating `busy` like a
  dismissal, the menu template (window list on Windows/Linux, private windows unnamed,
  macOS role, labels, bounds) and `window:show-app-menu` (valid, invalid, forbidden
  surfaces).
- `npm run test:e2e` passes: 176 tests. New: 2 in `theme.spec.ts` (Light switching the
  browser UI, the settings page, the suggestions overlay, a web page's
  `prefers-color-scheme` and the window background live, a new-tab page opened light, the
  setting persisting across a restart and back to dark; Match system following
  `nativeTheme.shouldUseDarkColors`, with a stubbed system change repainting the window),
  4 in `window-placement.spec.ts` (bounds and maximized restored across a restart, an
  off-screen squashed window clamped, cascade and private windows never saved, the
  application menu popped up from the browser UI, recorded), 7 in `local-network.spec.ts`
  (a held fetch, the prompt, requests during it refused, allow, images and redirects
  after allow, revocation in Settings, block remembered; a cross-origin frame refused
  with no prompt and the site's own iframe prompting; a form POST refused and a
  top-level GET allowed; a notification prompt not using up the local network prompt;
  typed local addresses and local pages unaffected; a sandboxed `srcdoc` frame on a local
  page refused; WebRTC policy set and no host candidates). Updated: the appearance
  settings test, the database version and table list. `launchApp()` turns off
  Playwright's light color-scheme emulation and takes `env`.
- Mutation checks: letting public requesters through the policy (`requesterSpace` compared
  with `'loopback'` instead of `'public'`) fails 17 unit tests and 3 of the 4
  local-network e2e tests of the time; letting opaque initiators inherit the tab's page
  again fails 1 unit test and the `srcdoc` e2e test (the frame's fetch succeeded, which
  also confirms Electron reports the initiator as `"null"`). Each file was restored and
  compared with its backup.
- Screenshots of the browser UI, the new-tab page and Settings → Appearance in the light
  theme were checked by eye.

Limitations: **Windows and Linux were never run** (title-bar overlay colors, window
placement, the Window menu and the menu button, the gate). Local network targets are
classified by name and address literal, not resolved address, so DNS rebinding and public
names for private addresses are not caught; Chromium's own LNA is not enforced in Electron
45 (observed). Top-level GETs from public pages into the local network are not prompted,
and the local page reached is not gated (an XSS there has full LAN access). WebTransport
and `<link rel=preconnect>` may bypass the gate (unverified). A local page's own sandboxed
frames are refused too. Tabs cannot open `file:` pages, so the `file:` rule is unit-tested
only. WebRTC peers on the same network without STUN/TURN cannot connect directly, real
STUN/TURN calls were not tested, and crafted remote candidates still send STUN probes to
LAN addresses; the WebRTC candidate check would also pass on a host without a LAN
interface. Window size is remembered only while the session is restored. The real OS
switching appearance was stubbed (`nativeTheme.emit('updated')`), not performed.

### D7 — Tab groups, dragging tabs between windows, pin by drag, discarding, per-site mute

- Tab groups (D-064): "Add Tab to New Group", "Add Tab to Group ▸", "Remove from Group" in
  the tab menu; a chip per group (name and one of 8 token colours, dark and light) that
  collapses or expands on click or Enter; its menu renames (inline editor), recolours,
  adds a tab, ungroups, closes the group or moves it to a new window. Main's `StripModel`
  keeps groups contiguous, pinned tabs first and ungrouped, and the active tab visible.
  Groups are restored with the session and by reopen-closed-tab (migration 010:
  `session_tab_groups`, `session_tabs.group_key`); private windows save nothing.
- Dragging (D-065): along the strip with a drop marker (tabs and whole groups by their
  chip; pin by drag across the pinned tabs' edge); out of the strip into another window's
  strip (no reload) or a new window at the pointer; a window's only tab moves the window.
  Private ↔ regular drops open a new window instead. Esc cancels.
- Discarding (D-066): Settings → Performance "Free memory from inactive tabs" (on by
  default). Below min(3 % of RAM, 512 MB) available memory, the least recently used tab in
  the background for 10 minutes that is not the tab just left, pinned, audible, loading,
  crashed, waiting on a prompt, granted camera/microphone/screen capture or typed into is
  unloaded (M8's `UnloadedTab`) and reloads with its history when activated.
- Per-site mute (D-067): "Mute Site" / "Unmute Site" in the tab menu, applied to current
  and future tabs of the origin, stored in `muted_sites`, listed and removable in Settings
  → Privacy; private windows keep their changes in memory.

**Status: done (2026-12-01), rebased onto D6.** Verified results on macOS arm64:

- `npm run check` passes: 1,700 unit tests in 139 files. New tests cover the strip model
  (groups, neighbours, explicit groups, group moves, pin by drag and `pinnedAt` for drops
  from another window, a 2,000-step random walk checking the invariants), drop placement
  shared by main and the UI, the strip's items, the drag controller (hit-testing the
  topmost window, drops into another window, a new window, moving the window,
  private/regular refusal, a tab dropped back on its own strip with windows rebuilt on
  every call, another window's drag ending the first, cancel, a window closing mid-drag,
  the 2-minute cutoff), the discard policy (thresholds per platform, every exclusion
  including capture, typing, the just-left tab and the 10-minute minimum, LRU, one tab per
  check, the setting, a failing memory read), typing detection, capture grants reaching
  the tab, the muted-sites service and its private overlay, migration 010 (seeded at 008
  and 009), session placement and groups together, the tab and group menus, and IPC
  valid/invalid/forbidden for every new channel.
- `npm run test:e2e` passes: 185 tests. New: 7 in `tab-groups.spec.ts` (create, add,
  rename with Esc, colour, pinning out of a group, collapse with the active tab moving
  out, Enter on the focused chip, reopen into the group, restore after a restart with
  name/colour/collapsed, ungroup, close group, a closed group's tabs reopening into one
  group; move a group to a new window keeping its webContents; pin and unpin by mouse
  drag, a chip dragging its group with the marker shown, Esc cancelling; a tab dragged out
  to a new window, onto another window's strip without reload, and a group dragged into
  another window closing the emptied one; a tab detached and dropped back on its own strip
  pinned by place and keeping its group and webContents, and a drop on another window's
  strip pinned by place; closing or dragging a group that is the whole window loading
  none of its restored tabs; the last tab moving its window; a regular tab dropped on a
  private strip getting a regular window) and 2 in `tab-memory-mute.spec.ts` (with memory
  stubbed low and the clock advanced through the test hook: nothing discarded within 10
  minutes, then LRU tabs discarded while pinned, audible, typed-into, just-left and active
  tabs stay, the setting stopping it, a discarded tab reloading with its back history; a
  muted site muting a new tab of the origin and not another origin, a discarded tab of a
  site unmuted while discarded loading unmuted and a user-muted one loading muted,
  persisting across a restart, and unmuted from Settings). Updated: the D5 pinned-order
  and D4 moved-window checks (a tab dropped before a pinned tab is now pinned), the tab
  menu ids, the bridge keys and the profile tables (`user_version` 10).
- Mutation checks: removing the strip model's normalization and its in-group placement
  fails 2 unit tests (including the random walk, after making its generator use the high
  bits); dropping the pinned and audible exclusions fails 3 unit tests and the discard
  e2e test. After the review: comparing drag windows by object again fails 2 unit tests
  and the drop-back e2e test; dropping the capture, typing, just-left or 10-minute
  exclusion, or the capture note in the permission handler, fails 1–2 unit tests each.
  Every file was restored from backups and compared by checksum.
- The strip with groups was checked in the light theme (group tokens are part of D6's
  dark and `prefers-color-scheme: light` sets).

Limitations: **Windows and Linux were never run**. Drags between windows were automated
with Playwright's mouse inside the source window and `screen.getCursorScreenPoint()`
stubbed; a real pointer crossing windows (and monitors with different scale factors) was
never exercised. Audible tabs were simulated by emitting `audio-state-changed`; low
memory by stubbing `process.getSystemMemoryInfo`; thresholds were checked on one idle
16 GB Mac (556 MB free, 3.4 GB available). Camera and microphone grants were checked in
unit tests only (no real capture), and typing through Playwright's keyboard (CDP), not a
physical keyboard or an IME. Electron cannot see `beforeunload` handlers or mouse-only
form changes (D-066). Native menus were captured, never seen on screen. The strip no
longer slides tabs aside during a drag (a marker shows the drop), and no floating tab
image follows the pointer outside the window.

### D8 — Importing from other browsers

- One flow in Settings → Import (D-074): the browsers found (Chrome, Firefox, Safari) plus
  "Bookmarks HTML file", a profile picker, "Bookmarks" and "History from the last 90
  days", progress, Cancel and a summary (imported, duplicates skipped, left out, cut short,
  failures with what to do) linking to the new folder. The bookmarks page's "Import…"
  opens it; D5's Chrome dialog and import channels are gone, export stays.
- Parsing off the main process (D-071): an Electron utility process per import, one
  self-contained bundle checked after every build and inside the package, a validated
  protocol with flow control and an idle timeout, killed when done, on cancel and at quit.
  Databases are copied (side files first: `-wal` or `-journal`; one retry for a torn
  copy) to a private folder, opened read-only and deleted. Every parser walk is bounded
  by the entries it looks at; main checks the process's message order per part.
- Saving in batches (D-070): bookmarks 1,000 nodes and visits 500 per transaction, the
  event loop free in between; duplicates skipped (a URL bookmarked anywhere; a visit with
  the same URL and time); cancel keeps what was saved; a save refused midway (the import
  folder deleted or moved, bookmarks full) reports what was saved as "stopped early". A
  settings page reloaded or opened during an import shows it with progress and Cancel. Limits raised (D-069): 100 MB
  files, 1 GB databases, 100,000 bookmarks, the newest 250,000 visits of 90 days.
- Sources (D-072, D-073): Firefox bookmarks and history from `places.sqlite` via
  `profiles.ini` (macOS, Windows, Linux with snap and Flatpak paths); Safari bookmarks
  (our own bounded bplist parser; the Reading List becomes a folder) and `History.db`,
  with Full Disk Access explained when macOS refuses; Chrome bookmarks and `History`.
  History keeps visit times and typed visits, http(s) only, and feeds address-bar
  suggestions.

**Status: done (2026-12-01), rebased onto D9.** Verified results on macOS arm64 after the
rebase:

- `npm run check` passes: 1,866 unit tests in 156 files (1,810 in 153 before the rebase). New tests cover the bplist
  parser (every value type, shared objects decoded once, cycles, depth, offsets and
  lengths outside the file, truncation, and 25,000 mutated or random files that may raise
  only its own error), Safari bookmarks (special folders, Reading List, proxies, names
  like `constructor`, a small file describing a huge tree), Chrome/Firefox/Safari history
  and Firefox bookmarks from fixture databases (time conversions, frames and failed loads
  left out, typed visits, a self-containing folder, limits, a database of the wrong
  browser), source files (EPERM/EACCES mapping, a FIFO refused, size limits, a copy with
  WAL-only data deleted afterwards, the original untouched), the job runner (chunks,
  limits, failures per task, one copy for bookmarks and history), the process wrapper
  (invalid messages, crash, idle timeout), profile detection and `profiles.ini`, the
  duplicate rule, `appendNodes`, batched tree import and history import (duplicates,
  typed counts, titles, suggestions), the import service with the real job run in-process
  (second import skips everything, HTML dialog, protocol violations, busy, cancel, crash),
  the summary text, the build and package checks, and IPC valid/invalid/forbidden for the
  new channels.
- Main-thread pacing, measured (in-memory database, test file run alone): 100,000 visits
  in 402 slices, longest 8.8 ms; 99,000 bookmarks and folders in 199 slices, longest
  13.3 ms. In the parallel suite slices reached up to about 125 ms under CPU contention,
  so the test asserts a median under 25 ms and no slice over 250 ms. Parsing, measured
  outside the app: 100 MB of HTML in 0.5 s, 120 MB of Chrome JSON in 0.4 s, a 35 MB
  Safari plist in 0.84 s.
- `npm run test:e2e` passes: 192 tests (189 before the rebase). New: 4 in `import.spec.ts` (Firefox and
  Chrome fixture profiles under a temporary `HOME`: bookmarks with separators and
  `place:` left out, history on the history page at its own day and in address-bar
  suggestions, a second import skipping everything; an HTML file and, on macOS, a Safari
  fixture with its Reading List and history; an unreadable `History` and a damaged
  `Bookmarks` reported without a crash; cancelling a 150,000-visit import keeping what was
  saved, found again with Cancel after a page reload, with the import process gone
  afterwards). Updated: `bookmark-folders.spec.ts`
  (export, and "Import…" opening Settings → Import) and the internal bridge keys.
- `npm run dist:dir && npm run test:packaged` passes: the package check finds the import
  process's bundle in `app.asar`, and the smoke test's new run with
  `--dainamo-check-import-process` (and `DAINAMO_SMOKE_IMPORT_CHECK=1`) sees it start and
  answer from the packaged app.
- Review fixes (independent review, scratchpad probes): the Safari walk counts every
  entry and walks each folder dictionary once (the 200 KB plist that took 29 s ends in
  milliseconds); a bookmark save refused midway is reported with what was saved; message
  order enforced per part; side files copied before the database with one retry; the
  packaged-check switch needs `DAINAMO_SMOKE_IMPORT_CHECK=1` too; `import:state` and
  `import:finished` for a reloaded page; temp-folder removal tested on success, cancel and
  crash. Each fix was mutation-checked (disabling it fails at least one test; the reload
  e2e test fails without the state query) and the files restored and compared.
- Mutation checks: disabling the bookmark duplicate rule fails 3 unit tests; disabling the
  history duplicate check fails 2; disabling the file and database size checks (both
  layers: before and after opening or copying) fails 2; letting the job runner pass the
  visit cap fails 1, and dropping main's own visit cap fails 1. Each file was restored
  from its backup and compared.

Limitations: **Windows and Linux were never run**; their Chrome and Firefox paths
(including snap and Flatpak) are documented, not verified. Every browser was checked with
**fixture profiles** built by the tests, never a real Chrome, Firefox or Safari install or
their newest schemas. Safari under real macOS privacy protection was not tried: the
Full Disk Access message is driven by an EPERM mapping that is unit-tested only. The
import process is not OS-sandboxed: Electron's utility processes run with the user's file
access, and Node's permission model is not honoured there (D-071). Pacing was measured
with an in-memory database, not the profile file on disk. Cancel keeps what was saved; there is
no undo. Not imported: passwords, cookies, autofill, open tabs, favicons, Firefox tags and
keywords, other Chromium browsers, and history older than 90 days. Migration 011 was not
needed.

### D9 — Bookmarks bar drag and drop and keyboard, bookmarks page tree

- Bar drag and drop (D-075): items reorder by drag with D7's 2 px accent marker; dropped on
  a folder's middle half, an item goes into it (no hover-open). The address bar's page
  icon, a tab dragged out of the strip (the tab stays) and links from web pages or other
  apps (http(s) only, the link's text as a plain-text title) become bookmarks where they
  are dropped. Every drop is one intent, `bookmarks:drop {source, parentId, slot}`; main
  converts the slot, checks parent, cycles and bounds, and refuses targets that are not on
  the bar. Esc cancels. Private windows' drops create bookmarks, as in Chrome.
- Bar keyboard (D-077): a toolbar with one tab stop; Left/Right/Home/End, Enter/Space
  open, Down or Enter on a folder or "»" opens its menu, Shift+F10 or the context-menu key
  opens the item menu. "Focus Bookmarks Bar": Cmd+Option+Shift+B on macOS, Alt+Shift+B
  elsewhere. Focus rings use the theme's `--focus-ring`.
- Bookmarks page (D-076): the folder tree loads subfolders when a folder is expanded
  (`bookmarks:list-subfolders`, 500 per page, keyset-paged), is virtualized, follows the
  ARIA tree pattern, and takes row drops through the same `bookmarks:drop` intent.

**Status: done (2026-12-01), after a review.** Verified results on macOS arm64:

- `npm run check` passes: 1,758 unit tests in 143 files. New tests cover `indexForSlot`,
  bar hit testing (gaps, folder middles, a folder never into itself, no-op drops), the bar
  and tree key handlers, dropped-link URL and title parsing (schemes, comments, length,
  surrogates, markup and entities) and the page icon's escaped link, the per-drag record
  (its own token, a stale drag forgotten, a forged prefix refused), tree rows (lazy
  branches, "more" and loading rows, a damaged tree listed twice), the row window,
  subfolder paging and its query plan (index only, no temporary B-tree), the window under
  the pointer, the focus command's binding (including macOS's Option letter), and IPC
  valid/invalid/forbidden for `bookmarks:drop`, `bookmarks:list-subfolders` (paging after a
  folder's current position; restarted when it is gone, moved or not a folder) and
  `tabs:drag-over-own-window`.
- `npm run test:e2e` passes: 188 tests. New in `bookmark-drag-drop.spec.ts` (3):
  reorder by mouse drag with the marker shown; a drop into a bar folder; the page icon
  dropped between items; a tab dragged from the strip onto the bar bookmarking its page
  and keeping the tab; Esc cancelling; link drops (bidi title cleaned; `javascript:`,
  `file:` and `dainamo:` ignored by the UI and refused by main through IPC; a forged
  per-drag type ignored while a page-icon drag whose source never ended is remembered);
  main refusing a target below the bar; a link dropped on a private window's bar creating
  a bookmark; the keyboard (the focus command doing nothing with an empty or hidden bar,
  leaving the page's input focused and never focusing the browser UI; one tab stop,
  arrows, Home/End, Down opening a folder's menu and not a bookmark's, Shift+F10 the item
  menu; the tab stop and focus following their item when one is added before it, and the
  neighbour taking the focus when it is deleted; Enter opening a bookmark); and a
  100,000-node profile (5,000 folders, 95,000 bookmarks): the tree lazy (41 rows, then
  542 with under 120 drawn), "Show 500 more", the tree keys, a row dragged onto a tree
  folder, a folder dragged into its own subfolder refused, a collapsed ancestor staying
  collapsed when the page refreshes, "Show more" after a folder was deleted and after one
  was added elsewhere (nothing skipped or repeated), and a forged drop on the page moving
  nothing. Updated: the browser UI's bridge keys.
- Timings in that profile (built app, six runs): opening the page 89–150 ms, expanding a
  folder with 1,199 subfolders 51–66 ms, showing 500 more 95–98 ms, selecting a folder
  with 99 subfolders and 19 bookmarks 108–124 ms.
- Mutation checks: removing the repository's cycle guard in `move` fails 1 unit test and
  the e2e cycle step. Honouring a remembered drag without its per-drag type fails 2 unit
  tests and both drag e2e tests (the stale page-icon drag, the forged page drop). Reading
  the page's old `application/x-dainamo-bookmark` type again fails the forged-drop e2e
  step. Every file was restored from a backup and compared with `cmp`.

Limitations: **Windows and Linux were never run**. A link dragged from a real web page
into the bar was not automated (Playwright cannot drag between two webContents): the drop
events were dispatched on the bar with a real `DataTransfer`. Playwright's HTML drag sends
no `dragover` between press and release, so the marker checks dispatch one with the drag's
own types. The tab drop used D7's stubbed cursor point; overlapping windows were checked
in unit tests only. The focus command was checked by counting main's focus calls, since
the test window has no OS focus. Native menus opened from the keyboard were captured,
never shown, so moving inside them by keyboard is unverified. A tab can be dropped only
on its own window's bar; a bar item dragged into another window's bar arrives as a link
copy, not a move. The "Move to…" dialog still loads every folder.

### D10 — Local network access: resolved and connected addresses

- **Research (D-080):** Chromium's Local Network Access stays off in Electron 45 whatever
  the feature flags: DevTools reported the policy `Allow` for a page marked public, and
  Electron never asks its permission handlers. `onHeadersReceived` carries the connected
  `ip` at runtime and can cancel. `session.resolveHost` honours `--host-resolver-rules`,
  and a load reuses its answer.
- **Before a gated request leaves (D-078):** a public page's request to a host name that is
  public by name (in practice nearly all its third-party requests) waits for
  `session.resolveHost`. Every such request is looked up, with no answer cache of Dainamo's
  own. A loopback, private or link-local answer is judged like a local literal: same
  permission, prompt and requester rules. A lookup over 10 s counts as local, as does a
  WebSocket name that does not resolve. Names whose route starts with a proxy are not
  looked up (routes from `session.resolveProxy`, cached 10 s, dropped on wake).
- **On the response (D-078):** a response from a public name that came from a local address
  is cancelled, or held for the prompt, before the page sees it (DNS rebinding). Proxied
  responses are told apart by the proxies' addresses, so `PROXY p; DIRECT` routes keep
  the check.
- **Requesters (D-079):** an origin whose documents in this tab came from a local address
  (an intranet site under a public name) is a local page; service workers use a per-session
  record. Public is sticky. Local is lost for good when a response of the origin comes from
  a public address, through a proxy or with no address (a service worker), or when one of
  its documents commits unverified by its own local response. A public page's top-level
  navigation to its own origin on a local address is refused unless allowed.

**Status: done (2026-12-01), after a review, rebased onto D12.** Verified results on macOS arm64:

- `npm run check` passes: 1,970 unit tests in 159 files. New tests cover:
  - classifying bare IP addresses (IPv4, IPv6 with brackets, zones and dotted tails;
    malformed text counts as local) and literal detection;
  - the resolver: a lookup through the session every time (a changed answer is seen),
    failures and timeouts, proxy routes (parsing, 10 s cache, LRU bound, shared lookups,
    unknown counts as direct, `clear()`), proxy addresses, the e2e override;
  - the space tables: sticky public, demotion, bounds;
  - the policy with resolved targets and recorded requesters: same requester rules, local
    names never made public, the same-origin navigation rule, `checksAddresses`,
    `testRebindingHosts`;
  - the gate:
    - requests held until looked up, a WebSocket whose name rebinds between two
      connections, timeouts and failures, no lookup when it cannot matter or the route
      starts with a proxy, lookups cancelled on dispose;
    - responses from local addresses prompting, blocked and allowed, with proxied and
      direct responses told apart;
    - intranet documents recorded and kept local by verified commits, and demoted by
      public, empty-address and proxied responses and by unverified commits; error pages
      ignored;
    - a service worker reaching its own origin by the session record, and staying public
      once its origin was public;
    - full tables;
  - the session setup: the response listener in regular and private sessions,
    network-change subscription.
- `npm run test:e2e` passes: 201 tests. New in `local-network-addresses.spec.ts`
  (6), with `--host-resolver-rules` mapping test names to 127.0.0.1:
  - a public page's fetch to a name resolving to loopback prompts, and reaches the device
    only after Allow; a second request during the prompt is refused unsent;
  - Block refuses it unsent, and then a WebSocket to the same name before its handshake;
  - rebinding (lookup reported public, connection to 127.0.0.1): the request reaches the
    device, but the page does not get the response while the prompt shows. Block fails it
    and later ones; Allow lets it through;
  - an intranet site under a public name fetches itself, a name on loopback and a local
    literal without a prompt;
  - after that site registers a service worker, a document the worker serves is refused
    the local network (its origin is no longer local).

  D6's `local-network.spec.ts` passes unchanged. One unrelated test (`navigation.spec.ts`,
  "pages ask before opening external apps") failed in a full run while another agent's
  Electron instances were running. It failed 2 of 3 times alone at that moment and passed
  3 of 3 later. Its Open button arms only while the window has OS focus.

- **Mutation checks:**
  - before the review: judging the connected address as public failed both rebinding e2e
    tests and 2 unit tests; skipping the result of the lookup before sending failed the two
    e2e tests that require nothing to be sent before the answer;
  - memoizing lookups in the resolver (the old answer cache) fails the "every time" unit
    test;
  - counting a failed WebSocket lookup as public fails its unit test;
  - disabling the unverified-commit demotion fails the service-worker e2e test and 3 unit
    tests;
  - disabling the response demotion fails 3 unit tests.

  Every file was restored from a backup and compared with `cmp`.

- **Cost (D-078):** a gated request waits for a `resolveHost` round trip (0.042 ms cached)
  plus about 15 µs of gate code. A response costs the gate 0.3–0.7 µs, and the added
  listener 0.012 ms per loopback fetch. `resolveProxy` takes 21 ms the first time in a
  session, then 0.03–0.3 ms per origin every 10 s. A load after `resolveHost` spent
  0.9–2.5 ms in DNS instead of 33 ms (three public names, probe app).

**Limitations:**

- **Windows and Linux were never run.**
- **TTL-0 race:** the lookup before sending and the connection's own lookup are separate
  queries, so a rebinding DNS can answer public, then local. For http(s) the response is
  withheld, but the request was sent. A WebSocket that wins this race is not caught: its
  handshake has no connected address.
- **Proxies:** routes that start with a proxy are judged by name before sending.
- **Rebinding through another site's top-level navigation** is not caught.
- **Service workers:** intranet sites whose pages or scripts a service worker serves lose
  their local status. A service-worker-served document's first request could in theory
  precede its commit (not observed).
- **Extra DNS queries:** the lookup can send queries that a load served from the HTTP cache
  would not have sent.
- **Not tested:** a real rebinding DNS server (a test-only override stands in for its
  first answer); HTTP-cache responses' addresses.

### D11 — Tab discarding: never lose unsaved input

- `beforeunload` (D-081): a tab picked for discarding is unloaded with
  `close({ waitForBeforeUnload: true })`; a page the user acted on that objects stays as
  it was, with no dialog, and is held until it commits a new document or the user
  activates the tab. Chrome's gesture rule: an objection from a page the user never used
  is overruled (running the handler would otherwise leave it with user activation). A
  page that goes becomes D7's `UnloadedTab`. The discarder waits at most 5 s per page and
  moves on; a late answer is still applied.
- "Leave site?" (D-081, added after review): a typed address, Reload, Back/Forward and
  closing a tab, window or the app on a page the user acted on whose `beforeunload`
  objects show an asynchronous Leave/Stay dialog (fixed text, Stay default); Leave
  repeats the action. Pages without the user's input never block these.
- Unsaved form input (D-082): before that, a fixed read-only script in isolated world 1081
  compares the page's form controls (main document, open shadow roots, same-origin frames)
  with their defaults and returns a boolean. Mouse-only changes (checkbox, select, slider,
  picked file) keep the tab; a page that does not answer within 2 s is held for 10
  minutes. Each check tries at most 3 tabs and discards at most 1.
- Live capture (D-083): Electron 45 has no "capturing now" signal; the D7 rule (a capture
  grant keeps the tab until its next document) stays.

**Status: done (2026-12-01).** Verified results on macOS arm64:

- `npm run check` passes (rebased onto D12, D10 and D13; counts include theirs): 2,069
  unit tests in 166 files. New tests cover the decision
  flow (`attemptDiscard`: unsaved input and no answer hold the tab without unloading it, a
  refusal holds it, a timeout is pending, a tab activated while its page was asked is
  skipped), holds and the 10-minute retry for pages that did not answer, the discarder
  moving on past kept tabs (3 tries, 1 discard per check) and never overlapping checks,
  the unsaved-input script on a fake DOM (defaults left alone, including selects without a
  `selected` option, list boxes, a range's midpoint and a colour's black; ticked and
  unticked checkboxes, radios, options, multiple selects, sliders, dates, files,
  textareas; same-origin frames and open shadow roots read, cross-origin frames not;
  non-HTML elements ignored; the element limit; only booleans accepted), the unload
  verdict (gesture rule for discards and for the user's actions, Leave's bypass), the
  10 s window for a recorded action, the fixed dialog, quitting (held, asked per window,
  Stay cancels and gives windows back their tabs, a second Cmd+Q does not ask twice,
  failures quit, a window used meanwhile is asked too, the quit is repeated from a later
  task, the OS ending the session quits without asking after saving), Chromium's
  activation rule for input (modifier keys alone and Escape do not count) and fullscreen
  denied to a tab that is not shown.
- `npm run test:e2e` passes: 223 tests, and `npm run dist:dir && npm run test:packaged`
  passes (starts and quits cleanly, sandboxed import, fuses, `--no-sandbox` refused).
  `tab-discard-unsaved.spec.ts` (7): a page
  the user used whose `beforeunload` objects is asked once, kept, shows no dialog, keeps
  its live state and works when activated, is not asked again after `pushState`, and is
  asked again after being activated and left; an objecting page nobody used is
  discarded; mouse-only changes (a checkbox, one in a same-origin frame, a select) and
  script changes to a textarea, an input in a shadow root, a range and a colour keep
  their tabs on pages with CSP `default-src 'none'`; clean forms are discarded; a page
  busy for 4 s and one hanging 8 s in `beforeunload` do not hold up the next tab;
  closing, crashing, moving or activating a tab while its unload is pending (the check
  moves on at once, the crashed tab reloads, the activated one ends up live and shown).
  `leave-site.spec.ts` (13, dialog stubbed in main): a page nobody used cannot keep a typed
  address, a tab close or a window close, even with activation from a script; one the
  user clicked asks before a typed address, Reload and Back (Stay keeps the live page,
  Leave loads), before closing its tab (activated first; Leave closes, reopen works) and
  its window (Stay keeps both, Leave closes); quitting asks, Stay cancels the quit, and
  the session saved later is restored. After a second review: Cmd+W (the key events a
  real press makes, through `sendInputEvent`) on a page nobody used closes it without
  asking; one dialog at a time per window, each about the tab on screen, no fullscreen
  meanwhile; a tab already closing is not unloaded again by a window close that is then
  cancelled (it does not come back); a tab still closing is not shown next; Reload on a
  tab whose discard is still waiting asks "Leave site?"; quitting asks a second window
  the user used while the first asked, and Stay there keeps the session saving; a held
  quit has already saved the session when the process is killed; `powerMonitor`
  'shutdown' and a window's 'session-end' quit without asking, with the session saved.
- Electron's behaviour (D-081) was observed in a standalone script and by an independent
  review: a refusal is reported in 1–2 ms with the page left alive and scriptable, and
  running the handler gives the page user activation; a page without a handler or whose
  handler throws is gone in ~2 ms; a hung handler is ended by Chromium after ~1 s,
  attached to a window or not (but not under a debugger, as in e2e).
- Mutation checks: closing without `waitForBeforeUnload` fails both original e2e tests;
  never comparing `checked` with `defaultChecked` fails 4 unit tests and the first e2e
  test; letting `attemptDiscard` unload pages with unsaved input fails 2 unit tests and the
  first e2e test; setting the probe's type first fails 1 unit test; keeping every
  objecting page on discard fails 3 e2e tests; asking even when the user never acted
  fails the first `leave-site` test (the two together fail 2 unit tests); releasing holds on
  same-document navigations, reporting a closed tab's pending unload as `unloaded` and
  not ending it on a crash each fail their e2e test. After the second review: counting
  any key press (the Cmd of Cmd+W) as the user acting fails the Cmd+W e2e test; asking
  only the windows that needed it when the quit started fails the two-window quit e2e
  test and a unit test; quitting from the answer's continuation instead of a later task
  fails 3 unit tests. Every file was restored from a backup and compared with `cmp`.

Limitations: **Windows and Linux were never run**; window close and quit were tested on
macOS only (the macOS "quit with no windows" path has nothing to ask). Forms in
cross-origin frames are not read (Electron runs frame scripts only in the frame's main
world); fields filled by framework script look unsaved (kept); state kept only in page
script is protected only by the page's own `beforeunload`; a hung handler ending after
~1 s was observed only outside Playwright. A native select popup could not be automated:
the option was picked with Playwright's `selectOption` (no key events). The real dialog
was not clicked in e2e (stubbed `dialog.showMessageBox`). A navigation the page starts
itself away from its own objecting `beforeunload` stays cancelled. Electron has no
"capturing now" signal (D-083). OS shutdown and logout were only simulated (the events
emitted, the process killed); Cmd+W was sent with `sendInputEvent`, which reaches
`before-input-event` and `input-event` like real keys but never the native menu.

### D12 — Bookmark drags between windows

- Bookmark moves across windows and surfaces (D-084): a bar item or a bookmarks page row
  carries `application/x-dainamo-bookmark-drag` with a token as its data (never in a type
  name); its renderer registers the token with main (`bookmarks:drag-start`,
  `bookmarks:drag-end {token, settled}`), and a drop on another window's bar or on a
  bookmarks page in any window reads the token and sends `bookmarks:drop {source: {kind:
'registered', token}}`. Main moves the bookmark once; tokens are single use, expire
  (60 s; at once when dropped in the source itself or cancelled; else 2 s after
  `dragend`), are scoped to their sender and go with it or its next document. The bar
  registers only its own items. Surface rules as in D-075. Private windows move profile
  bookmarks, as D-051 allows. A refused drop on the bar shows a short notice.
- The bar's tab-drag marker shows only while this window is the topmost one under the
  pointer (D-086, `tabs:drag-over-own-window-changed` from main's pointer poll).
- "Move to…" uses the lazy folder tree (D-085): paged, virtualized, keyboard accessible;
  the folder being moved cannot be chosen or opened.

**Status: done (2026-12-01).** Verified results on macOS arm64:

- `npm run check` passes: 1,899 unit tests in 157 files. New tests cover the token
  registry (single use, expiry after the start, at once when settled and after the grace
  otherwise, only the registering sender ends a drag, one drag per sender, no reassigning
  a live token, a sender loading another document or destroyed dropping its drag,
  dispose), drop resolution and IPC valid/invalid/forbidden for `bookmarks:drag-start`,
  `bookmarks:drag-end` and registered drop sources (forged, used, ended, expired and
  own-renderer-dropped tokens move nothing; the bar registers only direct children of the
  bar root; the bar's target rule still applies), the per-drag record (token in the data
  and never in a type name, the nonce independent of it, the settled flag passed to the
  forget callback), token parsing from drag data, and main telling the source window
  whether it is in front during a tab drag.
- `npm run test:e2e` passes: 195 tests. New in `bookmark-cross-window.spec.ts` (3): a
  bar bookmark dragged from one window onto the other window's bar is moved (count
  unchanged, marker shown; the token is in the drag data, in no type name); the same drag
  cannot move anything again; a bar folder moves across windows with its contents; a bar
  item dropped on a folder of the bookmarks page's tree in the other window moves into
  it; a page row dropped on the other window's bar moves there; a drag dropped in its own
  window cannot be replayed in the other one; a forged token moves nothing, adds no link
  and shows "That could not be moved there." on the bar (through the UI; straight through
  IPC it is refused); a cancelled drag moves nothing; a bookmarks page that reloads
  mid-drag takes its token with it. A real Chromium drag on the bar (Playwright mouse),
  watched by capture listeners, shows the fixed type but no token during every
  `dragover` (`getData` returns '') and the token on `drop`. With a second window in
  front covering part of the first window's bar (stubbed pointer, as D7/D9), a tab dragged
  over the covered part shows no marker, over the uncovered part shows it, and loses it
  when back under the front window (the test puts the front window back on top of the
  focus order after the press, which can give the back window the OS focus). Added to the 100,000-node test: "Move to…" opens with
  41 rows (roots and the way down), the chosen folder focused, Home, type-ahead, Right
  loading 500 of 1,199 subfolders (under 60 drawn), Enter choosing, Move moving; a folder
  is disabled as its own target. Updated: the "Move to…" step of
  `bookmark-folders.spec.ts`, the browser UI's bridge keys.
- Timings in that profile (built app): opening "Move to…" 119–124 ms (four runs).
- Mutation checks: not forgetting a taken token fails 3 unit tests and the e2e
  single-use step; letting any sender end a drag fails 2 unit tests; showing the tab
  marker without main's "in front" flag fails the overlapping-window e2e step; ignoring
  `settled` fails 2 unit tests and the e2e own-window replay step; deriving the nonce type
  from the token (so it shows in a type name) fails the unit test and the real-drag e2e
  test; not clearing a drag on navigation fails the e2e reload step. Every file was
  restored from a backup and compared with `cmp`.

Limitations: **Windows and Linux were never run.** A real OS drag between two windows was
not exercised (Playwright cannot drag between webContents): the drag was started on its
source with its own `dragstart` handler and the drop events, with that drag's types and
data, were dispatched on the target. That Chromium keeps the custom type and data in a
real cross-window drag on macOS is assumed from how Chromium carries custom drag data, not
observed; the protected-data check ran on a real drag within one window. The race between
a drop in another window and the source's `dragend` (the 2 s grace) was not exercised
either. A drag dropped on a web page hands it the token, usable for 2 s (D-084). Without
the dragged id, another window's bar can show a marker next to the item itself or into the
folder itself; main ignores or refuses those drops. A tab still drops only on its own
window's bar.

### D13 — Sandbox the import parser

- Research first (D-087): Electron 45.5.0's `utilityProcess.fork` has no sandbox option
  (its options are `env`, `execArgv`, `cwd`, `session`, `partition`, `stdio`,
  `serviceName`, `allowLoadingUnsignedLibraries`, `disclaim`,
  `respondToAuthRequestsFromMainProcess`), so the utility process is replaced by a hidden
  `WebContentsView` per import: `secureWebPreferences()` with `sandbox: true`, a preload
  that only forwards one `MessagePort`, a strict CSP, no navigation, its own in-memory
  partition with every request but its page cancelled and a dead proxy (D-089).
- Main does all file access (D-087): the job names sources by index; main streams each
  file (or the copies of a database and its `-wal`/`-journal`) in acknowledged chunks of
  at most 8 MB and never opens an untrusted database. D8's protocol rules stay: zod on
  every message, progress, cancel, pacing, duplicates, results, the idle timeout.
- SQLite's official WebAssembly build (`@sqlite.org/sqlite-wasm` 3.54.1-build1, a bundled
  devDependency, D-088) opens the bytes as in-memory files in the sandbox, replaying the
  WAL or rolling back a hot journal there; `'wasm-unsafe-eval'` is allowed on that page
  only. Databases are now limited to 512 MB with their side files (was 1 GB).
- The build check parses the sandbox bundle (no imports, exports, `import()`,
  `require()` or Node names), the package check requires it and the sandbox preload, and
  ESLint keeps Electron and Node out of `src/main/import/sandbox/`. The self-check
  (`--dainamo-check-import-process` with `DAINAMO_SMOKE_IMPORT_CHECK=1`) now also imports a
  WAL-only Firefox database and probes the sandbox's isolation.
- Review fixes (independent review; it found no sandbox escape): main holds the sandbox to
  turn order (one result until `next`, nothing after `done`), so a compromised sandbox
  cannot queue results in main; a 30 s start timeout and `unresponsive` close a sandbox
  that never loads or hangs; a failed partition setup is retried by the next import; no
  false error when an import is cancelled while the sandbox starts; blocked requests are
  logged once per sandbox with a count at exit; "too large" quotes the limit of the file
  a part comes from (Firefox bookmarks: the database limit) and running out of memory has
  its own `no-memory` reason and message; the self-check also tries `window.open` and a
  navigation and reports the beacon honestly; `THIRD_PARTY_NOTICES.md` (generated,
  build- and package-checked) lists every bundled package and ships next to `app.asar`.

**Status: done (2026-11-30), rebased onto D12 and D10.** Verified results on macOS arm64
after the rebase:

- `npm run check` passes: 2,023 unit tests in 163 files (1,919 in 160 before the
  rebase). New or rewritten: the host
  (`import-process.test.ts`: the job carries no paths, reads answered chunk by chunk
  after each acknowledgement, a database read twice and a file once, out-of-turn reads,
  acknowledgements and results, 50 results flooded before `next` (killed after the
  first, nothing queued), a read before `next`, anything after `done`, crafted messages
  such as a `read` with a `path` or a `chunk` from the sandbox, a crash mid-source, the
  start timeout and the idle timeout); the retried session setup
  (`once-until-failure.test.ts`); the summary text (each source's limit, `no-memory`);
  a database too large for the sandbox's memory reported as `no-memory`; the bundled
  package names (`bundled-packages.test.ts`); the sandbox's port
  session (`port-session.test.ts`: parts and empty parts, main's failure reasons, a part
  that cannot be held, and the port closed on a second job, a job with a path, unknown
  messages, chunks out of turn or past the announced size, non-byte chunks, an early end);
  the WebAssembly SQLite (`sqlite.test.ts`: WAL replay, hot-journal rollback, writes and
  `ATTACH` refused, non-databases, oversize parts, 300 seeded damaged databases ending
  only in SQLite or schema errors, the torn-copy retry and its limit); main's source
  streams; the session guard (the sandbox's partition is its own). The job runner and
  import-service tests now run the real host, main's file reading and the sandbox code
  over a Node `MessageChannel`.
- `npm run test:e2e` passes: 203 tests (194 before the rebase; before the review fixes
  one unrelated `local-network.spec.ts` test failed once and passed when its file was
  rerun). New: `import-sandbox.spec.ts` (2:
  the self-check passes with fetch, XHR, WebSocket, image, module import, `file://`,
  `window.open` and navigation refused, the beacon `queued` but never arriving, no Node
  or bridge names, the session request `blocked` and **0 connections**; the switch alone
  does nothing).
  Updated: `import.spec.ts` checks during the 150,000-visit import that the sandbox's
  page is the only `dainamo://import-sandbox/` webContents, of process type `Tab`, and
  reported `sandboxed` by `app.getAppMetrics()`; and that it is gone after cancelling.
  That test also found a real bug: the view, referenced by nothing, was
  garbage-collected midway (the import stopped after 1,000 visits); the host now keeps
  it referenced.
- `npm run dist:dir && npm run test:packaged` passes: 19 archived files, the sandbox
  bundle and preload inside `app.asar`, `THIRD_PARTY_NOTICES.md` next to it and equal to
  the repository's, and the smoke run with the self-check logs both
  "import process check passed" and "import sandbox isolation check passed" from the
  packaged app, with no warning or error logged.
- Mutation checks (D-089), each built and run against the e2e self-check test and
  restored (`cmp` with the backup): request blocking disabled → fails
  (`ERR_PROXY_CONNECTION_FAILED` instead of `ERR_BLOCKED_BY_CLIENT`); blocking disabled,
  CSP opened (`connect-src *; img-src *`) and proxy removed → fails (in-page fetch
  reached the server, 4 connections); CSP opened and proxy removed with blocking kept →
  passes, so the request blocking alone stops the page's requests. Removing main's
  "before next" check fails 2 unit tests (the flood and the early read); cutting the
  notices file fails the build check, and removing it from the packaged app fails the
  package check. Each restored and compared with `cmp`.
- Measured in Node with the same code: a 150,000-visit, 12 MB Firefox database gives its
  first batch after 166 ms and all 302 messages in 0.89 s; in the app the first progress
  showed after 287 ms. The WebAssembly heap took three 512 MB buffers and refused a
  fourth.

Limitations: **Windows and Linux were never run**; `sandboxed` is asserted on macOS
only (Electron reports it on macOS and Windows). The isolation check counts connections
to its own local server; DNS prefetch and preconnect hints were not tested. A renderer
exploit that also escapes Chromium's sandbox is out of scope. A hostile file can still
use CPU until the 120 s silence timeout and up to about 2 GB of WebAssembly memory in
the sandbox. Databases between 512 MB and 1 GB, which D8 accepted, are now refused. The
`unresponsive` handling, the quiet cancel during start-up and the once-per-sandbox
logging have no test of their own (they need a real renderer that hangs or is closed
mid-load); the packaged smoke run logs no warning or error.
Real browser profiles were still not tried (fixtures only). Migration 014 was not needed.

### D14 — Continuous integration on macOS, Windows and Linux

- Workflow (D-090): `.github/workflows/ci.yml` on pushes to `main` and `d1*` branches,
  pull requests and `workflow_dispatch`, on `macos-15` (arm64), `windows-2025` (x64) and
  `ubuntu-24.04` (x64), two jobs per OS: `check and e2e` (`npm ci` with npm's cache,
  `npm run check`, `npm run test:e2e`; Linux under `xvfb-run`; traces, logs and the HTML
  report uploaded after every run) and `package and smoke test` (`npm run dist:dir`,
  `npm run test:packaged`, `npm run dist`, then the installed app).
  `permissions: contents: read`, no `pull_request_target`, no secrets, actions pinned to
  full commit SHAs, `concurrency` per ref cancelling superseded runs (not on `main`),
  `timeout-minutes`, `fail-fast: false`. Node from `.nvmrc` (24), npm 11 checked.
  Nothing is signed. `.gitattributes` keeps LF line endings on Windows. README badge.
- Sandbox on Linux (D-091): `.github/scripts/linux-sandbox-host.sh` enforces Ubuntu's
  AppArmor user-namespace restriction and installs a `userns` profile per Electron binary,
  as the deb does for the installed app; never `--no-sandbox`. Playwright's
  `_electron.launch` added `--no-sandbox` on Linux; `launchApp()` now passes
  `chromiumSandbox: true`, and `security.spec.ts` asserts no `--no-sandbox` or
  `--no-zygote-sandbox` anywhere and, on Linux, seccomp-bpf and a PID namespace of its own
  for each renderer (`/proc`).
- Smoke test (D-092): `--executable <path>`; Windows quits with `taskkill` (WM_CLOSE); on
  Linux it checks the renderers' sandbox through `/proc`. CI runs it against the unpacked
  app and the installed deb (`/opt/Dainamo Browser/`, AppArmor profile present,
  `chrome-sandbox` not SUID), the silently installed NSIS app and the app in the mounted
  dmg (`codesign --verify --deep --strict`).
- Fixes CI found (D-093): Chrome and import paths built with the target platform's path
  rules (failed on Windows); a tracker let through on the first page after an internal
  page (the tab still reported the internal page; now only opaque initiators count as the
  internal page's, refining D-095); tests that assumed macOS (Ctrl+F reserved elsewhere, the last
  window quitting the app), a fast machine (fixed sleeps, one-shot reads, a fixed 50 ms
  timing bound, two downloads racing, SQLite test setups committing row by row, a pacing
  clock started before the test's setup, a session save read too early), a large
  focused display (sidebar width, overlapping windows, focus) or POSIX signals
  (`killApp()` kills the whole tree on Windows and waits for every process). Linux runner: core dumps off (crash tests waited for
  `systemd-coredump`); no window manager under Xvfb, so maximized windows are checked on
  macOS and Windows only. A failed test's main-process log is attached to its results.
- Project URL set to `https://github.com/DainamoLabs/dainamo-browser` (`APP_ID` unchanged).
- Docker (D-094): not in CI; the image stays unverified.

**Status: done (2026-12-01).** Verified results:

- Green run of the final code, after the review fixes:
  [46836980038](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46836980038)
  (commit `6dd667e`; the final commit differs from it in documentation and in removing a
  one-off Node 22.18 job, see Limitations; its own run is the one reported with the
  milestone). All six OS jobs passed:
  - `check and e2e`: `npm run check` (2,254 unit tests in 180 files; on Windows 2,250 and
    4 skipped, skips that predate D14: three FIFO cases and an unreadable file) and
    `npm run test:e2e` passed on macOS arm64 (229 passed, 1 flaky), Windows x64 (221
    passed, 1 flaky, 8 skipped) and Linux x64 (226 passed, 4 skipped, sandbox on and
    checked through `/proc`).
  - `package and smoke test`: `dist:dir`, `test:packaged` against the unpacked app,
    `dist`, and the smoke test against the installed app passed on all three: the dmg
    (mounted, `codesign` verified), the NSIS installer (silent per-user install) and the
    deb (`apt-get install`, its AppArmor profile found, `chrome-sandbox` not SUID).
- Skipped in CI, each with its reason in the test: on Windows and Linux the four macOS-only
  tests (a window opened with none left, twice; reopening the tab that closed the window;
  the quarantine attribute); on Windows the whole `import.spec.ts` (fixture profiles under
  a fake home; skipped before D14). Narrowed: on Linux `window-placement.spec.ts` checks a
  normal second window instead of restoring a maximized one (no window manager).
- Locally on macOS arm64 after rebasing onto D15: `npm run check` passes (2,254 unit tests
  in 180 files), `npm run test:e2e` passes (230; the adblock and session files rerun
  after the last fixes, 14 passed), and before the rebase
  `npm run dist:dir && npm run test:packaged` passed.
- Mutation checks: the renderer PID-namespace check failed while Playwright passed
  `--no-sandbox` (CI, Linux), and passes with `chromiumSandbox: true`; with the context
  menu's selection prefix removed its timing test fails (424 ms against a 10 ms bound);
  with the ad blocker's internal-page skip back to any initiator, the new unit test fails;
  without the journal copy, the hot-journal test still reads a torn database (186 rows).
  Each restored and compared with `cmp`.
- Getting there took 17 CI runs (two with temporary diagnostics, since removed). Runs 4
  to 8 each still had one to four failing tests, each traced to a cause listed in D-093;
  none was given `continue-on-error` or a looser assertion.
- **Windows loopback first-load stall: explained in D16** (D-101, D-102: runner disk
  stalls, which surfaced where the first page load waited for Chromium to open the new
  profile's cookie database; the e2e launch on Windows now waits for that open). As recorded
  at D14: run 9 was fully green without retries. After it, single
  different tests failed on shared runners: once the 99,000-bookmark pacing test on a
  slow macOS runner (one slice of 258 ms against 250 ms; 12 further runs of the suite on
  the three OSes stayed under 74 ms, with main's own CPU time at most 47 ms), and in
  four of five Windows runs one or two e2e tests whose typed navigation to the loopback
  fixture server got no response within 5 s: `local-network-addresses.spec.ts` "a
  public name that resolves to loopback asks first" (line 151), "DNS rebinding: a
  response from a local address under a public name is held" (191) and "an intranet
  site under a public name is a local page" (224); `session.spec.ts` "by default a
  launch opens a single new tab" (269); `navigation.spec.ts` "window.open cannot launch
  external apps" (276); `newtab.spec.ts` "add, edit, reorder and remove shortcuts" (201).
  Temporary logging showed the request gate letting the navigation through within 1 ms
  and no response headers before the app quit; the cause was not found in D14 (see D16). CI retries an e2e test once (`retries: 1` on CI only,
  D-090), reports a test that passed on its retry as flaky, and keeps the failed
  attempt's trace and log in the run's artifact. In run 46828412466, 191 and 224 failed
  that way and passed on their retry. The pacing test now holds main's own CPU time per
  slice to 250 ms on CI (wall time elsewhere) and every slice to a quarter of the import.
- **Other known flakes** (passed on their retry, not investigated): in run 46836980038,
  `private.spec.ts` "nothing a private window does reaches the profile" (line 183,
  Windows: a new private window's UI page closed while the test waited for it, then the
  30 s test timeout) and `local-network.spec.ts` "a public site reaches the local network
  only after the user allows it" (155, macOS: the second permission prompt did not
  appear within 5 s).

Limitations: CI proves the automated suites and the smoke test only; everything marked
"manual check" (printing, HTTP authentication dialogs, default-browser registration,
drag feel, real profiles for import, real sites for blocking) is still unverified on
Windows and Linux. Windows and Linux run on x64 only (no Windows or Linux arm64, no
macOS x64), Linux only on Ubuntu 24.04 under Xvfb (no Wayland, no other distributions,
no window manager), and the Docker image was not run (D-094). Installers are unsigned.
Whether a real crash on Windows leaves the profile busy for a relaunch was not
investigated beyond the test helper. The Windows loopback stall above was explained in
D16 (runner disk stalls surfacing at the cookie database open). CI turns core dumps
off on Linux (see "Known platform limitations"). **Node 22.18, the `engines` floor, is
not supported in fact:** a one-off run failed 15 unit tests (`node:sqlite` "column index
out of range" in the history and shortcut repositories, a `windows-1252` bookmark file not
decoded); `engines` was left unchanged for a separate decision, and CI tests Node 24
only. (Since raised to Node 24.11, the version line Electron 45 runs: D-100.)

### D15 — Ad and tracker blocking

- Engine (D-095): `@ghostery/adblocker` 2.20.3's pure-JS `FiltersEngine` (MPL-2.0; its
  dependencies MPL-2.0 and MIT, all with license files, about 8.5 MB in `node_modules`,
  bundled into main), not its Electron adapter. The build parses the bundled lists into
  `out/main/adblock/engine.bin` (5.3 MB) after checking their sha256; main loads it, or the
  profile's newer downloaded engine, at startup without parsing (deserializing blocks main
  for about 76 ms, at startup and after each update).
- Lists (D-096): EasyList and EasyPrivacy in `resources/filter-lists/` (CC BY-SA 3.0,
  attributed in `THIRD_PARTY_NOTICES.md`, Settings and the README), refreshed in the
  repository with `npm run lists:update`. Optional daily updates (off by default): one GET
  per list to easylist.to through an in-memory partition without cookies, 8 MB and 60 s
  bounds, header, title, version and rule-count checks, parsed in a utility process
  (empty environment, killed when updates are turned off or the app quits), re-checked
  rule by rule in main, stored with an atomic rename; any failure keeps the current
  engine. Trust model: TLS to the canonical source, a JS parser in a utility process
  without an OS sandbox, main deserializing and re-checking its answer (D-096).
- Matching (D-095): in the tab sessions' single `onBeforeRequest`, before the local
  network gate. Never blocked: top-level navigations, browser-started requests,
  `dainamo:` pages and their requests, the PDF viewer, other sessions (browser UI, import
  sandbox), and a context-menu download the user asked for (Save Image). A blocker error
  blocks nothing; the local network gate still runs.
- Element hiding (D-098): CSS only, through `insertCSS` (user origin); generic rules chosen
  from class names and ids read by a read-only isolated-world script. No scriptlets and no
  list-supplied CSS: `:style()` rules are dropped, selectors are validated (nothing that
  can close or open a rule), and main writes every rule as `display: none !important`.
  List regular expressions are bounded (length, count, no backreferences or nested
  quantifiers). Checked at build time, in the parser and in main.
- UI (D-097, D-099): a toolbar shield with the page's blocked count (following the
  committed page)
  and a bar with "Block on <site>" (a per-site exception, migration 011; in memory only in
  private windows) and a link to Settings; Settings → Privacy → "Ads and trackers": master
  switch, list update switch with the lists in use and the last check, exceptions with
  remove. IPC: `adblock:get-tab-state`, `adblock:set-site-allowed` and the event
  `adblock:tab-state-changed` for the browser UI; `adblock:list-exceptions`,
  `adblock:remove-exception`, `adblock:get-lists` for `dainamo://settings`.
- Checks: `verify-build.ts` parses the import list of the main bundle with TypeScript (a
  text search matched `case "from":` in the engine's code), requires the parser chunk to
  import nothing, and requires `engine.bin` to decode, hold the bundled versions and block
  a known ad script and hold only rules that pass the checks above; the import scan also
  catches member calls such as `module.require(…)`. The package check requires both in
  `app.asar`.

**Status: done (2026-12-01).** Verified results on macOS arm64:

- `npm run check` passes: 2,253 unit tests in 180 files (2,070 in 166 before). New (180
  tests in 14 files): site names; list header, title, version, size, binary and
  rule-count checks; the engine file format (round trip, wrong magic, version, metadata
  and a damaged engine); the engine store (bundled, newer download, an app update with
  newer lists, fallback from a damaged file, no engine, test rules, atomic replace and a
  failed write); the blocker's decisions (subresources, subframes, `$redirect`, exception
  rules, first-party rules, never-block cases, off, allowed site, opaque initiators, a
  user-requested download), its counters (throttled, following the committed page: blocks
  between the next page's response and its commit count for it, and go back to the shown
  page when it never commits; listeners removed), waiting for the first load, failing
  open and element hiding (site, generic and DOM rules, no scriptlets, nothing when off or
  allowed, a stale answer dropped, only `display: none` from an engine holding the
  review's hostile `:style()` and selector rules); the rule checks (safe and unsafe
  selectors and regular expressions, `buildEngine` dropping them, `engineIsSafe` catching
  an unchecked engine, the store refusing one, at most 1,000 regexes); update scheduling
  (off, but the last check read for Settings, startup delay, a day after the last check
  across restarts, switch on and off, a running parse cancelled, one at a time, dispose)
  and bounds (HTML, wrong list, HTTP errors, declared and actual size, non-UTF-8,
  cancel, timeout, unchanged lists not parsed); the parser protocol (cancelled before and
  while running); exceptions (stored, bounded, private overlay forgotten, a private tab
  without one fails closed); the repository; the e2e overrides; the IPC handlers (valid,
  invalid payloads, wrong surfaces); the request gate (blocked before the local network
  gate, a throwing blocker still reaching it once, responses reported for the count); the
  download budget's user grants read without being used; the build's import scan. Updated: migration 011 test, the session guard, the archive rules.
- `npm run test:e2e` passes: 230 tests (223 before). New: `adblock.spec.ts` (7, with
  rules from `DAINAMO_E2E_FILTER_RULES`): a tracker script and pixel blocked and counted
  (2, never reaching the server), the site and a generic hiding rule applied, the count
  reset by a navigation; a page on a listed host opens; "Allow ads on this site" reloads
  with the tracker, is stored, still applies after a restart, and is removed in Settings;
  the master switch turns blocking off (an internal page unaffected by a rule naming its
  element, no shield on internal pages); with blocking on the local network gate still
  prompts, and a listed host on this machine is blocked without a prompt; "Save Image" of
  an image the lists block, and a click on an `<a download>` link to a listed host, both
  download (neither is counted); a list update from a fixture
  (`DAINAMO_E2E_FILTER_LIST_URLS`) downloads both lists once without sending the browsing
  session's cookie or the one the first list response set, parses them in the utility process, switches engines, and the next start uses
  the stored engine without downloading again. Updated: bridge key lists, the schema
  version in `storage.spec.ts`, and `local-network.spec.ts`'s image fixture (renamed from
  `/pixel.gif`, which EasyPrivacy's `/dot.gif?`-style rules block with the query string the
  test adds).
- `npm run dist:dir && npm run test:packaged` passes: 21 archived files (the engine and the
  parser chunk included), and a new smoke run logs "filter engine loaded" with source
  `bundled` from the packaged app while the e2e overrides are set (ignored).
- Mutation checks (each restored and compared byte for byte): with the gate's block
  decision ignored, 1 unit test and 4 of the 6 adblock e2e tests then present fail; with
  `isSafeSelector` always true, 18 unit tests fail; with `isSafeRegexSource` always true,
  13; with `:style()` rules kept, 1.
- Measured: loading the bundled engine (5.3 MB, 79,511 + 56,918 rules) takes about 6 ms in
  Node and 76 ms in the app (logged); matching takes about 2 µs per request (Node, 50,000
  requests); the first cosmetic lookup about 0.9 ms; parsing both lists 150–260 ms (build
  time, or the utility process); re-checking a downloaded engine's rules in main about
  60 ms. The rule checks drop 223 of the bundled lists' 24,632 cosmetic rules (4 custom
  styles, most others backslash-escaped selectors) and none of their 26 regular
  expressions.

Limitations: **Windows and Linux were never run.** Not tried on real sites (fixtures
only); the bundled lists' real-world blocking is checked only by the build's probe. No
scriptlets, procedural selectors, HTML or `$csp` filtering, redirect resources,
anti-adblock circumvention or YouTube-specific handling; no element hiding in subframes.
The private-window exception overlay, its fail-closed fallback, parse cancellation and
the utility process timeout have unit tests only. The list parser's utility process has no
OS sandbox (D-096).
List updates use the partition's default User-Agent. Migration 011 only.

### D16 — Windows first-load stall

- What the net-logs show (D-101; Chromium's net-log on `windows-2025` runners): a persistent
  session opens its cookie database (on a new profile: creates it) on the first cookie
  access, and every request that may carry cookies waits for it. The first page load's
  request was that access. On Windows runners the open took 152–641 ms (p50 254 ms, 200
  launches; about 2 ms on a macOS arm64 machine). In the stalls the runner's I/O as a whole
  had stalled (the app's own filter engine load took 4.3 s instead of 0.5–1.5 s, and the UI
  came up late); the first request happened to be sitting in `COOKIE_PERSISTENT_STORE_LOAD`
  for 4.9 and 8.1 s, until the test gave up, and the fixture server never saw a connection.
  Synced disk writes in two background processes reproduced it (cookie loads of 3.9 and
  5.7 s). The cause of the failures is runner disk stalls; the cookie database open is
  where they surfaced.
- Ruled out by observation (D-101): proxy resolution (the runners have WPAD auto-detect on,
  but the PAC decider finished before the first request, and `--no-proxy-server` launches
  waited the same way), the request gate (the request was past Electron's `webRequest`
  hooks), the fixture server, host resolution (IP literals) and Windows Defender (real-time
  protection is off on the runners). Inferred, not measured: real first loads on a Windows
  desktop wait for the same open, as long as the disk takes; nothing seen suggests a hang.
- Harness (D-102), what keeps the tests stable: on Windows `launchApp()` returns once the
  app has logged `cookie database opened`, bounded at 20 s (a failed launch closes the app,
  bounded, keeps its error, attaches the logs and removes its profile). It waits for a
  readiness condition the app reports; no navigation or test timeout was raised. No wait on
  macOS and Linux. `waitForCookieStore: false` skips it; `DAINAMO_E2E_NET_LOG=1` writes a
  net-log per launch, kept and attached for failed tests; `tests/e2e/support/net-log.ts`
  reads one.
- App (D-101), a small latency gain on Windows only: `setupBrowsingSession()` starts opening
  the regular session's cookie database at once (`warmCookieStore()`,
  `src/main/app/cookie-store-warm-up.ts`; a cookie lookup for a `.invalid` URL), logging
  `cookie database opening` and `cookie database opened` (scope `browsing-session`). macOS
  and Linux stay lazy: there the key is in the Keychain or the desktop's secret store, and
  whether opening it at startup would prompt at every launch is unverified. Private
  sessions keep cookies in memory and are left alone.
- Tests: `cookie-store-warm-up.test.ts` (the lookup, its log lines, a store that fails) and
  a `browsing-session-setup.test.ts` case (regular sessions on Windows only);
  `first-load.spec.ts` on Windows (the warm-up starts before the UI has loaded, the database
  is opened before the first page request in the net-log).

**Status: done (2026-12-02).** Verified results:

- Diagnostic runs on `windows-2025` (temporary workflow, since removed), each e2e run with
  retries off:
  [46856405717](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46856405717)
  and [46859518574](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46859518574)
  (net-logs of 320 first loads and three full suites of 224 tests: no stall; the cookie
  database open as the first request's only noticeable wait);
  [46867171220](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46867171220)
  (synthetic disk load: 2 of 120 first loads over 3 s, both in the cookie load);
  [46869467136](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46869467136)
  (three CI-like runs, `npm run check` then the suite: one had two natural stalls,
  `print.spec.ts` 98 and `permissions.spec.ts` 396, both in the cookie load, during a
  runner-wide I/O stall).
- First version (app warm-up on every platform, harness cookie lookup):
  [46872437948](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46872437948)
  (Windows, retries off: the affected spec files five times each, 290 passed and 5 skipped;
  two CI-like full suites of 224 passed; 240 first loads, with and without disk load, none
  failed; with the app's warm-up alone, a navigation sent as soon as the UI was up still
  waited p50 187 ms, max 557, for the database, down from p50 254, max 641; after the
  harness wait, 0–1 ms), CI
  [46878956537](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46878956537)
  and [46883515025](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46883515025)
  (all six jobs green, no test needed its retry), the Windows repeats
  [46883515062](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46883515062)
  (295 passed, 5 skipped) and the reviewed commit's CI
  [46911447876](https://github.com/DainamoLabs/dainamo-browser/actions/runs/46911447876)
  (all six jobs green, no retries).
- After review (warm-up on Windows only, the harness waiting for the app's log line, the
  failed-launch path bounded): the final commit's own CI run is the one reported with the
  milestone. Locally on macOS arm64: typecheck, lint, format and the `src/main/app` unit
  tests pass; with the Windows-only paths temporarily enabled on macOS, `first-load.spec.ts`,
  `session.spec.ts` and `smoke.spec.ts` passed (12), the warm-up removed failed
  `first-load.spec.ts` and the harness launch ("did not open the cookie database within
  20000 ms", the app closed and `main.log` attached, no process left), and the warm-up
  delayed by 3 s failed `first-load.spec.ts` at the log order; restored. With the real code:
  `session.spec.ts`, `smoke.spec.ts` and the 9 tests that had failed across host sleeps
  passed (19, `first-load.spec.ts` skipped on macOS).
- Earlier local runs: `npm run dist:dir && npm run test:packaged` passed; a full e2e run was
  cut up by the Mac's maintenance sleeps (failed tests with durations of up to 17.4 min,
  each matching a sleep in `pmset -g log`; see docs/development.md).
- Bound check (first version): with the harness wait's bound set to 1 ms, the launch failed
  in 0.6 s with its message and left no app process.
- Getting there took 11 CI runs, counting the final one: seven of a temporary diagnostic
  workflow (five diagnostic, two repeats of the affected specs with the fix) and four of
  `ci.yml`.

Limitations: the warm-up cannot make a stalled disk faster, and runner stalls can still hit
other startup steps (the UI page load, the filter engine load) that no harness wait covers.
A page load that starts right after launch (session restore, a link from another app) can
still wait for the cookie database, by a few hundred ms on Windows runners and by seconds
on a stalled or very busy disk. Only GitHub's `windows-2025` runners were measured, not a
Windows desktop, a hard disk or a large cookie database; the runners have Windows
Defender's real-time protection off. On macOS and Linux the database still opens on first
use, and whether a startup warm-up would prompt for the Keychain or a keyring is open. The
Windows e2e harness waits for the database at every launch, so the suite no longer measures
that first-load cost (only `first-load.spec.ts` looks at it). CI keeps one e2e retry
(D-090) for other runner stalls; D16's runs needed none. Not explained by D16: D14's
`private.spec.ts` 183 flake (Windows: a new private window's UI page did not load within
28 s, no web request involved; it passed its five repeats here) and
`local-network.spec.ts` 155 (macOS, not investigated).

### D17 — Built-in password manager

- Storage (D-104): migration 012 (`logins`: origin, user name and password each encrypted
  with `safeStorage`'s async API, created/updated/last-used times, times used;
  `logins_never_saved`). On Linux, a probe value's ciphertext tag must show a keyring key
  (`v11`/`v12`, not Chromium's fixed `v10` fallback) and the backend must be GNOME Keyring or
  KWallet; otherwise nothing is saved and the UI says why. Deletes and replaced values use
  SQLite's `secure_delete` and truncate the write-ahead log. Origins with logins are kept in
  memory for the address bar's key. Passwords never enter settings, the session, logs or
  history, and never reach the browser UI renderer.
- Capture (D-105): a fixed script in isolated world 1104 on regular windows' tabs, trusted
  events only, main frame and same-origin frames, never on an opaque-origin page. Main reads
  it when the user presses the mouse or Enter in the page, 60 and 400 ms after a click or
  Enter, after a 300 ms pause in typing, at a main-frame navigation the page started (not
  typed, reload, back or forward), a few seconds after a submit without navigation
  (single-page apps: the password field is gone), and once a sign-in's next page has
  loaded. Offered only after the next page commits with a status under 400 and, on the
  same origin, shows no password field (a form shown again with 200 is a failed sign-in),
  or once the field disappeared: Save / Update, "Never for this site", "Not now", in a
  browser-UI bar with the activation delay. Plain http (not loopback) is offered with a
  warning. Never in private windows (which count no use when they fill either); off with
  `passwords.offerToSave`. An HTTP sign-in prompt's typed credentials are offered once its
  page loads.
- Filling (D-106): the key in the address bar appears only for exact-origin logins (scheme,
  host, port) on a page whose main-frame origin is its URL's (not a CSP-sandboxed page);
  its chooser bar lists the user names; picking one fills in main (focused login form, else
  the first visible password field, same-origin frames only, each document's
  `window.origin` checked, `"null"` refused). No subdomain or public-suffix matching, no
  https login on http. Private windows may fill. The HTTP prompt prefills the saved user
  name and signs in with the saved password only when the user clicks Sign in.
- Managing (D-107, D-108): `dainamo://passwords` (its own IPC surface) lists and searches
  logins, edits, deletes, shows the "Never saved" sites, reveals and copies (Touch ID on
  macOS, refused if Touch ID became unavailable after being offered; nothing to ask
  elsewhere, stated on the page), exports Chrome-format CSV after a warning (including the
  spreadsheet-formula caveat) and re-authentication, or a typed "export" where there is
  none (Downloads by default, mode 0600 on macOS and Linux), and imports Chrome, Firefox and
  Safari CSV (strict, bounded parser). A copied password carries the OS's "concealed"
  clipboard marker and is cleared after 30 s and at quit if it is still there. Settings →
  Privacy → Passwords: the offer switch and a link. Direct import from other browsers'
  password stores: researched and left out (D-108).
- Tests (D-109): `DAINAMO_E2E_FAKE_SAFE_STORAGE=1` and `DAINAMO_E2E_REAUTH=allow|deny|none`,
  unpackaged only; the packaged smoke test checks they are ignored, and on Linux checks the
  real encryption with and without an unlocked GNOME Keyring.
- Not built: a password generator (optional in the brief).

**Status: done (2026-12-02).** Verified results on macOS arm64, after a security review:

- `npm run check` passes: 2,395 unit tests in 193 files. New (137 tests: 136 in 12 new
  files, 1 in `auth.test.ts`): login origins (exact scheme/host/port, IDN punycode and a
  Cyrillic lookalike, subdomains, credentials and other schemes refused); the cipher (round
  trip; on Linux the probe's tag `v10` or unknown refused whatever the backend says,
  `basic_text`/`unknown`/other backends refused, `v11`/`v12` with a keyring backend
  accepted, the backend and tag read only after set-up, the probe never stored; OS refusal,
  no keychain access before use, the e2e substitute ignored when packaged);
  re-authentication (Touch ID, cancel, refused once Touch ID was offered and can no longer
  prompt, none on Windows/Linux, e2e answers unpackaged only, the 60 s window per page);
  the repository and the store (encrypted at rest, new / same / update, edits with
  conflicts, imports with duplicates and conflicts, "Never", a refusing cipher stores
  nothing, no secrets logged, a deleted or replaced login's bytes gone from the database
  file and its log); the capture heuristic (`chooseLogin` run as the page runs it), answer
  validation, and the page scripts on a fake DOM (values as data, wrong and opaque origins,
  missing fields, same-origin frames filled and cross-origin or opaque ones skipped, focus
  followed through same-origin frames only, `document.domain` relaxation ignored, capture
  installed on same-origin documents only, the sign-in-form check); the CSV parser; the
  manager (offer after a successful commit only, never on an error status, never when the
  next page shows the form again or the check cannot answer, in a private window or after
  "Never", nothing taken from a browser-started navigation, peeked and submitted logins
  forgotten by their timers, nothing on an opaque-origin page, an answer from another
  origin ignored, stale offer ids, fill only for the exact origin and only when asked, a
  page that navigated to another origin before the real fill script ran refused, no use
  counted in a private window, HTTP prompt prefill and sign-in in main, reveal/copy after
  re-authentication, copy marked concealed and falling back to plain text, clipboard
  cleared only if unchanged and at quit, no password logged); the clipboard markers; the
  smoke-test switch; the IPC handlers; the auth hook. Updated: migration seeds.
- `npm run test:e2e` passes: 240 of 242 tests (1 skipped as before). The one failure,
  `windows.spec.ts` 110 ("a menu command without a window"), needs the app to get OS focus,
  which macOS denied while the user worked in another app (also with 3 repeats); it touches
  no D17 code. New: `passwords.spec.ts` (11, with the D-109
  substitutes): a form sign-in offered (no password in the browser UI), saved encrypted,
  not filled on the next visit until the key is used, then filled; a single-page sign-in
  captured, a 403 after submit not offered, "Never for this site" respected and listed; a
  private window never offers but fills, and counts no use; a cross-origin frame neither
  filled nor captured; a `Content-Security-Policy: sandbox` page of the site neither
  filled (no key, `fill` refused) nor captured; a refused sign-in answered with 200 and the
  form again offers no update and keeps the stored password, then a working one offers the
  update; an https login refused on the http page of the same host; dainamo://passwords
  reveal, copy (the clipboard holds the password and the OS's concealed marker), edit,
  export (exact CSV), delete, import round trip and a hostile CSV; without OS
  re-authentication an export needs "export" typed; re-authentication denied keeps the
  password hidden and blocks export; an HTTP sign-in offered, then prefilled after the
  auth cache is cleared, with no credentials sent until Sign in. Updated: bridge key lists,
  internal hosts forbidden from Settings' API, the schema version and tables in
  `storage.spec.ts`.
- `npm run dist:dir && npm run test:packaged` passes: 21 archived files; a smoke run logs "password manager
  ready" with `encryption: "os"` and no test substitutes while both are set (ignored). The
  Linux runs (refusal without a keyring, `v11` with one) run in CI only.
- Mutation checks (each restored byte for byte): main's exact-origin check in `fill`
  removed: 2 unit tests fail; an automatic fill on page commit: 1. Linux tag check removed: 3. Touch ID refusal reverted to "let through": 2. Main-frame origin check removed: 1 (and
  the CSP-sandbox e2e test fails with both origin guards removed). The script's `"null"`
  refusal removed: 1; `location.origin` instead of `window.origin`: 3; the frame origin
  check in `collect()` removed: 2; focus followed into any readable frame: 2; capture
  installed on an opaque page: 1. `secure_delete` removed: 1; the WAL checkpoint removed: 1.

Limitations: **Windows and Linux were never run locally** (CI only). The OS keychain is
exercised only by Linux CI's smoke test (GNOME Keyring); macOS Keychain, DPAPI, KWallet and
the portal are not tested automatically. Touch ID was not tried by hand. The concealed
clipboard marker was checked on macOS only (AppKit lists `org.nspasteboard.ConcealedType`
next to the text); on Windows and Linux only the e2e test sees the format listed. No
passkeys, generator, sync, breach checks or address/card autofill. Capture heuristics are
simple; a typed password followed by a page-started navigation within 10 s is offered too,
and a sign-in whose next page shows a password field for another reason is not offered. No
direct import from other browsers' stores. While the machine was idle (display asleep),
repeated local e2e runs stalled the app for minutes (App Nap or timer throttling); the same
spec passed when the user was active.

### D18 — Screen sharing

- **Requests (D-156).** `getDisplayMedia()` reaches screen sharing through the
  `display-capture` permission request and the display-media handler. Both are installed on
  the regular and private sessions with the permission handlers and removed on dispose. A
  request is asked only if all of these hold:
  - it comes from a tab;
  - the top-level page is a secure web origin;
  - it comes from the top frame or a same-origin frame;
  - the tab is shown and its window is focused;
  - the page has fresh user activation, read in isolated world 1118 and checked again on
    Electron's display-media request;
  - the window has no other picker open;
  - the page did not cancel in the last 3 s.

  Anything else is refused with `NotAllowedError`. A legacy
  `chromeMediaSource: 'desktop'` request (granted without calling the handler) has its
  renderer stopped.

- **Picker (D-155, D-157).** Dainamo's own picker runs on every platform. The macOS 15+
  system picker skips the handler, so it is not used. The picker:
  - lists screens (16), windows (40, private windows left out) and shareable tabs (40,
    same session; on macOS any tab shown once, on Windows and Linux only a tab its window
    shows now, D-157);
  - has thumbnails, cleaned and bounded names, and opaque ids main minted;
  - names the origin;
  - has Cancel focused, Esc and arrow keys;
  - enables Share only after a row is chosen and the activation delay has passed;
  - offers a tab's audio only when the page asked for it.

  A request has one answer and times out after 2 minutes. No grant is remembered, and site
  settings do not list screen sharing. On macOS, a missing Screen Recording permission
  shows an explanation and an "Open System Settings" button, and tabs are still offered.
  No Info.plist key is needed.

- **While sharing (D-158).** A bar above the page reads "Sharing your screen / a window / a
  tab with `<origin>` · `<name>`", with Stop sharing (it reloads the page and says so).
  The tab shows a badge and counts as in a call (`noteCaptureGranted`).
  - A shared tab shows a badge and, when shown, "This tab is shared with `<origin>`", whose
    Stop stops the sharing page.
  - Stop reloads as the user's Leave, so `beforeunload` cannot keep the page.
  - These end the share: navigation, reload, a crash, closing the tab, or the shared tab
    committing a navigation to another origin.
  - A page stopped for a legacy request says so instead of showing the crash panel. On
    Linux its renderer process is also killed.
- **IPC.** Five browser-UI-only channels plus a state event, all zod-bounded and per sender
  window:
  - `screen-share:get-state`, `choose`, `cancel`, `stop` and `open-system-settings`;
  - Share and Open System Settings need a focused window.
- **Tests (D-159).** `DAINAMO_E2E_SCREEN_SOURCES=fake|needed` works in unpackaged builds
  only. The packaged smoke test checks that it is ignored.

**Status: done (2026-12-03).** Verified results on macOS arm64. The CI run of the commit
passes on macOS, Windows and Linux.

- `npm run check` passes: 3,304 unit tests in 256 files. 78 tests are new:
  - **The request policy:** every refusal reason, and the grant-time check.
  - **Rows:** names cleaned of bidi, control and zero-width characters; bounds per kind and
    per name; thumbnails bounded or dropped; private windows and malformed ids left out;
    no desktop id reaching the UI.
  - **Desktop capture:** TCC states, the System Settings address on macOS only, and the
    e2e fakes ignored when packaged.
  - **The service:**
    - the picker's contents and focus;
    - one grant per request;
    - tab audio only when asked and kept;
    - no audio with screens or windows;
    - a non-offered id rejected with the request kept open;
    - other window and stale request ids;
    - Cancel with its cooldown, and the timeout;
    - window closed, navigation, crash, tab hidden or moved;
    - a changed document;
    - no gesture, background tab, unfocused window, busy window, cross-origin frame;
    - grant-time refusals;
    - a display-media request nobody chose;
    - a legacy request stopped;
    - a chosen tab that closed;
    - the TCC notice, and listing to make macOS ask;
    - the private logger;
    - shares ending on navigation, close and a new document;
    - Stop reloading only the sender window's tab;
    - a share following its tab to another window;
    - dispose.
  - **The IPC:** valid calls, invalid payloads, every other surface refused, and unfocused
    windows.
  - **Permission routing:** never prompted or stored; the check stays `false`.
- `npm run test:e2e` (Electron 45.6.1, rebased on main): 298 of 300 tests pass (1 skipped as
  before). The one failure, `windows.spec.ts` 110 ("a menu command without a window"), is the
  known local focus failure: it fails alone too, passes on CI and touches no D18 code.
  A Linux CI run showed the refusal test flaky. Its result polls ran with a user gesture,
  so the page could hold activation when main checked, and main rightly showed the picker.
  Results are now read without a gesture. After that, `screen-share.spec.ts` passed 17 of
  18 with `--repeat-each=2`. The other was an app launch that stalled while the Mac was
  idle; it passed alone twice. Earlier, before the fix, the spec passed 8 of 9 with the
  Windows/Linux tab rule forced on macOS. The one failure was the macOS-only
  background-tab branch, which got the Windows/Linux answer it checks for. New:
  `screen-share.spec.ts` (9; the slides are the front tab of a second window, so tab
  capture is real on every OS):
  - The picker names the origin and lists the fake screen, the fake window (its bidi
    override removed), the regular window and the slides tab, but never the asking tab.
    Cancel gives `NotAllowedError`, a quick retry is refused, and Esc cancels.
  - Sharing a tab gives the page a live video track (and tab audio when asked).
    - The bar and badge name the origin and the tab.
    - Stopping the tracks in the page keeps the bar.
    - Stop sharing reloads the page and clears the bar.
  - The picker works from the keyboard alone.
  - These are refused without a picker: no user gesture, a background tab, an unfocused
    window, an internal page.
  - Navigating away cancels a picker, and closing a sharing tab ends its share.
  - A legacy desktop request gets no capture, and its page is stopped.
  - The missing-permission notice still offers tabs.
  - A private window: the same flow. It offers the private slides, not the regular ones,
    and lists the regular windows but never a private window.
  - A background tab of the same window:
    - On macOS it is offered and shared, with a live track.
    - On Windows and Linux it is not offered.
    - A tab never shown is offered nowhere.

  Updated: the bridge key list.

- `npm run dist:dir && npm run test:packaged` passes: 21 archived files. A smoke run logs
  "screen sharing ready" with `testSources: false` while `DAINAMO_E2E_SCREEN_SOURCES=fake`
  is set.
- Mutation checks, each restored byte for byte:
  - Granting a request that should be refused (a grant without the picker): 3 unit tests
    fail, and the e2e refusal test fails (`AbortError` instead of `NotAllowedError`).
  - Accepting a source id the picker did not offer: 1 unit test fails.
  - The sharing bar never shown: the e2e tab-share test fails.
  - A shared tab leaving its site no longer ending the share: 1 unit test and the e2e test
    fail.
  - Stop without the Leave bypass: the e2e tab-share test fails. The page has
    `beforeunload`, the user clicked in it, and the stubbed "Leave site?" answers Stay.

  **After the security review (no critical or high findings).** Fixed:
  - M1: the shared tab is marked, and leaving its origin ends the share.
  - M2: Stop is the user's Leave, and its "reloads the page" note is always visible.
  - L1: a specific "This page was stopped" panel; SIGKILL on Linux.
  - L2: the synchronous-handler dependency is documented.
  - L3: the frame's real origin and `securityOrigin` are checked in both phases.
  - L4: a tab row whose page changed is refused.
  - L5: the private-window exclusion is read after listing and fails closed.
  - Nits: cooldowns pruned; the track label documented; fake ids that capture nothing.

  New tests: 12 unit tests (3,316 in all) and 3 e2e tests:
  - the shared tab's badge and bar, with a same-site navigation kept and a cross-origin
    one ending the share;
  - Stop from the shared tab;
  - a sandboxed frame refused (Chromium refuses it first, with `SecurityError`).

  Existing tests now also cover Stop past `beforeunload` and the stopped-page panel.

  Results after these fixes:
  - `npm run check` passes.
  - `screen-share.spec.ts` (12 tests) passed 34 of 36 with `--repeat-each=3`. The other
    two, a new-window poll and a 30 s click timeout during a slow stretch, passed alone
    twice each.
  - The full `npm run test:e2e` took an hour on the idle Mac: 290 of 303 passed and 1 was
    skipped.
    - 11 tests in areas D18 does not touch (adblock, downloads, passwords, sessions and
      others) timed out at 5 minutes; all 11 passed when re-run.
    - The 12th failure is the known focus failure, `windows.spec.ts` 110.

Limitations:

- **Windows and Linux were never run locally** (CI only).
- **No real screen or window was captured by any test**, on any OS. The e2e tests capture
  tabs, and only list fake screens and windows.
- **Not tried:**
  - Google Meet, Teams, Zoom and other real services;
  - Linux Wayland, where Electron lists through the xdg-desktop-portal and its PipeWire
    dialog;
  - the macOS TCC prompt and the System Settings button by hand.
- **Electron 45 gaps:**
  - It cannot stop a capture, so Stop reloads the page.
  - It does not report a page stopping its own share, so the bar stays until the page
    leaves.
  - A tab that was never shown cannot be captured, so it is not offered.
  - On Windows and Linux, a detached (background) view stops rendering, so only a tab its
    window shows now is offered. The first CI run failed on exactly this. Sharing another
    tab of the same window needs that tab moved to its own window first, and a shared tab
    that is later hidden presumably freezes (not verified).
- **Audio:** no system audio; only a tab's own sound.

## Out of scope for Phase 1 (tracked)

- Multiple windows. The architecture supports them; the UI only opens one. (Shipped in D4.)
- Tab discarding under memory pressure. (Shipped in D7.)
- A light theme. (Shipped in D6.)
- All real AI functionality.

## Known platform limitations to communicate

- **DRM video** (Netflix, Spotify web, etc.): stock Electron ships without Widevine. A fix
  needs castLabs' Electron build or similar; decide before Phase 6.
- **Chrome extensions**: Electron's extension support is partial. Not planned for Phase 1.
- **Linux packaging**: Ubuntu 23.10+ restricts unprivileged user namespaces through
  AppArmor, which breaks Chromium's sandbox in AppImages. Packages need an AppArmor profile
  or a SUID `chrome-sandbox`. Address in M10 / Phase 6, never with `--no-sandbox`. M10:
  the deb's post-install script installs an AppArmor profile (and makes `chrome-sandbox`
  SUID only without user namespaces). The AppImage is dropped because electron-builder's
  launcher falls back to `--no-sandbox` (D-036). D14: CI installs the deb on Ubuntu 24.04
  with the restriction on, and the installed app starts with its renderers under
  seccomp-bpf in their own PID namespace (the deb's AppArmor profile works there). Other
  distributions and desktop sessions are untested.
- **Testing coverage**: development and manual checks happen on macOS (arm64). Since D14,
  CI runs every unit and e2e test, packaging and an installed-app smoke test on macOS
  (arm64), Windows (x64) and Linux (x64, Ubuntu 24.04, Xvfb without a window manager).
  What the automated tests cannot see is still unverified on Windows and Linux: how the
  title bar and its overlay look, real key presses through the OS (tests send input
  events), real drags between windows, OS dialogs, menus and notifications, installer UI,
  uninstalling, Linux desktop integration (menus, MIME types) and arm64 builds of both.
- **Crash panel delay on Linux** (D14): where crash dumps are piped to a handler such as
  `systemd-coredump` (the Ubuntu runners), a crashed renderer is held until its dump is
  read, and the crash panel took over 3.5 s to appear. CI turns dumps off; Ubuntu
  desktops may show the delay. Not measured on a desktop.
- **First page load after launch and the cookie database** (D16): Chromium holds every
  request that may carry cookies until the session's cookie database is open. On Windows
  the app starts opening it at startup (D-101), but a page load that starts right after
  launch (session restore, a link from another app) can still wait for it: a few hundred ms
  on a new profile on Windows CI runners, seconds when the disk stalls. Measured on GitHub's
  Windows runners only, not on a Windows desktop or with a large cookie database. macOS and
  Linux open it on first use (about 2 ms on macOS arm64); whether a startup warm-up would
  prompt for the Keychain or a keyring there is unverified.

## Open items

- **Bundle/app ID:** `com.dainamolabs.browser` is a placeholder, used by the M10 builds
  (`APP_ID` in `src/shared/project.ts`). Confirm before the first public build.
- **Project URL:** confirmed in D14: `https://github.com/DainamoLabs/dainamo-browser`
  (Settings → About and the deb's Homepage field, `src/shared/project.ts`).
