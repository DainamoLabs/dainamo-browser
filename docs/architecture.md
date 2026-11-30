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
│   └── icons/                  generated app icons (icns/ico/png)
├── src/
│   ├── main/                   Electron main process
│   │   ├── index.ts            bootstrap only — wires modules together
│   │   ├── app/                lifecycle, single-instance lock, orderly shutdown
│   │   ├── windows/            BrowserWindow creation, platform title-bar handling
│   │   ├── tabs/               TabManager, Tab (WebContentsView wrapper), layout
│   │   ├── navigation/         navigation guards, popups, external protocols, UA
│   │   ├── protocols/          dainamo:// handler (pages, favicons, wallpaper)
│   │   ├── ipc/                router, sender policy, per-domain handlers
│   │   ├── shortcuts/          command registry, accelerators, before-input-event
│   │   ├── downloads/          download tracking
│   │   ├── permissions/        permission request/check handlers, prompts
│   │   ├── services/           history, bookmarks, settings, session, shortcuts, favicons
│   │   ├── storage/            SQLite connection, migrations/, repositories
│   │   └── logging/            structured logger with secret redaction
│   ├── preload/
│   │   ├── chrome.ts           API for the browser UI
│   │   └── internal.ts         API for dainamo:// pages (conditionally exposed)
│   ├── renderer/
│   │   ├── chrome/             browser UI app (tab strip, toolbar, sidebar)
│   │   ├── internal/           internal pages app (newtab, settings, history, …)
│   │   └── ui/                 shared design system: tokens, components, icons
│   ├── shared/                 cross-process contracts & pure logic
│   │   ├── ipc/                channel contract + zod schemas
│   │   ├── url/                input classification, search templates
│   │   └── settings/           settings schema + defaults
│   └── core/                   Electron-free domain logic for later phases
│       └── ai/                 provider-agnostic AI types (Phase 1: interfaces only)
├── scripts/                    build checks (verify-build.ts), brand asset generators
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
  - M3 adds `displayUrl` and an error state; M9 adds `muted`.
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
- **Favicons:** fetched by the main process (`favicon-loader.ts`) and delivered to the UI as
  `data:` URLs, which its CSP allows. The security constraints are in
  [security.md](security.md#favicons). Icons are persisted in the favicon store (see
  "Storage"), refetched after 7 days, and a stale copy is used if a refetch fails.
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
height, sidebar width) only when they change. Main computes view bounds from the window's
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
- Address-bar suggestions, which would need to float over content, are **out of scope** for
  Phase 1. When they arrive they will use a transparent overlay `WebContentsView`.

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
- **New-tab input (M5):** it will have an explicit _Web_ / _Ask AI_ mode. In Phase 1, _Ask AI_
  opens the sidebar placeholder.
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

| Session            | Used by    | `dainamo://` serves                    | Notes                                     |
| ------------------ | ---------- | -------------------------------------- | ----------------------------------------- |
| default            | browser UI | only `ui` (the browser UI document)    | holds no website data; denies permissions |
| `persist:browsing` | all tabs   | only internal page hosts (`newtab`, …) | cookies, cache, permission handlers       |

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

### Downloads

`will-download` on `persist:browsing` handles downloads. By default files are saved to the
OS Downloads folder. An "Ask where to save" setting is available. Downloads report progress
to the UI, can be cancelled, paused and resumed, and are listed on `dainamo://downloads`.
Downloaded files are never opened automatically.

### Permissions

`setPermissionRequestHandler` and `setPermissionCheckHandler` deny by default.

| Category                 | Permissions                           | Behavior                                                |
| ------------------------ | ------------------------------------- | ------------------------------------------------------- |
| Granted without a prompt | fullscreen, clipboard-sanitized-write | always allowed                                          |
| Prompted                 | media, geolocation, notifications     | UI asks the user (Allow / Block, remembered per origin) |
| Denied                   | everything else                       | rejected in Phase 1                                     |

### Window chrome

Every platform uses `titleBarStyle: "hidden"` plus `titleBarOverlay`, which turns on the
Window Controls Overlay API.

