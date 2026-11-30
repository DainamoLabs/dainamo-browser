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
