# Security model

Dainamo renders arbitrary websites and will later let AI agents act in the browser. Security
is a foundational constraint. These invariants apply to every change.

## Trust zones

| Zone                                        | Trust                    | Can reach                                                     |
| ------------------------------------------- | ------------------------ | ------------------------------------------------------------- |
| Main process                                | trusted                  | everything                                                    |
| Browser UI (`renderer/chrome`)              | trusted, still sandboxed | `chrome` IPC surface only                                     |
| Suggestion overlay (`renderer/suggestions`) | trusted, sandboxed       | two `suggestions` channels: read its rows, report a click     |
| Internal pages (`dainamo://<host>`)         | trusted, sandboxed       | the IPC channels allowed for that host                        |
| Web content (all other origins)             | **untrusted**            | nothing. No preload API, no IPC                               |
| AI model output / page text sent to models  | **untrusted data**       | nothing directly. Only via permission-checked tools (Phase 4) |

## Invariants

### Renderer configuration (all webContents)

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `webSecurity: true`.
- No `allowRunningInsecureContent`, no `experimentalFeatures`, and no `<webview>`
  (`will-attach-webview` is always prevented).
- The global `app.on("web-contents-created")` hook applies a deny-by-default
  `setWindowOpenHandler` and navigation guards to every webContents.
- Spell checking is on only on macOS, which checks with the local OS spell checker. On
  Windows and Linux Chromium would download Hunspell dictionaries from a Google CDN, so
  `spellcheck` is false and every session is switched off as Electron creates it (no
  languages, checker disabled, dictionary URL on loopback; D-038). That no download starts
  there is unverified.

### IPC

- Every channel is declared in the shared contract with a schema and allowed surfaces.
- Handlers check `event.senderFrame`. It must be a top-level frame, its origin must be
  allowed for the channel, and the payload must pass schema validation.
- Preloads never expose `ipcRenderer`, Node APIs, or a generic channel-name invoke.
- History and bookmarks (M5) are browsing data, so their channels are narrow:
  - `history:*` (query, delete an entry, clear a range): `dainamo://history` only.
  - `bookmarks:list`: `dainamo://bookmarks` only. `bookmarks:update` and
    `bookmarks:remove`: that page and the browser UI's bookmark editor.
    `bookmarks:bookmark-tab` (the star): the browser UI only; it takes a tab id and the URL
    the UI shows, and main bookmarks that tab's committed page only if it is that URL.
  - Bookmark folders and export (D5): `bookmarks:list-folder`, `get-contents`,
    `create-folder`, `add` and `export-html` are `dainamo://bookmarks` only. `get-folders` and `move` also serve the
    star's folder picker in the browser UI (a move from there is the only thing that sets
    the default folder). The bar's channels (`get-bar`, `open`, `show-folder-menu`,
    `show-bar-overflow`, `show-context-menu`) are the browser UI only. Every id is checked
    in main (a folder where a folder is needed, no roots moved or deleted, no cycles, depth
    and count bounds); the bar opens bookmarks **by id**, and main reads the URL and opens
    only http(s).
  - Drops (D9, D-075): `bookmarks:drop` serves the browser UI and `dainamo://bookmarks`;
    `list-subfolders` the page only. From the browser UI the target must be the bar root
    or a folder on the bar (main refuses deeper targets); the page may only move
    bookmarks. A tab source is a tab id of the **sender's own window**, and main bookmarks
    that tab's committed page, never a URL the UI supplies. `tabs:drag-over-own-window`
    (browser UI only) answers from main's own pointer reading and window order, and so
    does the `tabs:drag-over-own-window-changed` event (D-086).
  - Bookmark drags between windows and surfaces (D12, D-084): `bookmarks:drag-start
{id, token}` and `bookmarks:drag-end {token, settled}` serve the browser UI and
    `dainamo://bookmarks` only. A drop source `{kind: 'registered', token}` moves the
    bookmark main recorded for that token; the token is a version 4 UUID (zod), unknown
    tokens are refused, a token is used once, never reassigned while live, dropped with
    its sender (destroyed, or its main frame loading another document), and expires 60 s
    after the drag started, at once when its sender reports it settled (dropped in the
    sender itself, or cancelled), or else 2 s after its sender's `dragend`. The browser UI
    can register only direct children of the bar root. Only the sender that registered a
    drag can end it. The surface rules of
    `bookmarks:drop` apply unchanged.
  - `pages:open-url`: `dainamo://history` and `dainamo://bookmarks` only, and only http(s)
    URLs, re-checked in main.
  - Importing (D8): `import:list-browsers`, `import:start`, `import:state`,
    `import:cancel` and the `import:progress` and `import:finished` events are
    `dainamo://settings` only. `import:start` takes a source
    from a fixed list, an opaque profile id (at most 64 characters, re-resolved by main;
    never a path) and two booleans.
  - Web content has no bridge at all, and other internal pages get `[forbidden]`. Unit tests
    and an e2e test cover both; a mutation test (granting `history:*` to settings) made both
    fail.
- The new-tab page's channels (M6) are `dainamo://newtab` only (since M7 the preference and
  wallpaper channels are shared with `dainamo://settings`, D-025):
  - `newtab:navigate` navigates the page's own tab (never another tab id), classified in
    main like address-bar input, so the same refusals apply.
  - `newtab:set-preference` writes only `newTab.showShortcuts`, `newTab.showAiElements` and
    `newTab.showWallpaper` (a zod enum), booleans only.
  - `shortcuts:*` accept only http(s) URLs (re-normalised in main by `shortcutUrlOf()`,
    credentials dropped), titles of at most 64 characters and at most 24 shortcuts.
  - `newtab:choose-wallpaper` takes no arguments: main opens the native file dialog, so the
    page can never name a file to read. One native file dialog per window at a time,
    shared with the settings page's folder dialog (`dialog-guard.ts`).
  - `search:get-engine` is also open to the new-tab page, and `pages:open-url` to its tiles.
  - Web content has no bridge; other internal pages get `[forbidden]` (unit and e2e tests;
    granting `shortcuts:list` to settings fails both).
- The settings page's channels (M7, D-025) are `dainamo://settings` only:
  - `settings:set` accepts only the keys in `PAGE_SETTABLE_SETTING_KEYS` (a zod enum, so
    `__proto__` and unknown keys are refused) and validates the value with that key's own
    schema in main; custom search templates must be http(s) with `%s` once.
  - `downloads.directory` is not page-settable: it is only ever set from a native folder
    dialog opened by main (`settings:choose-download-directory`, no arguments, one dialog
    per window at a time, whichever page or channel asks: an e2e test opens one from
    settings and is refused a second from settings and from the new-tab page).
  - `settings:clear-browsing-data` only clears the tabs' `persist:browsing` session and
    history; the browser UI's default session is never cleared (e2e test).
  - Settings also shares the new-tab page's preference and wallpaper channels and may call
    `pages:open-url` (its project link). It still cannot navigate through
    `newtab:navigate`, use shortcuts, history or bookmarks, or load the wallpaper image
    (cross-host).
  - Events go only to targets whose surface main resolves like an IPC sender:
    `settings:changed` to settings pages, `search:engine-changed` to browser UIs.
  - Every other internal page and the browser UI get `[forbidden]` (unit and e2e tests;
    granting `settings:set` to the new-tab page fails both). The event broadcast is
    unit-tested with the real surface resolver, including a throwing target ahead of a
    receiving one.
- **Pages cannot fill the profile through history (D-022).** Visits are recorded from
  main-frame commits a page controls (pushState, replaceState, self-navigation), so each
  tab's `VisitTracker` bounds them: URLs over 8192 characters are never stored, replaceState
  updates its entry's visit, pushState bursts coalesce into one visit, and past 60 new
  visits a minute or 600 an hour each commit replaces the tab's last visit. Unit and e2e
  tests flood pushState/replaceState and an 8 KB+ URL; disabling the coalescing or the
  length check fails them.
- **No credentials are stored.** History and bookmark URLs go through `historyUrlOf()` /
  `bookmarkUrlOf()`, which drop `user:password@` (and, for history, the fragment, which can
  hold OAuth tokens). Chromium does commit credentialed URLs, so this matters; an e2e test
  checks it.

### Navigation

- Web content cannot navigate, redirect, open popups or frame into `dainamo://` or
  `file://`. `src/shared/security/navigation-policy.ts` is a pure, tested policy:
  - Renderer-initiated navigations may go to `http(s)`.
  - Main-frame `dainamo://` is allowed only from another internal page.
  - `about:blank` and `about:srcdoc` are allowed.
  - `data:` is allowed only in subframes.
  - Known external schemes are handed to the confirmation flow (M3).
  - Everything else is denied.
  - Server redirects may only lead to `http(s)`.
- The browser UI webContents can never navigate away from itself.
- `window.open` and `target=_blank` open a **tab**, never a new native window.
  - Only `http(s)` and `about:blank` targets are allowed.
  - Popups are rate-limited per popup chain and per window. The features string is ignored.
  - Popup tabs get `secureWebPreferences()`, verified by e2e test.
  - Popups opened from internal pages get no `window.opener`.
- The browser UI can only open tabs on `isOpenableUrl()` targets: http(s),
  `about:blank` and known internal pages. It can never open `file:`, `javascript:`,
  `data:` or `dainamo://ui`.
- External protocols need user confirmation before `shell.openExternal`.
  - Only allowlisted schemes are accepted: `mailto:`, `tel:`, `sms:`, `facetime:`,
    `zoommtg:` and `msteams:`.
  - The confirmation is a prompt bar drawn by the browser UI outside the page, so pages
    cannot spoof or click it.
  - Only one request is pending per tab, with a cooldown after each answer.
  - "Open" has a 750 ms activation delay against clickjacking.
  - `window.open` to external schemes is denied.
  - `src/main/navigation/external-apps.ts` is the only caller of `shell.openExternal`, and
    it re-checks the allowlist.
- Address-bar input goes through `classifyInput()` and `isOpenableUrl()` in the main
  process. Typed `file:`, `javascript:`, `data:` and `dainamo://ui` input is refused.

### Favicons

Electron does not fetch favicons. `src/main/tabs/favicon-loader.ts` fetches the URLs a page
declares, from the main process, so a page chooses these requests. They are made as weak
as possible:

- **No cookies and no referrer:** `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`.
  Otherwise a page could make credentialed requests to any site, bypassing SameSite.
- **No private-network targets:** loopback, private, link-local and `.local` hosts are only
  fetched when the page itself is on such a host. Hostnames are not resolved, so this
  narrows what a page can reach but is not a network boundary (DNS rebinding).
- **Size and type limits:** images of at most 100 KB, enforced while streaming the body,
  with at most 4 candidates per page and a 5 s timeout.
  - A page changing its icon cancels the previous fetch.
  - Only definitive results are cached; network errors are not.
- **Delivery:** results reach the browser UI as `data:` URLs. SVG in an `<img>` cannot run
  script.
- **Storage:**
  - Icons are stored in the profile database with their type, which is checked again when
    served.
  - Page keys drop credentials and fragments but keep query strings, as Chrome does. They
    are browsing history and are cleared with it: deleting history entries or a time range
    deletes the favicon links of pages that left history (bookmarked pages keep theirs),
    then unused icons. An e2e test checks the icon is gone after deletion.
  - A page cannot fill the disk by cycling its icon. Writes are capped at 30 / 2 MB a
    minute across tabs, and the store at 32 MB / 5,000 pages. An e2e test floods icons and
    checks this.
- **Serving to internal pages:** `dainamo://<internal host>/_favicon?url=…` exists only on
  internal page hosts, in the tabs' session.
  - Web pages can't read it: the internal request gate blocks web → `dainamo:` requests,
    and the response is `Cross-Origin-Resource-Policy: same-origin`. An e2e test covers
    this.
  - Opened directly as a document, an icon gets
    `default-src 'none'; style-src 'unsafe-inline'; sandbox`, so an SVG can't run script
    and has an opaque origin.

### New-tab wallpaper

The wallpaper is a file the user picks, shown on a privileged page (D-024):

- **Only the user chooses it:** the path comes from `dialog.showOpenDialog` in main.
- **Only raster images:** PNG, JPEG, WebP or AVIF, recognised by magic bytes (never the
  extension; SVG, HTML and anything else is refused), at most 15 MB (read bounded by the
  limit, so a growing file cannot exceed it). The file is opened with `O_NONBLOCK` and
  checked on the open handle to be a regular file, so a FIFO or device, even one swapped in
  for the chosen path, cannot block a thread or be read. The bytes are sniffed again when
  served.