| Platform | Native controls                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------- |
| macOS    | traffic lights, vertically centred in the 40 px strip (`trafficLightPosition`)                        |
| Windows  | caption buttons drawn by the OS in our colors                                                         |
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
  - the sender webContents' registered role (`browser-ui` or `tab`, from
    `contents-registry.ts`)
  - the URL of the sending frame, which must be the sender's current `mainFrame`

  The browser UI must be on its own origin. Tabs only count as `internal:<host>` while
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
  running a KNN query.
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
    synchronously, with change listeners. It has no IPC yet; the settings page (M7) adds it.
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
  - The page map is browsing history, including query strings, so clearing history (M5)
    must clear it.
- **Repositories** expose `Promise`-returning interfaces even though the current
  implementation is synchronous. Phase 5 workloads (FTS, embeddings) can then move into a
  `utilityProcess` or worker without changing callers.
- **Phase 1 tables:**

  | Table                              | Contents                                                                                                         |
  | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
  | `settings`                         | key → JSON, validated by the shared settings schema (M4)                                                         |
  | `history_visits` + `history_urls`  | visit log and per-URL aggregates                                                                                 |
  | `bookmarks`                        | `parent_id` already exists for folders; the Phase 1 UI is a flat list                                            |
  | `shortcuts`                        | new-tab shortcuts                                                                                                |
  | `favicon_images` + `favicon_pages` | icon bytes by icon URL, and each page's icon (M4); served same-origin as `/_favicon?url=…` on each internal host |
  | `session_tabs`                     | per-window ordered tabs with serialized navigation history, restored with `navigationHistory.restore()`          |

- **Secrets** (Phase 2 API keys): encrypted with `safeStorage` and stored as ciphertext. On
  Linux, if `safeStorage.getSelectedStorageBackend()` returns `basic_text`, the app refuses
  to store secrets and explains why rather than silently storing them weakly.

## AI infrastructure (seams only in Phase 1)

`src/core/ai` defines provider-agnostic types, with no implementations:

- `ModelProvider`: `listModels()`, `capabilities(model)`, and
  `chat(request, { signal }) → AsyncIterable<ChatEvent>`
- `ChatEvent`: text deltas, tool calls, usage, errors
- `ModelCapabilities`: streaming, tools, vision, context window

`AbortSignal` handles cancellation throughout. Providers such as Ollama, llama.cpp,
LM Studio, OpenAI-compatible endpoints, OpenAI, Anthropic and Gemini will be adapters behind
this interface. They run in the main process (or a utility process), never in a renderer,
so API keys never reach a renderer.

The AI sidebar is a React panel in the browser UI with a placeholder state. Its open/closed
state and width are part of the layout insets, so a real chat view can drop in later
without restructuring.

## Browser automation (seams only in Phase 1)

Agents will reach the browser **only** through a typed tool layer, for example
`page.readText`, `page.accessibilityTree`, `page.screenshot`, `tab.open`, `input.click`.
That layer runs in main and checks every call against a permission policy. Low-level access
uses each tab's `webContents.debugger` (Chrome DevTools Protocol attached in-process).
**No remote debugging port is ever opened.** Page content is untrusted data and never
becomes instructions. Sensitive actions need explicit user approval (see
[security.md](security.md)).

## Design system

- **Tokens** are CSS variables (`--surface-0…3`, `--border`, `--text`, `--text-muted`,
  `--accent`, …) consumed through Tailwind v4 `@theme`. Dark is the default. A light theme
  is just another token set.
- **Palette:** near-black and charcoal surfaces, hairline borders
  (`rgba(255,255,255,0.08)`), restrained shadows, and an orange accent sampled from the logo.
- **Typography:** the platform UI font (SF Pro, Segoe UI Variable, or the system sans on
  Linux), so the app feels native. No bundled web fonts.
- **Icons:** Lucide for all icons, at consistent stroke and size.
- **Motion:** short, purposeful transitions only (tab open/close, sidebar).
