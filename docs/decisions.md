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