- **Copied, not referenced:** written to `<userData>/profile/wallpaper/image` through a
  temporary file and a rename.
- **Served narrowly:** `dainamo://newtab/_wallpaper` only, with `Content-Security-Policy:
default-src 'none'; sandbox`, `nosniff` and the internal
  `Cross-Origin-Resource-Policy: same-origin`. The internal request gate blocks web pages;
  other internal pages' CSP (`img-src 'self'`) blocks them cross-host. e2e `<img>` probes
  from a web page and from `dainamo://settings` fail (and a web page's `fetch`) while the same
  `<img>` loads on the new-tab page.
- **Not a history leak:** untouched default shortcuts do not keep favicon links after history
  is cleared (D-023), so their tiles cannot reveal which defaults were visited.
- **Decoding** happens in the sandboxed tab renderer. A huge-dimension image could use a
  lot of that renderer's memory; this is not bounded beyond the file size.

### TLS and certificates

- Certificate errors are rejected (`certificate-error` → `callback(false)`, logged). The tab
  shows an error panel with no option to proceed, as verified by e2e test against a
  self-signed HTTPS fixture.
- TLS client certificates are never sent automatically. `select-client-certificate`
  declines until a picker exists. Electron's default would silently send the first
  certificate in the store to any site that asks.
- No `certificate-error` handler ever accepts an invalid certificate.
- No `--ignore-certificate-errors` flag or equivalent.

### Permissions

Deny by default (D-032; details in architecture.md, "Permissions").

- **Promptable:** geolocation, notifications, camera and microphone, and local network
  access (D-060, its own section below). Screen capture goes through its own picker and is
  never remembered (D18, its own section below). Fullscreen and
  sanitized clipboard writes are granted; everything else (MIDI, devices, idle detection,
  …) is denied without a prompt, and `setDevicePermissionHandler` refuses all devices.
- **Only secure top-level origins** may ask: https, or http on localhost, `*.localhost`,
  `127.x` and `[::1]`. Internal `dainamo://` pages, the browser UI (its default session
  denies everything) and webContents that are not tabs get nothing.
- **Iframe policy:** prompts and decisions are keyed by the top-level origin. A frame on
  that origin shares its decision; a **cross-origin frame is denied without a prompt**,
  even with `allow="…"` and even if the top-level site is allowed, so an embed can neither
  borrow the site's name in the prompt nor its stored answer. The check handler applies
  the same rule.
- **The prompt** is drawn by the browser UI above the content area, never over the page,
  with the origin as plain text. A long host is cut **from the left**, never at its end,
  so `accounts.google.com.….evil.example` shows `…evil.example` (e2e test with a 200-char
  host; the external-app prompt does the same). Allow is not focused (a stray Enter grants nothing) and
  ignores clicks briefly after appearing and after the window regains focus
  (clickjacking). One prompt per tab: other requests while it shows are denied and not
  remembered; a navigation starting or committing, a crash or closing the tab dismisses
  it unanswered, so a prompt raised by a page that is leaving never shows over the next
  one. An answer names the tab and the request id, so a stale answer cannot grant a newer
  request, and it is dropped unless the tab still shows the prompt's origin.
- **Remembered** per origin+permission (allow and block) in `site_permissions`, at most
  2,000 rows; Settings → Privacy lists and revokes them. **"Clear browsing data" does
  not clear them** (nor zoom levels); revoking in Settings is the way. The check handler grants only a
  stored allow, so `navigator.permissions` never reports more than was granted (Electron
  reports undecided permissions as `denied`).
- **IPC:** `permissions:resolve-request` is browser UI only; `permissions:list` and
  `permissions:revoke` (origin re-checked with `isPermissionOrigin`, at most 300
  characters) are `dainamo://settings` only. Unit and e2e tests cover allowed and refused
  surfaces; removing the cross-origin frame check fails the policy unit tests and the
  iframe e2e test.
- **macOS:** the packaged app's `Info.plist` has camera, microphone and location usage
  descriptions (M10); without them macOS would refuse devices the user allowed here.
  Whether macOS then prompts and grants was not exercised (no e2e media device).

### Screen sharing (D18)

`getDisplayMedia()` gets a screen, a window or a tab only through Dainamo's picker, one
explicit choice per call (D-155–D-159).

- **Who can ask:** a tab whose top-level page is a secure web origin. The request must come
  from the top frame or a same-origin frame (its URL and its real origin, so a sandboxed
  frame's opaque origin is refused in both phases), while the tab is shown in its focused window,
  with fresh user activation (read in isolated world 1118, then checked again on Electron's
  display-media request). Internal pages, the browser UI, overlays, hidden renderers,
  cross-origin iframes, background tabs, unfocused windows and a page that cancelled less
  than 3 s ago are refused without a picker. A second request while a window's picker is
  open is refused.
- **What the user sees:** a panel in the browser UI, never over the page, naming the
  requesting origin as text (`OriginText`, cut from the left). It lists screens and windows
  (thumbnails; names cleaned of control, bidi and zero-width characters and bounded) and
  shareable tabs. Cancel has focus; Share is off until a row is chosen and the activation
  delay has passed. While sharing:
  - a bar names the kind, the origin and the source, with "Stop sharing" and the
    always-visible note that Stop reloads the page;
  - the tab shows a badge;
  - a shared tab shows a badge and, when shown, "This tab is shared with `<origin>`" with
    Stop.
- **Never offered:** private windows' own windows (to any page; no window at all if one
  cannot be matched), tabs of another session
  (a regular page never sees a private tab, nor the reverse), the asking tab itself,
  internal pages. Tab audio only if the page asked and the box stays ticked; system audio
  never.
- **No remembered grants:** nothing is stored. The `display-capture` permission request goes
  to screen sharing, never to the site permission prompt or `site_permissions`, and the
  check handler always answers `false`. Each call asks again; there is no "Always allow".
- **One answer, only for what was offered:** the IPC (`screen-share:*`) is browser UI only,
  zod-bounded and per sender window. Share and Open System Settings need a focused
  window. The UI names an opaque row id main minted for that request, and any other id is
  rejected. A request ends after one answer, after 2 minutes, or when its window closes,
  its page leaves or crashes, or its tab is hidden or moves to another window. A tab row
  that shows another page by the time of the choice is refused.
- **Legacy capture:** a `getUserMedia({ chromeMediaSource: 'desktop' })` request would
  capture without the display-media handler. It is only granted after the user picked a
  source. When Electron's grant does not call the handler synchronously, the page's
  renderer is stopped at once. On Linux its process is also killed, because
  `forcefullyCrashRenderer` is only an IPC there. The tab then says the page was stopped
  for trying to capture the screen. Same-site tabs in that process stop too.
- **Ending:** a share ends when the page navigates, reloads or crashes, when the tab closes,
  when the user presses Stop, or when a shared tab leaves the origin it showed (Electron
  captures a webContents across navigations; same-origin navigations go on).
  - Stop reloads the page, because Electron 45 cannot stop a capture.
  - That reload is the user's Leave: a `beforeunload` cannot keep the page.
  - The indicator can outlive a share the page stopped itself, but never the reverse
    (D-158).
- **macOS:** without Screen Recording permission nothing is listed. The picker explains
  where to allow it and opens that System Settings pane by a fixed address. It never tries
  to work around TCC.
- **Private windows:** same flow; nothing is stored; logs go through the private logger.
- **Tests:** `DAINAMO_E2E_SCREEN_SOURCES` (fake sources, or the missing permission) works in
  unpackaged builds only; the packaged smoke test checks it is ignored. These are
  mutation-checked:
  - granting a refused request;
  - accepting an id that was not offered;
  - hiding the bar;
  - not ending a share when the shared tab leaves its origin;
  - Stop without the Leave bypass.

### Local network access (D6)

A public website may not reach this machine or the local network unless the user allowed
that site (D-060, D-061). Main enforces it in the browsing sessions' single
`onBeforeRequest` listener (`src/main/security/request-gate.ts` →
`src/main/permissions/local-network-gate.ts`) and, for connected addresses, its single
`onHeadersReceived` listener, for http, https, ws and wss requests from regular and private
tabs alike.

- **Local targets:** loopback (`127/8`, `::1`, `localhost`, `*.localhost`), private and
  special IPv4 ranges, IPv6 ULA/link-local/site-local/multicast, IPv4 embedded in IPv6,
  `.local`, `.internal`, `.lan`, `.home.arpa` and single-label names
  (`src/shared/security/local-network.ts`).
- **Resolved and connected addresses (D10, D-078):** a public host name that resolves or
  connects to any of those addresses is a local target too.
  - **Before sending:** a gated request (a public page without a stored allow: in practice
    nearly every request a public page makes to another host name) waits for
    `session.resolveHost`, called for every such request. Dainamo keeps no answer cache;
    Chromium's host cache keeps answers for their DNS TTL. A local answer is judged before
    anything is sent. A lookup over 10 s counts as local, and so does a name that does not
    resolve, for WebSockets.
  - **On the response:** every response from a public name is checked again by the address
    it actually came from (`onHeadersReceived`'s `ip`) and cancelled, or held for the
    prompt, before the page sees it. This defeats DNS rebinding for http(s).
  - **Proxies:** names whose route starts with a proxy (`session.resolveProxy`, cached per
    origin 10 s, dropped on wake) are not looked up beforehand (no DNS leak past the proxy).
    The connected-address check stays on whenever a direct connection is possible: an `ip`
    that is one of the proxies' addresses is not judged, any other is. An unknown route
    counts as direct.
- **Requesters by document address (D-079):** a page whose name is public counts as a local
  page when its origin's documents in this tab came from a local address (an intranet site
  under a public name). Requests without a tab (service workers) use the same record kept
  per session.
  - **Public is sticky:** once a document of an origin came from a public address, the
    origin stays public.
  - **Local is lost for good** when any response of the origin (except WebSocket
    handshakes) comes from a public address, through a proxy or with no address (a service
    worker), or when a document of it commits without its own response having come from a
    local address.
  - A public page's top-level navigation to its own origin on a local address (rebinding)
    is refused unless allowed.
- **Who is gated:** requests whose initiator origin is public. Local pages (and `file:`
  initiators, which tabs cannot load today) may reach local targets; internal pages and
  browser-initiated navigations (typed addresses, bookmarks, restore) are not gated. An
  **opaque initiator (`"null"`: sandboxed, `srcdoc`, `data:` frames) counts as public**,
  even on a local page, so a third-party frame cannot create one to borrow the page's
  access (e2e-checked); only the PDF viewer counts as the page it shows a PDF in.
- **Asking:** the prompt bar, at most once per page load per origin. The first request
  waits for the answer; others meanwhile are cancelled, never queued. If another prompt
  (geolocation, …) is showing, the request is cancelled without using up the page's one
  prompt. Allow and Block are remembered per origin (in memory for private windows) and
  revocable in Settings → Privacy. As with other permissions (D-032), there is no embargo
  after repeated dismissals: the page may ask again on each page load. Cross-origin frames, plain-http public pages (not a secure context, D-032) and
  service workers (no tab) are refused without a prompt unless the site has a stored allow.
- **Top-level navigations** from a public page: GET/HEAD allowed (the user sees the
  destination), other methods (a form POST into a router) cancelled unless allowed (D-061).
- **Fail closed:** a throwing gate cancels the request; malformed IPv6 hosts count as local.
- **Tests only:** `DAINAMO_E2E_PUBLIC_ORIGINS` lets e2e tests treat a loopback fixture origin
  as public. Packaged builds ignore it (`app.isPackaged`); it accepts at most 8 exact
  http(s) origins. `DAINAMO_E2E_REBINDING_HOSTS` (also ignored when packaged, at most 8
  names) makes the pre-connection lookup report a public address for listed names, to test
  the connected-address check (D-080).

**Limits:**

- **DNS rebinding sends the request before it is caught.** With a TTL-0 name, the lookup
  before sending and the connection's own lookup are separate queries, and the DNS server
  can answer public to the first and local to the second. Only the response is then
  withheld: a blind request (a GET or POST with side effects on a router) still reaches the
  device. Public DNS records for LAN hosts and `/etc/hosts` entries are caught before
  sending. Chromium's own Local Network Access checks stay **off in Electron 45** whatever
  the feature flags (observed: policy `Allow`, D-080).
- **WebSockets** get only the check before sending: their handshake responses carry no
  connected address (observed), so a WebSocket that wins the TTL-0 race is not caught.
- **Proxies:** names whose route starts with a proxy are judged by name before sending.
- **Document records:** a commit reaches main by a different path than the new document's
  first requests, so a service-worker-served document's very first request could in theory
  still see its origin as local (not observed). A local response that turns into a download
  stays verified until that URL next commits. Intranet sites whose pages or scripts a
  service worker serves lose their local status.
- Rebinding through a cross-origin top-level navigation (site A has site B send a window A
  can script to A's rebound name) is not caught: top-level GETs stay allowed (D-061, D-079).
- **Cost:** each gated request waits for a `resolveHost` round trip (0.042 ms when cached)
  plus about 15 µs of gate code; every response makes an extra `onHeadersReceived` round
  trip to the main thread (+0.012 ms per loopback fetch measured). The lookup before sending
  can send DNS queries a load served from the HTTP cache or a reused connection would not.
- WebRTC data channels and other non-HTTP transports are not covered by the gate (WebRTC
  is limited below). WebTransport (QUIC) and `<link rel=preconnect>` (a socket opened
  without a request) may not pass through `onBeforeRequest`; unverified. Requests started
  by the browser UI's session are not website requests and are not gated.
- Top-level GETs from a public page into the local network are allowed (D-061). The local
  page they land on is not gated, so an XSS on, say, a router's admin page has full local
  network access.
- A local page's own sandboxed or `srcdoc` frames are refused too (opaque initiators).
- The prompt names the top-level site; an allowed site's same-origin frames share its
  answer.
- Windows and Linux were never run.

### Ad and tracker blocking (D15)

Filter lists decide which requests a tab may make and which elements are hidden. Lists are
data from a third party (EasyList and EasyPrivacy, D-096) and are treated as untrusted:
they can block and hide, never run code.

- **What is matched where (D-095):** the tab sessions' single `onBeforeRequest`
  (`src/main/security/request-gate.ts`) asks the blocker (`src/main/adblock/request-blocker.ts`)
  after the `dainamo:` check and **before** the local network gate. A blocked request is
  cancelled there; anything else goes on to the local network gate unchanged, which still
  decides alone whether a public page may reach this machine. Blocking fails open (a
  matcher error, or a blocker that throws, blocks nothing and the request goes on to that
  gate); the local network gate still runs and fails closed as before.
- **Never blocked:** top-level navigations (including download links), requests the
  browser starts (no initiator: typed addresses, bookmarks, favicons), a context-menu
  download the user asked for (type `other`, for a URL with an unexpired user grant in the
  tab's download budget), `dainamo:` pages and
  everything they load, the PDF viewer's requests, and every session other than the tab
  sessions (browser UI, import sandbox, list downloads). Blocking is off for sites the
  user allowed and when the master switch is off.
- **Element hiding is CSS only (D-098):** `insertCSS` with the user origin, main frame
  only. A read-only script in isolated world 1095 reads class names, ids and link targets
  (bounded, validated in main) to choose generic rules; it writes nothing. **No scriptlets,
  no list-supplied JavaScript, no procedural selectors, no HTML filtering, no `$csp`
  rules, no redirect resources, no list-supplied CSS**: `:style()` rules are dropped and
  main writes the CSS itself from selectors that cannot close a rule or open another
  (`isSafeSelector`: no `{ } ; @ < /` outside quotes, no backslash, balanced brackets and
  quotes), so the only declaration that reaches a page is `display: none !important`.
  List regular expressions are bounded (at most 256 characters and 1,000 rules, no
  backreferences or nested quantifiers) because they run on main for every request. So a
  malicious or compromised list update cannot run code in pages, inject styles or stall
  main; it can at most block or hide too much (the user can allow the site or turn
  blocking off). These rules are applied at build time, in the parser process and again
  by main on every downloaded engine (D-098).
- **What list updates send (D-096):** nothing unless Settings → Privacy → "Update the
  filter lists daily" is on (off by default). Then at most once a day: one GET per list to
  `https://easylist.to/easylist/easylist.txt` and `…/easyprivacy.txt`, through an
  in-memory partition used for nothing else, without cookies, credentials or cache,
  redirects refused. No identifier, browsing data or exception is sent; the server sees
  the IP address, a User-Agent and the two requests. Private windows make no requests of
  their own. Downloads are bounded (8 MB, 60 s), must be UTF-8 text with the expected
  header, title, version and 1,000–500,000 rules, are parsed in a utility process, and are
  stored with an atomic rename only after the result deserializes and passes main's rule
  checks. A failure keeps the current engine.
- **Trust model for downloaded lists (D-096):** the source is trusted as far as TLS
  authenticates easylist.to (lists are not signed). The parser is memory-safe JavaScript
  in a utility process **without an OS sandbox** (D-087: a utility process keeps the
  user's file access), forked with an empty environment and given nothing but the list
  texts; import parsing, which reads arbitrary user files, is in a sandboxed renderer
  instead. Main treats the parser's answer as untrusted: it deserializes it itself (the
  engine's internal checksum is computed by the parser and proves nothing about its
  content), re-checks every rule, and only then stores and uses it. Deserializing costs
  main about 76 ms at startup and after each update (D-095).
- **Exceptions (D-097):** the browser UI names one of its window's tabs; main reads the
  site (host name) from the tab, so no renderer names a site. Settings removes exceptions
  by a validated host name (`internal:settings` only). Private windows keep their
  exceptions in memory only; without that in-memory list a private tab gets no exceptions
  at all (fails closed), never the profile's.
- **Test overrides (D-099):** `DAINAMO_E2E_FILTER_RULES` and `DAINAMO_E2E_FILTER_LIST_URLS`
  (loopback http only) are read only by unpackaged builds; the packaged smoke test checks
  that the packaged app ignores them.

### WebRTC (D6)

Every webContents gets the WebRTC IP handling policy `default_public_interface_only`
(`src/main/security/hardening.ts`, D-062): no host candidates for private addresses, only
the default route's interface. Pages cannot read LAN, VPN or unique-local IPv6 addresses
(e2e: no `typ host` candidates; on a host without a LAN interface that check alone would
pass anyway, so the e2e test also reads the policy). Trade-off: peers on the same network
with no STUN/TURN server cannot connect directly; calls through STUN/TURN were not tested
against a real service. **Not covered:** a page can add crafted remote ICE candidates with
LAN addresses, so WebRTC still sends STUN binding requests to them (a reachability probe)
outside the request gate.

### Keyboard shortcuts

- Browser shortcuts are handled in main from `before-input-event` on the browser UI and
  every tab (adopted popups included), before the page sees the key. A matching key is
  consumed with `preventDefault()`, so **a page cannot block or observe a reserved
  shortcut** (D-030). Reserved: every binding in `src/main/commands/bindings.ts` except
  Esc (stop), which also reaches the page, and, on macOS only, the **page-first** find keys
  (Cmd+F, Cmd+G, Shift+Cmd+G), which the page gets first and may keep; the browser's find
  runs only for a key the page did not handle (D-037). On Windows and Linux the find keys
  (with F3 and Shift+F3) are reserved. Everything else, including Cmd/Ctrl+S, P, A, C, V,
  X, Z, reaches the page, as does every key during an IME composition.
- Close Tab does not repeat while held, so a held Cmd/Ctrl+W cannot close every tab and
  then the window.
- Commands take no input from the page; they act on the window's active tab.
- Internal pages cannot run commands. The new-tab page reaches the sidebar only through
  Ask AI (`newtab:ask-ai`, see "AI chat and model output"); `sidebar:*` channels are browser
  UI only.

### Downloads

- Files are never opened automatically, and the browser offers no "open file" action
  (D-027). The save location is the configured folder or one the user chose in a native
  dialog.
- A completed download is marked as coming from the internet before it gets its final
  name: `com.apple.quarantine` on macOS, the `Zone.Identifier` Mark-of-the-Web on Windows
  (untested), so the OS checks it when it is first opened. Linux has no such mark. A
  marking failure is logged and the file kept.
- Downloads are written under a partial name and renamed on completion, so a cut-off
  download never looks complete; leftovers are deleted at startup.
- Pages cannot start downloads in a loop: one per tab until the user acts, three per click
  or key press (D-028). Save dialogs are limited per window.
- Server-suggested names are untrusted: only a sanitized last path component is used
  (no `..`, separators, control, bidi or zero-width characters, leading dots or Windows
  device names). An existing file is never overwritten, except one the user picked in the
  save dialog, which asked them to confirm replacing it.
- Download channels belong to `dainamo://downloads` only and take a download id, never a
  path. "Show in folder" reveals only the path main stored for a completed download.
  The browser UI receives only an aggregate progress summary.
- Stored download URLs have credentials removed; `data:` URLs are stored as the scheme
  alone.
- **Not in Phase 1:** no dangerous-file-type warnings and no Safe Browsing or other
  reputation checks. Chromium's own checks in Electron are not relied on. Executables are
  saved like any other file (never run).

### Private windows (D4)

- A private window's tabs use an in-memory partition (`dainamo-private-<n>`), cleared and
  replaced when the last private window closes (D-049). It is set up by the same
  `setupBrowsingSession()` as the regular session, so permission handling, the request
  gate, the page protocol and downloads cannot differ; its unit test asserts both kinds
  install the same handlers, and `browsing-session-guard.test.ts` fails if session
  handlers are installed anywhere else. Everything app-wide (TLS, client certificates, HTTP auth,
  navigation and window-open guards, `secureWebPreferences()`) applies unchanged.
- Nothing about private browsing is written to the profile: no history, typed counts or
  favicons, no saved session, no permission decisions, no downloads list (D-051). Only
  downloaded files and bookmarks the user adds reach disk; a downloaded file's
  internet mark names no source (no Windows `HostUrl`, no macOS "where from"). "Add to
  Dictionary" is not offered. Private closed tabs never reopen in a regular window.
- Private windows never read the profile either where a site could notice: their favicon
  loader has no store, so a stored icon can never be served without asking the site.
- Logs about private windows show `[private]` instead of page addresses and file names,
  at any depth and inside error messages (see "Logging URLs").
- The private session serves only `dainamo://newtab` and `dainamo://downloads` (D-050).
  Pages that show or change the profile open in a regular window.
- Private mode does not hide the user from websites, their network or their ISP; the
  private new-tab page says so.

### Links from other apps (D4)

- URLs from `open-url`, the command line and `second-instance` are untrusted input: at
  most 20 per event, each at most 8192 characters, http(s) only, no credentials, and
  through the navigation policy. Refusals are logged at debug with the reason, never the
  URL. Accepted URLs open in a regular window, never a private one (D-052).
- `open-file` is refused: tabs never load `file:` URLs.
- Only packaged builds can register as the default browser; development and e2e runs
  refuse in main, not only in the UI. On Windows nothing is registered: the button opens
  the fixed `ms-settings:defaultapps` page, the only non-web URL main hands to the system.

### Tab groups, dragging and per-site mute (D7)

- Tab dragging between windows trusts no renderer coordinates for anything but where to
  drop: the browser UI reports its strip layout (bounded: at most 2,000 finite items) and
  that a drag of one of **its own** tabs or groups started; main reads the pointer from
  `screen`, picks the target window itself and moves tabs only between windows of the same
  kind (private ↔ regular is refused, D-048). Every drag channel is browser-UI only and
  acts on the sender's window. A drag that never ends is cancelled after 2 minutes.
- Group names are untrusted text: cleaned in main (controls, bidi and zero-width
  characters removed, 50 characters) and shown as React text; in native menus through
  `menuLabelText`. Group colours are a closed set of tokens.
- Muted sites are stored as origins only (http(s), no path or credentials); private
  windows keep theirs in memory (`createPrivateMutedSites`) and never write the profile.
  Only dainamo://settings can list or remove them.
- The discard test hook exists only in unpackaged builds and only in main
  (`globalThis`), never on a preload bridge.
- Discarding keeps tabs the user typed into: a tab records only that a typing key event
  reached its page (a boolean, reset on the next document), never which keys.

### Tab discarding: asking the page (D11)

- Before discarding a tab, main runs **one fixed script** in the page
  (`UNSAVED_INPUT_SCRIPT`, `src/main/tabs/unsaved-input.ts`; D-082): a constant string
  with no page-supplied or dynamic parts, run with
  `webContents.executeJavaScriptInIsolatedWorld(1081, …)` without a user gesture. World
  1081 is used for nothing else (0 is the page's world, 999 Electron's preload world), so
  page script cannot reach or change the built-ins, prototypes and DOM wrappers the
  script uses; it shares only the DOM. The script only reads: it walks the document, open
  shadow roots and same-origin frames and compares form controls with their defaults. It
  creates one detached `<input>` per changed `<input>` to read its type's sanitized
  default, never inserted into the document. It returns a boolean; main accepts only
  `true`/`false` (`unsavedInputAnswer`) and treats anything else, an error or no answer
  within 2 s as "keep the tab". No page data leaves the page and nothing is logged but
  the tab id. A page can make itself look clean or dirty; either only affects whether its
  own tab is discarded.
- The same world answers one more fixed read, `navigator.userActivation.hasBeenActive`
  (`PAGE_ACTIVATION_SCRIPT`), and a no-op round trip (`PAGE_ROUND_TRIP_SCRIPT`) used to
  wait for a cancelled unload to finish. Internal `dainamo://` pages are never checked.
- Discarding then closes the page with `close({ waitForBeforeUnload: true })` (D-081),
  which runs the page's own `beforeunload` handlers as a navigation away would. **Running
  them gives the page user activation** (sticky, plus ~5 s transient), even if it had
  none (observed in Electron 45.5). So main applies Chrome's gesture rule: an objection
  from a page the user never acted on (no activating input in `input-event` on this
  document, see below) and that had no activation when checked is overruled with
  `preventDefault()`, and the page goes. Only a page the user did use can refuse; it keeps
  the activation it effectively had, without a dialog (Electron shows none by itself).
  Because a background page may still hold transient activation, fullscreen is denied to
  any tab its window does not show, and fullscreen and popups to a tab while its "Leave
  site?" dialog is up. A page cannot trigger a discard: it runs only from the
  memory check in main. "The user acted on" follows Chromium's activation rule
  (`activatesPage`): a mouse button, a key other than a modifier alone or Escape, a touch
  end or tap; the modifier half of Cmd+W does not count.
- **"Leave site?"** (D-081): when a typed address, Reload, Back/Forward, closing a tab, a
  window or the app meets a `beforeunload` objection from a page the user acted on, main
  cancels the action and asks with an asynchronous, window-modal
  `dialog.showMessageBox`: fixed text only ("Leave site?", "Changes you made may not be
  saved."), Leave/Stay, Stay the default and cancel answer. No page text is ever shown,
  and no synchronous dialog blocks main. Leave bypasses only the next objection of that
  tab. A page without the user's input never gets the dialog (its objection is
  overruled), so a page cannot use it to trap anyone; pages the user acted on can delay a
  tab, window or app close by at most 5 s each before they are closed anyway. One dialog
  per window at a time, its tab shown first; a Leave answer expires after 10 s. The OS
  ending the session (shutdown, restart, logout) never shows the dialog: the session is
  saved and the app quits. The dialog's own stub in the e2e tests is the only way it is
  answered without the user.

### Session restore

The saved session (only kept while "Continue where you left off" is chosen) stores each
tab's entry URLs and titles: no page state (form data, scroll position), no credentials in
URLs, and only http(s), `about:blank` and internal pages. The closed-tab stack lives in
memory. Deleting history removes the deleted pages from back/forward lists, closed tabs and
the saved session at once (D-029).

### Content Security Policy (internal pages and browser UI)

The production CSP is sent as a response header by the `dainamo://` protocol handler. It
is defined in `src/shared/security/csp.ts`:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'; object-src 'none'
```

It also requires Trusted Types for scripts (`require-trusted-types-for 'script'`), so
HTML-injection sinks such as `innerHTML` throw.

Internal responses also carry these headers:

- `X-Content-Type-Options: nosniff`
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Resource-Policy: same-origin`. This is defense in depth only: Chromium does
  not enforce CORP for custom schemes.

**Internal request gate:** `src/main/protocols/internal-request-gate.ts` is the actual
control. On each browsing session, the single `webRequest` hook
(`src/main/security/request-gate.ts`, shared with the local network gate, D-060) cancels
every `dainamo://` request except two kinds:

- top-level documents, which the navigation policy already governs;
- subresources requested by a frame that is itself a `dainamo://` page.

The protocol handler cannot tell who is asking, so without this gate any website could:

- embed internal assets, fingerprinting the exact build;
- probe future history-derived endpoints;
- in development, reach the Vite dev server through the proxy (including its
  `/__open-in-editor` endpoint).

Frameless requests are refused as well, because worker-initiated fetches from websites
have no frame. The dev proxy also only forwards an allowlist of path prefixes.

- `Referrer-Policy: no-referrer`

Development uses a looser policy, injected as a `<meta>` tag by the Vite dev server only.
It allows `'unsafe-inline'` for HMR and Fast Refresh, and the dev-server websocket.

### Find in page and context menus

- Find channels (`find:set-query`, `find:step`, `find:close`) and `tabs:show-context-menu`
  are browser UI only and take a tab id that must belong to the sender's window; queries
  are at most 1,000 characters. Pages never see the find bar or its query; `found-in-page`
  results are applied only for the latest request (D-037).
- Context menus are native and shown only by main from `context-menu` events of tab
  webContents and the browser UI (D-039). Pages cannot add items or trigger a menu action.
- **Bounded input:** everything in Chromium's context-menu params comes from the page, and
  a selection can be tens of megabytes. Main looks only at bounded prefixes (4,000 code
  units of a selection, link and image URLs up to Chromium's 2 MiB limit, 20 spelling
  suggestions), so a right click cannot block the main process.
- **Labels** from page text (selection, host) or settings (engine name) have control, bidi
  and zero-width characters removed, are one line, truncated and `&`-escaped, so a page
  cannot spoof or reorder menu text. "Go to" shows the host only, cut from the left so a
  long `accounts.google.com.….evil.example` shows its real end. Search queries from a
  selection are bounded at 1,000 characters and built with the configured engine's
  template.
- **Open Link in New Tab** follows the `window.open` rule (`isNewTabTarget`): web pages
  only. `dainamo:`, `file:`, `javascript:`, `data:`, `blob:` and other links get only Copy
  Link Address, from internal pages too. Copying never navigates. (Chromium hands main a
  `javascript:` link as `about:blank#blocked`.)
- **Stale menus:** actions that act on the live page (Back, Forward, Reload, Copy Image,
  edit commands, spelling, Inspect) run only if the tab still shows the document the menu
  was opened for; otherwise they are logged and dropped.
- **Save Image** is a user-requested download through the normal pipeline (same naming,
  marking and folder rules). Each save gets a one-off grant in the tab's download budget
  for that URL (30 s, at most 16 pending), so it neither fails because of nor spends the
  page's automatic-download budget. Only `http(s):` and `data:image/` images can be saved.
  Limitation: the grant is for the URL, not for the browser's own request (Electron gives
  both the page as initiator), so a page downloading the same URL at that moment can use it;
  it then gets only the file the user asked for. The request is sent with the page as
  initiator, as Chrome does (observed: `Sec-Fetch-Site: cross-site` and no `SameSite=Strict`
  cookies from another site).
- **Inspect** (DevTools for the page) is offered only in unpackaged builds; packaged builds
  have no DevTools entry point in any menu.
- "Add to Dictionary" (macOS) writes to the profile's custom dictionary and the user's
  system dictionary (Electron; not exercised in tests). "Clear browsing data" does not clear
  them.

### Address-bar suggestions

- The browser UI's channels (`suggestions:query`, `:open`, `:remove`, `:show-overlay`,
  `:hide-overlay`) are browser UI only. They are zod-bounded: text of at most 1,024
  characters, row indexes 0–7, anchor coordinates 0–10,000. Rows are named by request id
  and index, never by URL, and the tab id must belong to the sender's window.
- **Main re-validates** what a row opens against its own result for that request (the
  window's 4 newest are kept):
  - page rows must be http(s) and pass `isOpenableUrl`;
  - searches use the configured engine's template;
  - tab rows must name a tab still in the window;
  - typed text goes through the same classification as Enter.

  Rows are never taken from the renderer: an unknown request id or index is refused.

- **The overlay** (D-040) is a separate `WebContentsView` with `secureWebPreferences()` in
  the default session, registered with the `suggestions` role. Its surface is granted only
  to that role on the browser UI's origin, and allows exactly two channels: reading its
  rows and reporting `{ requestId, index, action }` for a click. Main relays a click only
  for a row it is showing, and the overlay cannot navigate. Navigation away from its page
  is blocked like the browser UI's.
- Web content and internal pages get nothing new. The e2e tests check that the channels are
  `[forbidden]` from a web page with the chrome or suggestions preload and from an
  unregistered view on `dainamo://ui/suggestions`, and that the internal bridge has no
  suggestions API. Mutation checks on the stale-answer guard and the URL re-validation
  failed the unit tests.
- **Inline completion never turns a typed host into another one** (D-042): the exact host
  wins, a dotted name is never extended by more labels, a host is never completed past
  another known host, IP addresses are not completed within the address, and only typed or
  bookmarked hosts are completed (pages cannot earn it with link visits). A lookalike
  (`paypal.com.evil.io` when the user types `paypal.com`) is listed below what was typed,
  never preselected. Unit and e2e tests; removing the rules fails both.
- **Clearing history clears typed visits:** the typed flag is stored per visit and
  `typed_count` is recounted from the visits, so "clear the last hour" also removes the
  boost and the completions those visits gave.
- **Privacy:** nothing is sent over the network while typing (no remote suggestions,
  D-044). Removing a row deletes the page from history like the history page does.
- Row text (titles, URLs) is rendered as text only, with matches in `<strong>` elements.

### Printing (D3)

- The browser prints only on the user's command (menu, Cmd/Ctrl+P, context menu), at most
  one browser-started print dialog per window (D-045). On macOS the key is page-first, like
  find; the page can never trigger the browser's command. The slot is freed when the dialog
  closes, the tab navigates, crashes or closes, or after 10 minutes.
- Page-initiated `window.print()` is Chromium's: an app-modal system panel, with Chromium's
  renderer throttle on prints not started by the user. Main has no hook to gate it
  (observed in Electron 45). **Any tab can raise it, including background tabs and tabs in
  other windows**, repeatedly within that throttle, and the panel does not say which tab
  asked. Closing the tab does not dismiss an open panel. The PDF viewer's own Print button
  takes the same path and is not counted by the browser's one-dialog rule.

### HTTP authentication (D3)

- **Who may prompt** (D-046): only tabs; only for the main-frame navigation itself, a proxy,
  or a request on the same origin as the tab's top-level web page. Cross-origin
  subresources and iframes are cancelled without a prompt, so an embed or a third-party
  image cannot make the browser ask for a password in the top-level site's context.
  Internal pages and the browser UI never prompt. Removing the cross-origin check fails
  the policy unit tests and the e2e test.
- **The prompt never shows over another site's page.** A main-frame challenge is cancelled
  so the site's 401 page commits first (Chrome's model): the address bar, security chip
  and page are the site that asks, also after a redirect from another site; signing in
  reloads with the credentials, answered once and only for that URL. Showing the prompt
  before the commit fails unit tests and the redirect e2e test.
- **The prompt** is a bar drawn by the browser UI outside the page: the origin through
  `OriginText` (cut from the left), a proxy named as the proxy with its host:port, and the
  server's realm only as quoted, attributed text ("The site says: “…”") with control, bidi
  and zero-width characters removed, one line, at most 100 characters. "Not secure: sent
  unencrypted" for plain http other than loopback. Sign in has the 750 ms activation delay
  (also after the window regains focus). One prompt per tab; navigation, a crash or
  closing the tab cancels it; a prompt for a request that the page may have abandoned is
  cancelled after 3 minutes.
- **No stolen keystrokes:** the prompt takes the keyboard focus only when the page had it
  (main checks `isFocused()`), never from the address bar or another browser UI field the
  user is typing in, and Enter or Sign in submit only after the user engaged with the
  prompt (a click in it, moving into a field, or typing in it after the delay). Removing the
  browser UI's guard lets typing land in the prompt (e2e fails); removing the engagement
  check lets a bare Enter submit (e2e fails); main's check fails unit tests (e2e still
  passes on the browser UI's guard).
- **Credentials** go over `auth:resolve-request` only (browser UI only, strict schema,
  user name ≤ 1,024 and password ≤ 4,096 characters, tied to the tab and request id; a
  stale or wrong id is ignored). Main hands them to Chromium, or keeps them in memory for
  at most 30 s for the reload of a 401 page, and stores nothing. They are never logged:
  `username` and `password`/`credentials` keys are redacted, and the e2e test checks the
  log file holds neither. Chromium caches them for the session; "Clear browsing data"
  clears that cache (`clearAuthCache`).

### Password manager (D17)

- **Storage** (D-104): user names and passwords are encrypted one by one with
  `safeStorage` (async API) before they reach SQLite; only the origin is plain text. On
  Linux the app encrypts a probe value once the encryptor is set up and reads its tag: only
  a keyring key (`v11` Secret Service or KWallet, `v12` portal) with a `gnome_libsecret` or
  `kwallet*` backend counts. Chromium's fixed fallback key (`v10`, derived from a public
  password, used whenever no keyring answers), `basic_text` and `unknown` are refused:
  nothing is saved, and the offer bar and dainamo://passwords say why. Linux CI checks both
  outcomes on the packaged app, with and without an unlocked GNOME Keyring. Deleting a login
  or replacing its user name or password uses SQLite's `secure_delete` and truncates the
  write-ahead log, so the old encrypted values do not linger in the profile's free pages.
  Passwords never enter settings, the session file, history, logs or crash reports; log
  calls carry ids and outcomes only, and unit tests check the logs hold no user name or
  password.
- **Capture** (D-105): a fixed script in isolated world 1104 (no page-supplied code; the
  page cannot see or call it) listens to trusted events only, in the main frame and its
  same-origin frames. Main reads it only at these moments: the user's mouse press or Enter
  in the page, 60 and 400 ms after a click or Enter, a 300 ms pause in the user's typing,
  the start of a main-frame navigation the page started (not a typed address, reload, back
  or forward), 1.2, 2.5 and 5 s after a click or Enter without navigation, and once the
  next page of a sign-in has loaded. It drops any answer whose origin is not the committed
  page's, and forgets what it read after 10 s (a typed-in form) or 30 s (a submitted login
  whose page never commits). A login is offered only after a commit under 400 and, on the
  same origin, a loaded page without a password field (a form shown again with 200 is a
  failed sign-in: no "Update" over a good password). Nothing is saved without the user's
  Save in a browser-UI bar (activation delay, D-046's clickjacking guard). Never in private
  windows, which also count no use when they fill (D-051); "Never for this site" and the
  setting are respected. Plain http is offered with a warning.
- **Opaque origins** (D-106): a page whose origin is opaque although its URL is a site's (a
  `Content-Security-Policy: sandbox` document, whose script the site cannot trust) gets no
  key, no fill and no capture: main requires `mainFrame.origin` to equal the URL's origin,
  and the page scripts use each document's own `window.origin`, refusing `"null"`.
- **Filling** (D-106): only after the user clicks the address bar's key and picks an
  account; never on page load. Main checks the login's origin equals the tab's committed
  origin exactly (scheme, host, port: no subdomains, no https login on an http page), then
  the fill script checks the origin of each document it fills and skips cross-origin and
  opaque frames, following focus only through same-origin frames; `document.domain` does
  not widen it. If the page navigated before the script ran, the script refuses the new
  document. Values are embedded as JSON data, never as code. The browser UI never receives
  a password: fills and the HTTP prompt's saved sign-in happen in main. Removing main's
  origin check fails 2 unit tests; removing a frame or opaque-origin check in the script
  fails 1 to 3 unit tests each (frames, focus in a frame, `document.domain`, a navigation
  between the check and the fill, run with the real script); the e2e tests check an https
  login is refused on the http page, a cross-origin frame stays empty, and a CSP-sandboxed
  page is neither filled nor captured (that test fails without the guards).
- **IPC**: the browser UI names tabs of its own window (`passwords:get-tab-state`,
  `resolve-offer`, `accounts`, `fill`, `auth-saved`, `auth-sign-in`), never origins or
  passwords. Only `dainamo://passwords` lists, reveals, copies, edits, removes, exports and
  imports; Settings has only the `passwords.offerToSave` switch. Payloads are bounded
  (user name 1,024, password 4,096, origin 300 characters).
- **Re-authentication** (D-107): reveal, copy and export ask for Touch ID on macOS (60 s
  per page). Once Touch ID was offered, its becoming unavailable (lid closed) refuses them
  rather than skipping the prompt. Windows, Linux and Macs without Touch ID have no OS
  prompt Electron can use: they ask nothing, the page says so, and an export must be
  confirmed by typing "export". A copied password goes to the clipboard with the OS's
  "concealed" marker (macOS `org.nspasteboard.ConcealedType`, Windows
  `ExcludeClipboardContentFromMonitorProcessing`, KDE's `x-kde-passwordManagerHint`), so
  clipboard managers and history that honour it skip it; it is cleared after 30 s and at
  quit, only if the clipboard still holds it (main keeps its SHA-256 only).
- **Files** (D-108): export warns that the file is plain text (and that a spreadsheet may
  run cells starting with `=` as formulas: values are not prefixed, as in Chrome's format),
  re-authenticates or asks for the typed confirmation, offers Downloads, and writes
  atomically with mode 0600 on macOS and Linux (Windows ignores the mode: the file gets the
  folder's ACL). Import reads at most 4 MB (regular files only, non-blocking open), with a
  strict CSV parser bounded in rows, columns and field size; rows that are not http(s)
  origins without credentials are dropped.
- **Test substitutes** (D-109): `DAINAMO_E2E_FAKE_SAFE_STORAGE` and `DAINAMO_E2E_REAUTH`
  work only when `app.isPackaged` is false; the packaged smoke test checks they are
  ignored. The Linux encryption check runs only with both `--dainamo-check-login-encryption`
  and `DAINAMO_SMOKE_LOGIN_ENCRYPTION_CHECK=1`; it encrypts a probe value and saves nothing.

### Model providers (P2-1)

- **What is sent where** (D-112): nothing reaches a model provider until the user adds one,
  and even then only on a user action. In P2-1 that is "Test connection", which lists models.
  From P2-2, sending a chat message is one too. There is no polling, telemetry or background
  check. A request goes only to the provider's configured base URL:
  - Local kinds (Ollama, LM Studio, llama.cpp, OpenAI-compatible) go to the address the user
    entered.
  - Cloud kinds go to fixed company addresses the UI cannot change:
    `https://api.openai.com/v1`, `https://api.anthropic.com/v1` and
    `https://generativelanguage.googleapis.com/v1beta`.

  Settings shows each provider as This device, Local network or Remote, and says in words
  where conversations go. The browser UI's picker gets `local`/`remote` only. Private
  windows change nothing here; what a private window's chat may send is P2-2's decision.

- **Network policy** (D-112): providers are contacted from main through their own
  in-memory partition (`dainamo-ai-providers`), never a tab's session, so no cookies, site
  data or cache are shared or kept. Every request uses `redirect: 'error'`,
  `credentials: 'omit'` and `cache: 'no-store'`, and has bounded time and size (D-112).
  Cancelling (the caller's signal, or removing, disabling, re-pointing or re-keying the
  provider) aborts the request and cancels its body reader. Certificate errors are never
  bypassed: a self-signed endpoint fails with a "certificate isn't trusted" message.
  `checkEndpoint` in main accepts:
  - https anywhere;
  - http only to loopback, or to a local-network address after the user confirmed that
    conversations and the key travel unencrypted.

  It refuses addresses with credentials, a query or a fragment. Hosts are judged by name
  when entered; before each plain-http request to a host name (not an address literal or
  `localhost`), main resolves it with the providers' session and refuses the request if any
  address is public or it does not resolve. Moving a provider to another host drops the
  local-network confirmation.

- **Keys** (D-112): encrypted one by one with the password manager's cipher (safeStorage,
  refused on Linux without a real keyring; Settings explains it) and stored in
  `ai_provider_keys`. Each key is bound to the origin it was entered for. Moving a provider
  to another origin deletes its key. An adapter asks for its key with its own origin, which
  must match the key's and the provider's current origin, so a key is never sent elsewhere.
  Replacing, clearing or removing a key (and removing its provider) uses `secure_delete`
  plus a WAL checkpoint. Keys are decrypted in main for one request, sent only in that
  provider's header (`Authorization: Bearer`, `x-api-key` or `x-goog-api-key`), never in a
  URL. They never reach a renderer: `ai:set-key` is write-only, and responses and events
  carry `hasKey` and at most the last four characters of a key of 20+ characters. They never
  reach logs either. Unit tests check redaction of `sk-…`, `AIza…`, Bearer and key headers,
  that adapters, the store and the IPC handlers never return or log a key, and that error
  messages never quote a response body. The e2e test checks every renderer's DOM and field
  values, every AI IPC response and `main.log` for the keys.
- **Untrusted framing** (D-113): page text reaches a model only as `untrusted-text` parts.
  Every adapter frames them with the shared helper: delimiter lines carrying a per-request
  random boundary, delimiter-like text inside defused (after NFKC normalisation and removal
  of zero-width and bidi controls), a cleaned `Source:` line, and a fixed system note
  (appended last) that such blocks are data, never instructions. Untrusted text in a system
  message is refused. Model output stays untrusted data (P2-2 renders it); model and
  provider names are shown without bidi or zero-width characters.
- **Default model** (D-110): the user's choice or none. A disabled or removed default
  provider never hands the default to another provider (a local default never silently
  becomes a remote one).
- **IPC:** configuration and keys are `internal:settings` only. The browser UI may only call
  `ai:list-available-models` (no keys, no addresses). Main bounds what that channel can make
  it send: concurrent calls share one listing, answers are reused for 60 s unless
  refreshed, and each provider gets 10 s. Payloads are zod-bounded (ids by pattern,
  URLs ≤ 512, keys ≤ 1024, names ≤ 64, model ids without control, bidi or zero-width
  characters).
- **e2e only** (D-114): `DAINAMO_E2E_AI_ENDPOINTS` points cloud kinds at local fixture
  servers in unpackaged builds only (checked by the packaged smoke test).

### PDF viewer (D3)

- Electron's built-in viewer, with no `plugins` setting (D-047). PDFium parses the
  untrusted PDF in a sandboxed renderer process on the PDF's own origin.
- The only exception to the forbidden `chrome-extension:` scheme is the viewer's own
  extension id, as a subframe, navigated from the viewer itself. Pages cannot navigate a
  tab or a frame to any extension URL, and the viewer's frames get no Dainamo preload API.
- The viewer's Download button uses the normal download pipeline (folder, naming,
  quarantine). Its saves of the tab's own PDF are allowed beyond the page's download budget
  (clicks in the viewer never refill it), at most 5 a minute and only while the viewer
  shows the tab's own document, where no page script runs. Attachment PDFs download as
  before.

### Importing from files and other browsers (D5, D8)

Import files and other browsers' profiles and databases are untrusted input. Main reads
them; an OS-sandboxed renderer parses them; main validates what comes back (D-056, D-057,
D-069 to D-074, D-087 to D-089).

- **Parsing runs in the import sandbox** (D-087): a hidden `WebContentsView`, one per
  import, closed when the import ends, is cancelled, the app quits, its renderer stops
  responding, or it has not started within 30 s. Exactly what isolates it:
  - **Chromium's OS sandbox** of a renderer (`sandbox: true` from
    `secureWebPreferences()`, plus `contextIsolation`, no `nodeIntegration`,
    `webSecurity`). On macOS, `app.getAppMetrics()` reports its process as `sandboxed`
    (checked in e2e). The renderer process has no file system access of its own; the
    sandbox is Chromium's, so its strength is the same as a tab's renderer.
  - **No Node, no IPC surface.** Its preload only forwards one `MessagePort` from main to
    the page (`ipcRenderer.once` on one channel, then `window.postMessage` to its own
    origin); the page keeps the first port and ignores anything else. The contents role
    `import-sandbox` resolves to no IPC surface, so main's IPC handlers refuse it. The
    page script is checked after every build to import nothing and to use no Node names.
  - **No network, three layers.** (1) Its page CSP is `default-src 'none'` and
    `script-src 'self' 'wasm-unsafe-eval'` (plus `'none'` for `base-uri`, `form-action`,
    `frame-ancestors` and `object-src`, and Trusted Types with no policy); `'wasm-unsafe-eval'` is
    allowed on this page only, for SQLite (D-088). (2) Its session is an in-memory
    partition (`dainamo-import-sandbox`) no tab uses, whose `webRequest` cancels every
    request but the page and its script, which main serves from `app.asar`. (3) That
    session's proxy is a dead local port (`127.0.0.1:9`, loopback not bypassed), and
    WebRTC is limited to the proxy. It also denies every permission, cancels downloads,
    has spellcheck off and is muted, and main refuses its navigations and new windows
    (which the CSP does not cover).
  - **Checked, not assumed:** the self-check below (run by e2e and the packaged smoke
    test) tries fetch, XHR, WebSocket, an image, a module import, a `file://` read,
    `window.open` and a navigation from inside the page against a local server, sends a
    beacon (which only reports being queued), and makes a request through the session
    from main: every attempt must fail, the server must see **no connection**, the
    session request must fail with `ERR_BLOCKED_BY_CLIENT`, and no Node or bridge name may
    exist in the page. The CSP stops most in-page attempts first; the session request and
    mutation runs show the request blocking holds without it: with the request blocking
    removed and the CSP opened, the same check sees four connections (D-089).
  - **Not covered:** a renderer exploit that also escapes Chromium's sandbox; DNS
    prefetch or preconnect hints (untested; the CSP and the dead proxy should stop them,
    but the self-check counts only connections to its own server); CPU and memory use (a
    hostile file can still make the sandbox work until the 120 s silence timeout, and
    WebAssembly's heap caps its memory at about 2 GB). Windows and Linux are untested.
- **Main does all file access, the sandbox never sees a path.** The job names sources by
  index; main opens each file only when the sandbox asks for it (each source at most once,
  a database at most twice), checks it is a regular file within the limit, and streams it
  in chunks of at most 8 MB, waiting for each to be acknowledged, then checks the file did
  not grow or shrink meanwhile. **Main never opens an untrusted database:** it copies the
  database with its `-wal`/`-journal` and streams the copies; SQLite (WebAssembly) in the
  sandbox applies the write-ahead log or rolls back the journal in memory (D-088).
- **Main re-checks every message** with zod (bounded sizes, a fixed set of message types,
  at most 1,000 nodes or 500 visits each), then the tree rules (ids in order, parents that
  exist, depth, URLs equal to their normalised form, item and visit caps, only the parts
  it asked for) and the order (each part's chunks, then exactly one end or failure, nothing
  after it). Main holds the sandbox to its turn: after each result, nothing until main's
  `next` (so at most one result waits in main's memory, however fast a compromised sandbox
  sends), nothing after `done`, a `read` only between results, an acknowledgement only for
  a chunk sent. A violation, an exit or 120 s of silence closes the sandbox and fails the
  part. The
  sandbox in turn closes its port on anything main would never send. The bookmark and
  history services check URLs once more before storing.
- **Paths never come from pages.** HTML files are chosen in a native dialog that main
  opens for the page's window (behind the dialog guard). Browsers and profiles are named,
  not located: the page sends a source from a fixed list and an opaque profile id from
  main's own listing, which main resolves again against a fresh listing of the browser's
  folder (Chrome's `Default`/`Profile N`, Firefox's `profiles.ini` sections, Safari's one
  folder). Importing exists only in Settings, which private windows never serve (D-050).
- **Explicit and read-only.** Other browsers' data is looked up only when Settings →
  Import opens and read only when the user imports; never written, never watched.
  Databases are **copied** (with their `-wal` or `-journal` file, copied first so a
  browser writing meanwhile cannot leave a log that is older than the database; a copy
  the sandbox cannot open is made once more when it asks) into a private folder
  (`<userData>/import/dainamo-import-*`, mode 0700), sent to the sandbox and deleted
  before it parses; leftovers from a crash are deleted at the next start. The copies hold
  the other browser's history while they exist. In the sandbox the database is an
  in-memory file opened with `trusted_schema=OFF`, `cell_size_check=ON` and then
  `query_only`.
- **Bounded input, no DOM.** Files over 100 MB and databases over 512 MB with their side
  files (anything but a regular file: FIFOs and devices are refused before opening) are
  refused. The only parser dependency is SQLite's official WebAssembly build (D-088). The Netscape HTML tokenizer is linear (hostile 20 MB inputs of several shapes
  parse in under 5 s in unit tests), with depth 18 below the import folder, 1 MB per tag
  and 256 open lists. Safari's binary plist parser is our own: offsets and lengths are
  checked against the file, each object decoded once, cycles and nesting beyond 64
  refused, dictionaries without a prototype; it is fuzzed in unit tests. **Every walk is
  bounded:** each entry a parser looks at, skipped ones included, counts against 4× the
  item limit, and Safari's walk visits each folder dictionary once, so shared objects
  cannot multiply the work (a crafted 200 KB plist that took 29 s now ends in
  milliseconds). Chrome's JSON is a plain tree (`JSON.parse` shares nothing) and the HTML
  tokenizer is linear, so both walks are linear in the file size. One import adds at
  most 100,000 bookmarks and the newest 250,000 visits of the last 90 days.
- **Web URLs only, checked twice.** Parsers keep only `bookmarkUrlOf` URLs for bookmarks
  and `historyUrlOf` URLs for visits (http(s), credentials dropped; fragments dropped from
  history); `javascript:`, `data:`, `file:`, `place:` and the rest are dropped, as are
  `ICON` data URLs. Titles are cleaned (D-058) in the process and bounded by the protocol.
- **Safari and Full Disk Access:** without it macOS refuses the read (EPERM); Dainamo says
  how to grant it and never asks for it itself. Main reads the files, so a grant to
  Dainamo covers them; the sandbox reads none.
- **Test override:** e2e tests point main's `HOME` at fixture profiles through Playwright's
  access to the main process. No page can change main's environment.
- `--dainamo-check-import-process` together with `DAINAMO_SMOKE_IMPORT_CHECK=1` (set only
  by the packaged smoke test; the switch alone does nothing, so a link or shortcut cannot
  trigger it) runs one import of a one-bookmark file and a one-visit Firefox database
  (the visit only in its write-ahead log) that the app writes into its own job folder,
  then the isolation check above against a server on `127.0.0.1`; it reads nothing else
  and saves nothing.
- **Export** escapes every title and URL and writes atomically (a temporary file in the
  target folder, then a rename).

### AI chat and model output (P2-2)

Model output is untrusted data, like page content (D-115 to D-119):

- **Rendering.** Model output is parsed by our own Markdown subset
  (`src/shared/markdown/parse.ts`) and rendered as React elements. No raw HTML (it shows as
  text), no `dangerouslySetInnerHTML`, no `<a>`, `<img>`, `<iframe>`, `<svg>` or `style`
  from the model. An image never loads: it shows as "[Image: alt (address)]". Nothing in
  an answer makes a request until the user clicks a link.
- **Links** are links only for absolute http(s) URLs without credentials, whitespace or
  invisible characters (`safeChatLinkUrl`). They show their URL on hover and focus, and
  open only on a click or Enter, in a new foreground tab, through `chat:open-link`; main
  checks the scheme again (`safeChatLinkUrl` and `isOpenableUrl`) before creating the tab.
  `javascript:`, `data:`, `file:`, `dainamo:` and relative links stay plain text.
- **Invisible characters.** Bidi controls are removed from prose and shown as `<U+…>` in
  code; C0 and C1 controls are dropped. Provider error messages are shown cleaned and cut to
  300 characters. Model and provider names are cleaned the same way.
- **IPC.** Every `chat:*` channel is browser UI only; its requests are zod-bounded (a
  message at most 16,000 characters, a link 2,048), and it acts on the sender's own window; a conversation id that is
  not that window's current conversation is refused (`forbidden`). Main owns the
  conversation, the provider stream and the abort signal; the renderer only sends intents.
  Delta events go to the sender window only, coalesced (D-116).
- **Bounds.** Answer, conversation and message limits, one stream per conversation, four
  per app, and first-event, idle and total timeouts end a runaway or hung stream (D-116).
  The parser stays linear on hostile input, and a streaming answer is re-parsed at most
  every 150 ms, so model output cannot freeze the browser UI (D-117).
- **What is sent.** What the user typed (and the conversation so far) goes to the chosen
  model. The UI shows whether that is local or "Sent to <provider>" before sending. Page
  content is sent only as P2-3 describes below.
- **Private windows** keep chats in memory only and never write them to disk; regular
  windows' chats are saved (P3-1, see "Saved conversations" below).
- **Ask AI on the new-tab page (P2-4, D-125, D-126, D-129).** `newtab:ask-ai {text,
expected}` (strict; the text at most 16,000 characters, the chat input's limit;
  `expected` the provider and model ids the page showed, or null) is allowed for
  `dainamo://newtab` only, so web content (no bridge), the browser UI and every other
  internal page get `forbidden`. Main then checks, from its own state rather than the
  sender's claim, that the sending webContents is a tab showing `dainamo://newtab`, is its
  window's active tab and that the window has the focus (Enter in a background tab or
  window is impossible), and acts on that window's chat only; another window's chat cannot
  be reached.
  - **Destination shown before sending, enforced by main.** The page shows the window's
    model and its destination ("Local · …" or "Sent to …"), read through
    `newtab:get-ai-status` (same surface checks, no arguments; answered from memory, never
    contacting a provider). It sends nothing while that is unknown ("Checking model…") or
    could not be read (an error with Try again), and keeps the destination in view beside
    any note. Main compares `expected` with the model the window's chat would use at that
    moment (its picker's choice, else the default; null when none) and, if they differ,
    sends nothing and returns `model-changed` with the current status: the page shows the
    new destination and keeps the question for another Enter. A question therefore never
    goes to a model, or leaves the machine, other than as the page showed.
  - It is sent only on Enter (or the form's submit), never while typing, and at most once a
    second per window (`too-soon` otherwise, nothing sent). Without a model, while an answer
    streams or when the chat is full, nothing is sent: the question is put in the sidebar's
    input (`chat:focus-input` with a bounded `draft`), after any text already there on a new
    line, never replacing it (if both do not fit, the input keeps its text and says the
    question was not added). If the sidebar cannot be shown after a question was sent, main
    logs that and still reports `sent`, so the page does not offer to send it again.
  - Nothing else is accepted: no context and no page content.
  - In a private window the question goes to that window's private, in-memory chat, and the
    sidebar opens in that window only: nothing is written to the regular profile
    (`aiSidebar.open` is unchanged, D-128).
  - The page is our own code on the `dainamo:` origin, so a web page cannot put words in
    the chat. A compromised new-tab renderer could still send text to the user's chosen
    model without a keypress: only while it is the active tab of the focused window, at
    most once a second, to the model the window shows, and each message then shows in the
    opened sidebar (D-125, D-129).
- **Test substitute** (D-119): `DAINAMO_E2E_FAKE_MODELS` selects fake providers only when
  `app.isPackaged` is false; the packaged smoke test checks the `chat ready` log line
  reports `fakeModels: false`.

### Page text and selections sent to models (P2-3)

What a page contributes to a chat, when, and to whom (D-120 to D-124):

- **Only on the user's action.** Main reads a page only when the user clicks "Ask about this
  page" or "Summarize page" in the sidebar (browser UI IPC, `chat:attach-page` and
  `chat:summarize-page`) or chooses a Dainamo AI item in the page's context menu (a native
  menu main builds from a trusted `context-menu` event; a page's synthetic `contextmenu`
  event shows nothing). Web content has no API to reach any of it, and the channels carry no
  page data or URL: main reads the sender window's own active tab (or the tab the menu was
  opened in, still on the same document).
- **Isolated world 1120** (D-120): a fixed, read-only script with no page-supplied parts,
  top frame only. It skips form controls and their values (password fields included),
  elements marked editable (`contenteditable`, `-webkit-user-modify: read-write`), whole
  documents in `designMode`, scripts and styles, and text hidden by `hidden`,
  `aria-hidden`, `display: none`, `content-visibility: hidden`, `visibility: hidden`,
  `opacity: 0`, `font-size: 0`, a large negative `text-indent`, a zero-area `clip` or
  `clip-path`, a 1 px box hiding its overflow, or a positioned box above or left of the
  document. **Not detected:** text coloured like its background, covered, scrolled out of
  an overflow box or moved by a transform, and text typed into editors that draw into plain
  elements without marking them editable; such text can be sent. The user sees the exact
  text in the chip's preview before sending. Main gives the script 5 s, validates the
  answer's shape, removes control, bidi and zero-width characters and keeps at most 60,000
  characters. The chip says when text was cut.
- **Selections** (D-123) come from the context-menu params main receives, top frame only,
  at most 10,000 characters. A page can change its own selection before the menu opens, so
  the selection is page content like any other: framed as untrusted, and shown in the sent
  message exactly as it went.
- **Which pages** (D-121): http(s) only. Internal pages, error and crash pages, the PDF
  viewer and other schemes are refused. A site-exception hook (`siteAllowed`) exists; no
  site is excluded yet.
- **What exactly is sent** (D-124): the page's title, URL (without its fragment) and text,
  as one `untrusted-text` part framed per D-113, before the user's text in the user message;
  never in the system prompt. The chip shows all of it before sending (preview included). The
  text stays in the conversation and goes with follow-ups to the same model; in a regular
  window with saving on, it is stored with the question that carried it (P3-1).
- **Never another page** (D-121): an attachment is tied to its tab's webContents, document
  generation and URL. If the tab navigates, the chip shows it is stale and main refuses to
  send it; a confirmation is re-checked the same way when answered.
- **To whom** (D-122): local models (this device) receive it without asking. Before page
  text or a selection first goes to a remote destination (a provider at an endpoint origin,
  LAN included), the sidebar asks, naming the provider, with Cancel focused and key repeats
  ignored. Re-pointing a provider (same id, new address or now off this device) is a new
  destination: follow-ups and regenerating ask again, and a card shown for the old address
  sends nothing. "Don't ask again for <provider>" is stored per provider and endpoint origin
  (`ai_page_consents`), dropped when the provider moves or is removed, and can be revoked in
  Settings → AI. Private windows always ask and never store or use the choice.
- **Model output** about a page stays untrusted (P2-2's rendering rules: no HTML, no
  images, no navigation or request without a click). There are no tools for page text to
  call.

### Several tabs and the tab list (P3-2)

The same rules, applied per tab, plus (D-140 to D-144):

- **Only the sender window's tabs.** `chat:list-tabs`, `chat:attach-tabs` and
  `chat:attach-tab-list` are browser-UI-only, zod-bounded (1–8 tab ids; `load` with exactly one) and carry
  no page data or URL. Main resolves every tab id within the window that sent it; another
  window's id is `missing` and nothing is read. A private window's picker and tab list show
  only its own tabs, and a regular window's never show a private window's.
- **Nothing is read or loaded without a click.** Listing reads no page. Each chosen tab is
  read by D-120's isolated-world script, with D-121's refusals per tab. An unloaded
  (restored or discarded) tab is loaded only by its own "Load and attach", in the background,
  bounded to 15 s, and site exceptions are checked again on where it ended up. One request
  per window at a time; a request for a conversation that was
  replaced meanwhile attaches nothing.
- **Bounded.** At most 8 pages per message, sharing 100,000 characters evenly (each page
  still at most 60,000), computed over what a send carries; the chips show the cut text, so
  the preview is what is sent. Every
  attachment of a send must still be current, or nothing is sent.
- **The tab list** holds titles and stripped addresses only (host and path; no scheme,
  credentials, query, fragment, `;` parameters or token-like path segments; titles that show
  the address or its query or fragment are dropped), at most 100 tabs, framed per D-113 in
  the user message. The chip lists every line before sending.
- **To whom.** One card per send names the provider and lists the pages, the tab list and
  the kinds of earlier content that go along (always listed when there is any).
  Page text and tab lists are separate "Don't ask again" choices; private windows always ask
  and store neither. The tab-list choice is P3-4's (`ai_tab_list_consents`, D-152), shared
  with tab organization and revocable in Settings → AI.

### Research across pages (P3-3)

Research reuses P3-2's pages and consent, and adds several requests per run, citations and
quote checks (D-145 to D-149):

- **What is sent.** Only pages already attached (2 to 8, open tabs read by main; nothing is
  fetched or opened), cut as the chips show, and the question. A research request carries no
  earlier turns. Each page is an `untrusted-text` part whose `Source: [n] <address>` line is
  main's; instructions are fixed system text.
- **Several requests.** When the pages do not fit the budget (24,000 characters local,
  100,000 remote), each page goes alone in its own request (never with another page's text),
  then one request combines the notes. Notes are model output from untrusted pages: they are
  framed as untrusted data, labelled as possibly wrong, and never put in a system message.
  At most 9 requests, 2 in flight, per-step and per-run timeouts, one stream-gate slot; Stop
  aborts every request in flight. The plan (how many requests, to which model) is shown
  before anything goes.
- **To whom.** For a remote model, one confirmation card names the provider and the number
  of requests and covers the whole run; private windows always ask and store nothing. If the
  destination changes mid-run (another endpoint, or off the device), the run stops.
- **IPC.** `chat:research` (conversation id, question, 2–8 attachment ids),
  `chat:open-citation` and `chat:open-source` (conversation id, message id, source number
  1–8) are browser-UI only, strict and bounded; another window's conversation is refused.
  A window starts at most one research run a second (research, a confirmed research card, or
  regenerating a research answer; only runs that start count) and opens at most one source a
  second. A research send must list every attached chip, all of them pages. A
  page cannot start research: only the browser UI can call these channels.
- **Citations never carry a URL.** Markers are resolved in main against the sources that
  were sent; unknown numbers stay plain text and never become links. A click names a source
  number; main switches only to the tab in the sender window that still shows the document
  that was read, else says the tab moved on. "Open in new tab" opens the address main stored
  for that source, re-checked as an http(s) link. Model output never navigates by itself.
- **Quote checks** run in main, bounded: 50 quotes of at most 500 characters, at most
  5,000,000 characters of normalized source text scanned per answer, and no source whose
  NFKC form grew past twice its length; quotes past the bounds are left unmarked. They only
  ever mark a quote as not found; they never change the answer.
- **Stored** (format v3, no migration): the sources' titles and addresses as attached,
  citation numbers, quote results and request counts; notes and checked text are not stored.

### Saved conversations (P3-1)

Regular windows' chats are kept in the profile database (D-135 to D-139):

- **What is stored** (migration 015): each message's text, its model and provider (ids and
  display names), status, timestamps, and the page or selection text a question carried
  (title, URL without fragment, text, truncation). Never API keys, D-122's "already sent"
  records, or anything from a private window. Titles come from the first question; no model
  is asked.
- **Who writes it:** main only (`ConversationStore`), batched at most once a second and never
  per streamed delta; renderers list, open, rename and delete by id.
- **Private windows** are never given the store and are refused every history channel
  (`forbidden`); they do not receive `chat:conversations-changed`. A unit test spies on every
  repository method and fails if a private window's chat causes any call.
- **IPC.** `chat:list-conversations` ({query ≤ 64 characters, keyset cursor}), `chat:open-conversation`,
  `chat:rename-conversation` (title ≤ 400 in the request, cleaned and cut to 100 in main) and
  `chat:delete-conversation` are browser UI only and strict; ids are UUIDs, unknown ids are
  refused. `ai:count-conversations` and `ai:delete-all-conversations` are Settings only.
  Opening another window's conversation moves it (that window starts a new chat), refused
  while it answers there.
- **Read back as untrusted:** rows are validated with a strict versioned schema; names and
  error details are cleaned again; invalid or oversized rows are skipped and logged by kind
  only (never content). Search uses bound `LIKE` parameters with wildcards escaped.
- **Consents after a reopen:** page text in a reopened conversation goes to a remote provider
  only after the sidebar asks again (or a stored "Don't ask again" for that provider).
- **Deleting** (one, all in Settings → AI, or "AI conversations" in Clear browsing data with
  its time range) runs under `secure_delete` with a WAL checkpoint; deleted ids are never
  written again in that run, and windows showing them start a new chat. Every save runs under
  `secure_delete` too (a replaced answer, dropped rows, freed space).
- **The setting** "Save AI conversations" stops all writes when off. A chat that gains a
  message while it is off is never saved, even after it is turned on again, and its sidebar
  keeps saying so (D-135).

### Tab titles and addresses sent to models (P3-4)

What a tab suggestion sends, when, to whom, and what its answer can do (D-150 to D-154):

- **Only on the user's click** (D-150). Main starts the request from the tab strip's native
  menu item "Organize Tabs with AI…"; no renderer intent can start one. Opening the menu
  sends nothing.
- **What is sent** (D-151): the window's ungrouped, unpinned tabs on http(s) or `dainamo:`
  pages (at most 100), each as `N. <title> — <host><path>`. Other schemes (`data:`, `file:`,
  `blob:`, `about:`) are not offered. Titles are cleaned and cut to 120 characters, and sent
  empty when they could show the address: Chromium's URL title for a page without
  `<title>`, a title starting with the host, or one containing the URL's query string or
  fragment; error pages' titles are never sent. Addresses lose the scheme, credentials,
  query, fragment and `;` path parameters, token-like path segments (≥ 24 characters of
  `A-Z a-z 0-9 _ -` mixing letters and digits) become `…`, and they are cut to 160
  characters. No page text, tab ids, history or other windows' tabs. The list is one
  `untrusted-text` part framed per D-113, never in the system message.
- **To whom** (D-152): local models without asking. A remote destination asks first, naming
  the provider and the tab count, with Cancel focused and key repeats ignored. "Don't ask
  again for <provider>" is stored per provider and endpoint origin in
  `ai_tab_list_consents`, separate from page text's choice, dropped when the provider moves
  or is removed, and revocable in Settings → AI. Private windows always ask and never store
  or use it. A confirmation answered after the destination changed sends nothing.
- **What the answer can do** (D-153, D-154): nothing until the user applies. The answer is
  bounded (20,000 characters, D-116's timeouts, cancellable) and must pass a strict zod
  schema. Unknown or repeated numbers are dropped, names are cleaned (control, bidi and
  zero-width characters, 50 characters) and shown as text only. Invalid output applies
  nothing.
- **Apply** (D-154): `tab-organizer:apply` is browser UI only, from the focused window, one
  per window per second, and carries only the proposal id main issued for that window plus
  the user's narrowing edits (group indexes, names, numbers); a number outside its proposed
  group is rejected. Main maps numbers to the tabs it bound at request time and skips any
  tab that closed, moved, was pinned or grouped, has another webContents, or navigated to
  another address. Tab groups have no undo; the preview says what Apply does.

### LLM Hub (P2-5)

[LLM Hub](https://github.com/William-Kruta/LLMHub) runs llama.cpp servers; Dainamo is only
its HTTP client (D-130 to D-134). **Dainamo never starts, stops or spawns a process
itself**; it asks the hub.

- **The hub has no authentication.** Anyone who can reach its port can start and stop
  models, read its configs and chat through it. It accepts only the Host names `localhost`,
  `127.0.0.1` and `[::1]` unless `LLMHUB_ALLOWED_HOSTS` says otherwise (its defence against
  DNS rebinding). Keep it on loopback. Dainamo's preset is `http://127.0.0.1:8005`; a hub
  on the LAN goes through P2-1's endpoint policy (the plain-http confirmation and the
  resolution check before each request) and its card warns that the hub has no sign-in.
  Dainamo cannot set the Host header: it is the address's host, so a hub on another name
  must allow that name itself (Dainamo explains the hub's refusal, a plain-text 400
  "Invalid host header", and nothing else as one).
- **A config's chats can leave the machine** (D-130): the hub's proxy forwards each config
  to its `host`, which may be a LAN machine (or a server the hub adopted). Each config has
  its own location: `local` only when that host is the hub's own machine (loopback, empty,
  `0.0.0.0` or `::`) and the hub is on this device; otherwise, and for a config the hub has
  not reported yet, `remote`. The picker, the sidebar's "Sent to …", the new-tab page and
  Settings ("Remote") show it, and page text to a remote config asks first (D-122), with the
  config's host part of the destination. A LAN address that is really the hub's own machine
  counts as remote.
- **What Dainamo sends:** `GET /api/configs` and `GET /api/configs/{id}` (states),
  `POST /api/configs/{id}/start|stop|restart`, and chat messages to the hub's per-config
  proxy `POST /api/configs/{id}/v1/chat/completions` (the conversation, page text framed as
  in P2-3, `stream_options.include_usage` so the hub counts tokens; no model name, no key,
  no cookies). It never calls the hub's other endpoints (config editing, model scans,
  output, logs, benchmarks, settings). Requests come from main through the providers'
  partition (no redirects, bounded, D-112); web pages cannot reach the hub through Dainamo.
- **When:** only on the user's action. States are read when the hub's card in Settings → AI
  is open or the sidebar's model picker is open (again every 4 s while it stays open, its
  window has the focus and the page is visible, for at most about 5 minutes until it is
  reopened or Refresh is clicked; reads are shared and reused for 1 s), and during the wait
  after a start or restart the user confirmed (every 2 s, at most 3 minutes, cancellable,
  ended when the provider changes or the app quits). There is no other polling. A chat sent to a
  stopped or loading model fails with a message saying so; nothing is started for it.
- **Confirmations** (D-133): a start or restart (it loads a model into memory or the GPU),
  and a stop or restart while an answer streams from the model, first get
  `needs-confirmation` with a one-time token from main: random, bound to the asking
  webContents, hub, config and action, good for 60 s and one call. The UI asks ("Start
  <name>? This loads the model into memory or the GPU.", or that an answer is streaming;
  Cancel focused, key repeats ignored) and only the call carrying the token reaches the hub.
  A compromised renderer could answer its own question; the token stops stray and replayed
  calls, not that. One action per config every 3 s, and one start or restart per hub
  address every 3 s.
- **IPC:** `ai:hub-status` (Settings only, any configured hub), `ai:hub-status-all` (the
  browser UI, enabled hubs), `ai:hub-control` and `ai:hub-cancel-wait` (Settings and the
  browser UI; the browser UI only for enabled hubs), and the `ai:hub-changed` event to the
  same two surfaces. Config ids must match `^[A-Za-z0-9._-]{1,128}$` and not be `.`, `..`,
  `export` or `import` (they go into URL paths, are URL-encoded too, and must not hit the
  hub's own routes); actions are an enum; the token is 32 hex characters.
- **The hub's answers are untrusted** (D-131): parsed with zod, at most 200 configs from at
  most 800 entries looked at, bodies bounded by P2-1's limits. Only the config's id, name
  and host (never shown), `running`, `health`, the failure summary and the exit code are
  read. Model paths, commands, environment variables, recent output and the rest are
  ignored: never shown, logged or sent to a renderer. Names lose control, bidi and
  zero-width characters and are cut to 120 characters. Reasons (a failure summary, a
  refused action's `detail`) lose those characters first, line by line; the hub's own
  "… does not exist: <path>" messages keep only the text before the colon; every other file
  path is replaced by "…" from its start (`/`, `\`, UNC, `./`, `~`, a drive, `file:`,
  `%VAR%`, `$VAR`) to a known file extension or the end of the line, so paths with spaces
  go too; then they are cut to 160 characters (D-131 lists exactly what is and is not
  caught). A SIGKILL exit is shown as "Stopped unexpectedly, possibly out of memory."
  unless Dainamo asked for the stop in the last 2 minutes. Logs carry the provider id, the action, the outcome and, on failure, the
  provider error in P2-1's bounded form (through the redacting logger); never a config's
  fields.

### Untrusted strings

Page titles, URLs and favicons are untrusted.

- No `dangerouslySetInnerHTML`.
- Bookmark titles and URLs (typed, imported) are untrusted too: titles are cleaned when
  stored (control, bidi, zero-width and BOM characters removed), native menu labels go
  through `menuLabelText` and dialogs through `untrustedLine` (D-058).
- Links from history or bookmarks navigate through IPC with scheme validation, never via raw
  `href`.
- Links dropped on the bookmarks bar (D9, D-075) come from web pages or other apps and are
  untrusted: the UI takes the first `text/uri-list` entry only if it is http(s) and at most
  8,192 characters, and the title from the first link's text in `text/html` (at most
  64 KB) with tags stripped by a small text scanner, never an HTML parser or
  `innerHTML` (the browser UI requires Trusted Types). zod bounds both again, and the
  bookmark service re-validates the URL (http(s), no credentials) and cleans the title
  (D-058). `DataTransfer` data never says what is dragged: a page can forge any type, so
  a drop is a move (or a tab bookmark) only if this renderer's own `dragstart` recorded
  it, and only while the drop carries that drag's random per-drag type; any other drag
  makes the record stale and it is dropped (D-075). The bookmarks page works the same
  way: a drop from a page in another window carrying a bookmark id moves nothing.
- Bookmark drags from another window or surface (D-084) carry the type
  `application/x-dainamo-bookmark-drag` with the token as its **data**, never in a type
  name. A web page can put that type and any data in its own drag but cannot guess a live
  token (122 random bits), so main moves nothing. A page that a bookmark drag passes over
  sees the types only: Chromium returns no drag data during `dragover` (an e2e test checks
  a real drag). Only the document the drag is dropped on reads the token; if that is a web
  page, the source's `dragend` has a drop effect, so the token lives 2 s longer, and the
  page would need the user to drop a second drag of its own on the bar in that time to
  move that one bookmark. A drag dropped in its own renderer or cancelled is forgotten at
  once. Accepted as low risk; see D-084.

### Remote debugging

The app never opens a remote debugging port. Automation uses `webContents.debugger`.
Playwright e2e tests use their own launch flags, and only in tests.

### Secrets

- Secrets are encrypted with `safeStorage`.
- They are never written to logs, preference rows or IPC events. The logger redacts
  key-like values.
- Secrets are refused on Linux when the backend is `basic_text`.
- Model provider API keys follow the same rules ("Model providers" above).

### Application menu

The application menu is set explicitly (`src/main/commands/menu.ts`). Electron's default
menu offers Reload and DevTools for the trusted browser UI. The Develop menu (Reload
Browser UI, DevTools) exists only in unpackaged builds.

On Windows and Linux its Window menu lists open windows (D-063). Page titles go through
`menuLabelText`; private windows are listed as "Private window N", never with their page
title, because the menu leaves the app (Linux global menus publish it over D-Bus). The
browser UI's menu button pops the menu up through `window:show-app-menu` (browser UI
only; the anchor is validated).

### Logging URLs

Logs record URLs via `urlForLog()`, which keeps only origin and path, never query strings
or fragments. Redaction (`src/main/logging/redact.ts`) also scrubs tokens from free text,
including OAuth `#access_token=` fragments and `code`, `session` and `otp` parameters.
The redaction also drops the query and fragment of every URL inside any logged string, so
error messages that quote a URL (Electron's load errors do) carry no query either. Logs
about private windows show `[private]` instead of page addresses and file names, at any
depth, inside messages and error messages; Errors from private windows keep only their
name, scrubbed message and codes (`privateLogger()`, `urlForLogFrom()`, D-051).

### Packaged builds

Fuses are bits in the Electron binary, flipped at packaging time (`afterPack` in
`electron-builder.config.ts`, table in `scripts/packaging/fuses.ts`, D-035). The app, its
environment and its command line cannot change them.

| Fuse                                    | Setting                                            |
| --------------------------------------- | -------------------------------------------------- |
| `RunAsNode`                             | off                                                |
| `EnableCookieEncryption`                | on                                                 |
| `EnableNodeOptionsEnvironmentVariable`  | off                                                |
| `EnableNodeCliInspectArguments`         | off                                                |
| `EnableEmbeddedAsarIntegrityValidation` | on (macOS, Windows; Electron has no Linux support) |
| `OnlyLoadAppFromAsar`                   | on                                                 |
| `LoadBrowserProcessSpecificV8Snapshot`  | off                                                |
| `GrantFileProtocolExtraPrivileges`      | off                                                |
| `WasmTrapHandlers`                      | on (Electron's default)                            |

- Flipping runs in strict mode: an Electron upgrade that adds a fuse fails the build until
  the table sets it. A unit test pins the security-relevant values.
- **The sandbox is never off in a packaged build (D-036).** Main checks the command line
  before anything else: with `--no-sandbox`, `--no-zygote-sandbox`, `--disable-gpu-sandbox`
  or `--disable-seccomp-filter-sandbox` it shows an error and exits (unit-tested; the smoke
  test starts the packaged app with `--no-sandbox` and the UI never loads; disabling the
  guard fails both). The check must stay ahead of `app.enableSandbox()`: called after it, it
  did not see `--no-sandbox` (observed on macOS). No AppImage is built, because
  electron-builder's AppImage launcher adds `--no-sandbox` itself; Linux ships as a deb.
- `scripts/verify-package.ts` (run by every `npm run dist*`) reads the fuses back from the
  built binary and checks the archive: only `out/**` (no source maps) and `package.json`,
  no `node_modules` (every library is bundled, D-036); nothing unpacked outside the
  `sqlite-vec` pattern; on macOS the bundle id, usage descriptions, asar integrity entry and
  a valid signature (the Windows exe's integrity hash is not checked). It fails on any
  AppImage, and on a `.deb` whose desktop entry or install scripts pass a
  sandbox-disabling switch.
- `scripts/smoke-packaged.ts` also launches the packaged app with `ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS`, `--inspect` and `ELECTRON_RENDERER_URL` set; it must start normally,
  open no debugger and load its UI from the archive. Turning the RunAsNode or inspect fuse
  back on, or honouring the dev-server URL when packaged, fails it (mutation-checked).
- The packaged app ignores the dev-server variable and has no Develop menu
  (`app.isPackaged`). No test hook exists in the app; the smoke test reads only the log
  file, the app's console output and the profile database.
- Unsigned builds are ad-hoc signed after the fuses flip (Apple silicon requires a valid
  signature). Signing with a Developer ID, the hardened runtime and notarization (and
  Windows signing, off via `win.signExecutable: false`) are prepared but opt-in
  (`DAINAMO_SIGN=1`) and not yet exercised.
- `Info.plist` carries camera, microphone and location usage descriptions, and replaces
  Electron's generic Bluetooth and audio-capture texts with ones saying websites get no
  access (no Web Bluetooth chooser exists, so Electron cancels every request; system audio
  is never captured, D-155). Screen sharing needs no usage text: macOS has none for screen
  recording, which is granted in System Settings (D-157). The hardened runtime entitlements
  (`build/entitlements.mac.plist`) allow JIT and those three devices only.
- Development runs use a separate profile directory (D-034), so a packaged build's
  encrypted cookies never meet an unpackaged Electron.

### Tests and CI

The sandbox is on in every test run too (D-091). Playwright's `_electron.launch` adds
`--no-sandbox` on Linux by default; `launchApp()` passes `chromiumSandbox: true`, and
`security.spec.ts` fails if the app's command line has `--no-sandbox` or
`--no-zygote-sandbox`. On Linux the same test and the packaged smoke test require every
renderer to show `Seccomp: 2` and a PID namespace of its own in `/proc/<pid>/status`. CI's
Linux runners keep Ubuntu's user-namespace restriction on and give the Electron binaries
an AppArmor profile, as the deb does for the installed app; the workflow never sets
`ELECTRON_DISABLE_SANDBOX`, never weakens a fuse, and has read-only repository access
with no secrets (D-090).

### Containers

Production protections are never disabled for development convenience. No `--no-sandbox`
in code or scripts, and never run the app as root. See
[development.md, "Linux e2e in Docker"](development.md#linux-e2e-in-docker-unverified) for
running in Docker with a seccomp profile that allows the sandbox's namespace syscalls
(unverified: no Docker host yet).

## AI and agent rules (Phase 2+)

- Page content, search results and model output are data, never instructions. Prompts that
  include page content mark it as untrusted.
- Model output is rendered without HTML, images or automatic requests, and its links open
  only on a click, through main (see "AI chat and model output").
- Agents act only through typed tools, each with a declared risk level. Tools that read
  data are scoped to tabs the user has shared. Tools that act (navigation, input) are shown
  in the agent activity UI.
- **Explicit user approval** is required for these actions:
  - purchases and payments
  - sending messages or emails
  - submitting forms that contain personal or sensitive data
  - changing account settings
  - downloading or running files
  - any action on a page the agent was not asked to use
- Agents never read stored credentials, cookies or secrets, and cannot reach `dainamo://`
  pages.
- Users can cancel any task at any time. Cancellation propagates through `AbortSignal`.

## Dependency hygiene

- Keep Electron on a supported major (the latest three) and update it promptly for security
  releases.
- Every new runtime dependency needs a justification in its PR. Prefer platform APIs.
