# Missing features

What Dainamo Browser still needs before it can replace a mainstream browser as a daily
driver. This list was written on 2026-11-30, after Phase 1 (M0–M10, commit `1eb091c`), and
updated after Phase 3 (2026-12-03), when "Blockers for professional use" was added.

Each entry was checked against the code at that commit, except where marked
**unverified**. Before starting one, check that it is still missing. When one ships, remove
it here and record it in [docs/decisions.md](docs/decisions.md) and the relevant plan.

Related docs:

- [docs/phase-1-plan.md](docs/phase-1-plan.md): "Out of scope for Phase 1" and "Known
  platform limitations".
- [docs/roadmap.md](docs/roadmap.md): the later phases.
- [docs/security.md](docs/security.md): its invariants apply to every item below.

## Missing features

Gaps a user hits in the first day of normal browsing. Each one is roughly milestone-sized
or smaller.

- **Remote search suggestions (deliberately absent).** The address bar suggests only from
  history, bookmarks and open tabs (D2), and sends nothing while typing (D-044). Query
  completions from the search engine could return only as an explicit, off-by-default
  opt-in per engine.
- **Spell check on Windows and Linux.** Off on every session (D-038): Chromium would
  download Hunspell dictionaries from a Google CDN. It needs bundled dictionaries or a
  consented download. That no download starts today is **unverified** (never run there).
  (Find in page and context menus shipped in D1; Phase 1 had `spellcheck: false`
  everywhere, not enabled as this list first said.)
- **Find in page and context menus on Windows and Linux: manual checks.** Since D14 their
  e2e tests pass on Windows and Linux in CI (the reserved find keys sent as input events,
  the find bar, the menus' items as built by main). Real key presses through the OS and the
  native menus as shown there were never checked by hand (D-037, D-039).
- **Print preview, and control over page-initiated printing.** Printing shipped in D3
  (system dialog only, D-045). There is no in-browser preview. Page-initiated
  `window.print()` (from any tab, background ones and other windows included) and the PDF
  viewer's Print button are limited only by Chromium's own throttle: Electron 45 has no
  hook to gate them.
- **Sign-in for cross-origin frames.** HTTP authentication shipped in D3 (D-046)
  deliberately without prompting for cross-origin frames, which now fail with 401. Saving
  and prefilling its credentials came with the password manager (D17).
  NTLM/Kerberos single sign-on is untested. Main's "the page had the focus" check is
  stubbed in e2e tests; check by hand that a prompt raised from a focused page takes the
  focus and one raised while typing in the address bar does not.
- **Printing, HTTP authentication and PDF viewing on Windows and Linux: manual checks.**
  Their e2e tests pass on Windows and Linux in CI since D14 (the print dialog is stubbed);
  the real system print dialogs and printing to a printer were never tried there
  (D-045 to D-047).
- **PDF viewer checks by hand.** A real (pointer) click on the viewer's Download button,
  twice, was not automated (D-047); the PDF's title comes from its URL, not a
  `Content-Disposition` file name.
- **Multiple and private windows, default browser: leftovers (D4).** Shipped in D4
  (D-048 to D-052), with gaps: local HTML files opened from other apps are refused. Tabs
  can be dragged between windows since D7 (D-065). Window positions, the Windows/Linux
  window list and a menu button to reach the application menu there shipped in D6 (D-063),
  but a window's size is remembered only while "Continue where you left off" is chosen,
  and on Windows and Linux they ran only in CI's e2e tests (D14; under Xvfb without a
  window manager, so restoring a maximized window is checked on macOS and Windows only;
  the menu button's popup was checked on macOS only, by recording it). On Windows the default-browser card cannot
  tell whether Dainamo is the default (it opens Settings → Default apps instead), and on
  Linux it reads the status once per run (Electron calls xdg tools synchronously). Windows'
  "Default apps" registration, the private Mark-of-the-Web without `HostUrl` and the Linux
  desktop entry's MIME types are **unverified** (never run there). Multiple windows,
  private windows and incoming links (simulated) pass their e2e tests on Windows and Linux
  in CI (D14); real use there is unverified. The OS may
  still page a private window's memory to disk.
- **Importing from other browsers.** Settings → Import brings in bookmarks and the last
  90 days of history from Chrome, Firefox and Safari, and bookmarks from HTML files,
  skipping duplicates, parsed in an OS-sandboxed hidden renderer with no file system,
  network or Node access (D5, D8, D13, D-069 to D-074, D-087 to D-089). Gaps: every
  browser source was checked against **fixture profiles only**, never a real Chrome,
  Firefox or Safari install; Safari under real macOS privacy protection (Full Disk Access
  missing, then granted) was never tried; the import e2e tests run on Linux in CI (D14)
  with fixture profiles under a fake home, but **not on Windows** (they place browser
  profiles under a fake home, which Windows' `%APPDATA%` layout does not follow), and real
  Windows and Linux installs (Firefox's snap and Flatpak folders included) were never
  read. Not imported: passwords, cookies, autofill,
  open tabs, search engines, favicons, Firefox tags and keywords, history older than 90
  days or beyond the newest 250,000 visits, other Chromium browsers (Edge, Brave, Arc) and
  Safari profiles beyond the default files. Databases over 512 MB (with their side files)
  are refused, because the sandbox's WebAssembly SQLite holds them in memory, and one
  within the limit can still fail with "not enough memory" (D-088); the sandbox's isolation
  was checked on macOS only. A cancelled import keeps what it saved; there is no undo. Bookmark exports still go to
  HTML only.
- **Tab conveniences.** Muting, pinned tabs (D5), tab groups, dragging tabs between
  windows and out to a new window, pin by drag, discarding under memory pressure and
  per-site mute (D7, D-064 to D-067) exist. Gaps: real mouse drags between windows were
  never automated (e2e tests stub the pointer's screen position; they pass on Windows and
  Linux in CI since D14, on one display) and window hit-testing across monitors with
  different scale factors is unverified; the strip no longer slides tabs aside while dragging (a marker shows the
  drop); a dragged tab shows no floating image outside its window; there is no "Discard
  tab" command, no per-tab memory figure and no discarding when memory runs low between
  checks (30 s, or a tab switch); the discard thresholds were tuned on one 16 GB Mac only.
  Since D14 the e2e tests (stubbed pointer) pass on Windows and Linux in CI.
  Discarding asks the page first (D11, D-081, D-082): a page the user used whose
  `beforeunload` objects, or with form controls changed from their defaults (mouse-only
  changes included), is kept. A typed address, Reload, Back/Forward and closing a tab, a
  window or the app ask "Leave site?" on such a page. Leftovers: a navigation the page
  starts itself (a link) away from its own objecting `beforeunload` is still silently
  cancelled (main does not know its target); forms inside cross-origin frames are not
  read; fields frameworks fill from script (Vue, Angular, Svelte) look unsaved, so those
  pages are kept; state a page keeps only in script (a drag-and-drop board, a canvas) is
  protected only by its own `beforeunload` or by typing; Electron 45 has no "capturing
  now" signal (D-083), so a page granted the microphone once is kept until it navigates.
  The "Leave site?" flow on window close and quit was tested on macOS only; the OS
  shutdown/logout paths (`powerMonitor` 'shutdown', Windows 'session-end', Linux SIGTERM)
  were only simulated (events emitted, the process killed), never on a real logout, and
  the OS is not asked to wait for the quit after 'shutdown'. Cmd+W was tested through
  `sendInputEvent` (no native menu).
  Per-tab mute is still not restored; group names have no suggestions, groups cannot be
  saved or named across sessions apart from session restore, and there are no keyboard
  shortcuts for groups.
- **Bookmarks bar and page leftovers.** The bar has drag and drop (reorder, into folders,
  the page icon, tabs, links) and keyboard navigation, and the page's folder tree is lazy
  and virtualized (D-075 to D-077); bookmarks move between windows, "Move to…" uses the
  lazy tree, and the bar hides a tab's marker under another window (D-084 to D-086). Gaps:
  - Folders on the bar do not open while dragging over them, so an item can be dropped
    only into a bar folder, not into one of its subfolders, from the bar.
  - A tab can be dropped only on its own window's bar (another window's bar does not
    take it). Bar items and bookmarks page rows move between windows and between the bar
    and the page (D-084), but the real OS drag between two windows was not automated
    (Playwright cannot drag between webContents; the drop events were dispatched), and a
    drop next to the item itself or a folder into itself in another window shows a
    marker that main then ignores or refuses.
  - A bookmark drag dropped on a web page hands that page its token, which stays usable
    for 2 s; misuse needs a second drag the user drops on the bar in that time and can
    only move that bookmark (D-084). The drop/`dragend` race itself was not exercised.
  - Keyboard navigation inside the native folder menus is the system's own and was not
    tested; Windows and Linux were not run.
- **Light theme leftovers.** Light, Dark and Match system ship (D-059). Their e2e tests
  pass on Windows and Linux in CI (D14), but how it looks there (title-bar overlay colors)
  and the system switching appearance were never checked. There is
  no option to force a dark (or light) rendering of websites that have no dark mode.
- **Local network access leftovers.** Public sites need the user's permission to reach
  loopback and the local network (D-060 to D-062), also through public names that resolve
  or connect to local addresses (D10, D-078 to D-080). Gaps:
  - DNS rebinding through a TTL-0 name can win the race between Dainamo's lookup and the
    connection's own: for http(s) the response is withheld but the request was sent (a
    blind write to a router lands); for WebSockets, whose handshakes carry no connected
    address, it is not caught at all. Routes that start with a proxy are judged by name
    before sending. A public page can still land a rebound, same-origin local document in a
    window it scripts by going through another site's top-level navigation.
  - Intranet sites under public names lose their local status when a service worker serves
    their pages or scripts. In theory the first request of a service-worker-served document
    could still be judged local before its commit is seen (not observed).
  - Every gated request (nearly all of a public page's third-party requests) waits for a
    `resolveHost` round trip, and every response for an extra main-thread round trip
    (measurements in D-078). The lookup can send DNS queries a cached load would not.
  - Tested with `--host-resolver-rules` and a test-only lookup override, not with a real
    rebinding DNS server. Chromium's own Local Network Access checks stay off in Electron
    45 whatever the flags (observed).
  - Top-level GET navigations from public pages into the local network are allowed
    without a prompt (D-061): there is no user-gesture information to tell a click from a
    script. The local page reached that way is not gated, so an XSS on a router's admin
    page has full local network access.
  - WebTransport and `<link rel=preconnect>` may not pass through the request gate
    (unverified). A local page's own sandboxed or `srcdoc` frames are refused along with
    third-party ones. There is no embargo after repeated dismissals (as with D-032).
  - WebRTC hides local addresses (`default_public_interface_only`); same-network calls
    without a STUN/TURN server cannot connect directly, and calls through a real
    STUN/TURN service were not tested. Crafted remote ICE candidates still let a page send
    STUN probes to LAN addresses.
  - `file:` pages would count as local, but tabs cannot open them at all yet.
  - macOS 15's own "find devices on your local network" prompt (for the app as a whole,
    `NSLocalNetworkUsageDescription`, D4) still appears once, independently of Dainamo's
    per-site prompt.
  - Never run on Windows or Linux.
- **Ad and tracker blocking: leftovers (D15).** Shipped in D15 (D-095 to D-099):
  EasyList and EasyPrivacy, network blocking, CSS element hiding, per-site exceptions and
  optional daily list updates. Deliberately missing or not done:
  - **No scriptlets** or other list-supplied JavaScript, no procedural (extended)
    selectors, no HTML filtering, no `$csp` or `$removeparam` rules and no redirect
    resources (a `$redirect` rule just blocks). Sites whose ads need scriptlets to remove
    keep showing them, and some break where uBlock Origin would substitute a stub.
  - **No anti-adblock circumvention**, and no YouTube-specific handling: video ads on
    YouTube are not blocked.
  - Element hiding applies to the main frame only, not to subframes; elements added after
    the load are hidden only by rules already inserted.
  - Only EasyList and EasyPrivacy: no regional lists, cookie-banner lists or user rules, and
    no per-site element picker. Exceptions are per host name (`www.` is a separate site).
  - List updates are off by default; the bundled lists age with each release.
  - Never run on Windows or Linux, and not tried on real sites (fixtures and the build's
    probe only).
- **Password manager: leftovers (D17).** Shipped in D17 (D-104 to D-109): saving logins
  encrypted with the OS keychain, filling them from the address bar's key, HTTP sign-in
  prompts, dainamo://passwords, CSV import and export. Deliberately missing or not done:
  - **No passkeys** (WebAuthn credentials), no password generator, no sync, no breach or
    reuse checks, no address or card autofill, no TOTP codes.
  - **No automatic fill**: every fill is a click on the key (D-106). No inline suggestion
    dropdown in the page's fields.
  - **No matching beyond the exact origin**: a login saved on `accounts.example.com` is
    not offered on `example.com` or `www.example.com`, nor an `https` login on the `http`
    page or the reverse. Sites that sign in on one host and use another need a second
    save.
  - **Re-authentication only on macOS with Touch ID** (D-107). Macs without Touch ID,
    Windows and Linux show and copy passwords without asking (Electron has no API for
    Windows Hello, the macOS login password or a Linux prompt); the page says so, and an
    export there only asks the user to type "export".
  - **Linux needs a keyring** (GNOME Keyring or KWallet) that Chromium's encryptor reaches:
    without one, passwords are not saved at all (D-104). On a desktop Chromium does not
    recognise, the user must pass `--password-store=gnome-libsecret` (or `kwallet6`, …).
    KWallet and the XDG portal were never tested; GNOME Keyring only in CI.
  - Capture heuristics are simple (D-105): the form of the password field the user typed
    into or submitted; multi-step and unusual forms may be saved with the wrong user name
    or not offered. A login is also offered when the user typed a password and then left
    the page through a page-started navigation within 10 seconds and the next page loaded
    without an error and without a password field. A sign-in whose next page on the same
    site shows a password field for another reason is not offered.
  - The "concealed" clipboard marker (D-107) was checked on macOS only; Windows' history
    exclusion and KDE's marker are untested by hand, and other Linux clipboard managers
    have no marker to honour.
  - Exported CSV files are not protected against spreadsheet formula injection (D-108),
    for compatibility with Chrome's format; mode 0600 does nothing on Windows.
  - No direct import from other browsers' password stores (D-108): export a CSV from them
    first.
  - Never run on Windows or Linux, and not tried on real sites (fixtures only). The OS
    keychain itself is never used by automated tests (e2e uses the D-109 substitute).
- **AI features: leftovers (Phases 2 and 3).** Shipped in P2-1 to P2-5 (D-110 to D-134): model
  connections, streaming chat in the sidebar, page awareness and selected-text actions,
  Ask AI from the new tab, and LLM Hub. Deliberately missing or not done:
  - **Never used with a real model or a real LLM Hub**: every test uses fixture servers
    speaking each provider's wire format, and no page action was tried on real sites.
  - **Saved conversations (P3-1, D-135 to D-139)** replaced "lost when a window closes" for
    regular windows. Left out: search folds ASCII case only and does not search page text;
    no pinning (the oldest of more than 500 are dropped); no export; search runs on the main
    thread (queries are capped at 64 characters); conversations are not synced (local only,
    by design). One chat per window.
  - **Tab context (P3-2, D-140 to D-144)**: "Add tabs" offers only the sidebar's own
    window's tabs (not other regular windows'), at most 8 pages per message sharing 100,000
    characters evenly (no relevance-based cutting); the tab list has at most 100 tabs and
    lists no tab groups. Messages were stored as format version 2 (D-144), now 3 (D-149).
  - **Tab organization (P3-4, D-150 to D-154)**: only from the tab strip's menu, with the
    default model; ungrouped, unpinned http(s) and Dainamo tabs only (at most 100); no undo
    (tab groups have none; the panel says what Apply does); no "Name this group".
  - **Research across pages (P3-3, D-145 to D-149)**: open pages only (2 to 8, attached
    first); nothing is searched or fetched (Phase 4). The local budget is a fixed 24,000
    characters, not the model's real context; the per-page path's notes are only as good as
    the model. Citations and quote checks are by number and exact (normalized) text: a
    paraphrase is not checked, and a correct number on a wrong claim is not caught. After a
    relaunch a citation can only reopen the page's address (the tabs it read are not
    remembered). Research answers are stored as format version 3, which an older Dainamo
    skips and deletes.
  - **Page reading**: top frame only; no PDFs, frames or canvas text; simple heuristics (no
    Readability-style scoring); same-colour and some other visually hidden text is still
    read (D-120). A long page can exceed a small local model's context.
  - **Translation** goes to the system UI language only.
  - **No tools or agents** (Phase 4); tool calls from providers are mapped but never
    offered.
  - **LLM Hub**: a hub at `[::1]` fails the hub's own Host check; a LAN hub needs
    `LLMHUB_ALLOWED_HOSTS` on the hub; hub models count as remote until Dainamo has read the
    hub's configs after a restart. LLM Hub itself has no authentication.
  - Providers can't be reordered; Anthropic requests send no temperature (API version
    2026-10-21).
  - Windows and Linux only tested by CI.

- **Internal page script blocked once on Linux (race).** In P3-3's CI run the packaged Linux
  smoke test logged "blocked internal resource request" for the new-tab page's own script,
  with the requesting frame's URL not yet readable (`internal-request-gate.ts` fails closed
  when `details.frame.url` is not a `dainamo://` URL). A re-run passed. The gate is right to
  fail closed, but a user could see a blank internal page until a reload; the fix needs a
  safe way to identify an internal frame that has not committed its URL yet (needs review).

## Blockers for professional use

Added 2026-12-03, after Phase 3. What stands between Dainamo and a browser someone could
use for professional work, most important first. Items marked **unverified** were
reasoned from the code and Electron's documented behaviour, not tried on real sites.

- **Security fixes reach users slowly or not at all.** A browser is only as safe as its
  Chromium. Dainamo pins Electron 45 (`package.json`), has no updater, and has no routine
  for moving to new Electron releases (which carry Chromium security fixes) within days of
  their release. Builds are unsigned, so macOS Gatekeeper and Windows SmartScreen warn on
  install. Needs: an Electron upgrade routine, code signing (Apple Developer ID with
  notarization; a Windows certificate) and signed automatic updates. See "Automatic
  updates and code signing" below.
- **No phishing or malware warnings.** See "Phishing and malware protection" below.
- **Never used on real sites or with a real model.** Every test runs against local fixture
  servers and pages. Sign-in flows (Google, Microsoft 365, Okta), and web apps such as
  Google Docs, Office, Figma and Slack, are unknowns, and so is every AI feature against a
  real model. See "Real-world use and other platforms" below.
- **Screen sharing on real video calls (built in D18, unverified with real services).**
  `getDisplayMedia()` now opens Dainamo's own picker on every platform (D-155–D-159). The
  picker offers:
  - your screens;
  - your windows, except private windows;
  - the tabs of the same kind of window (regular or private), with the tab's sound if the
    page asks.

  Each call asks again, and nothing is remembered. While sharing, a bar and a tab badge name
  the site, with "Stop sharing", which reloads the page. On macOS, a missing Screen
  Recording permission is explained, with a button to System Settings.

  Tested automatically:
  - sharing a tab for real (a live track);
  - every refusal;
  - the picker, with fake screens and windows.

  Not verified:
  - **Real services:** Google Meet, Teams, Zoom and other services in the browser.
  - **Real screens and windows:** never captured by a test, on any OS.
  - **Linux Wayland:** Electron goes through the desktop portal (PipeWire) there; never
    tried.
  - **Windows and Linux X11:** run in CI only.
  - **Audio:** no system audio, only a tab's own sound.
  - **Electron gaps:**
    - The Electron in use cannot stop a capture, so Stop reloads the page (past any
      "Leave site?"). A shared tab that leaves its site ends the share the same way.
    - The Electron in use does not report a page stopping its own share, so the bar stays
      until the page leaves.
    - A tab that has never been shown cannot be shared.
    - On Windows and Linux, only a tab shown in a window can be shared (for example, the
      front tab of another window). A background tab stops rendering there. If the shared
      tab is later hidden, the picture presumably freezes (not verified).

- **Passkeys and security keys (unverified).** No passkey support (also listed under the
  password manager). Electron apps generally cannot use the macOS platform authenticator
  (Touch ID / iCloud Keychain passkeys); USB and NFC security keys through WebAuthn are
  untested. Google, Microsoft, GitHub and many identity providers increasingly expect
  passkeys.
- **Corporate sign-in.**
  - TLS client certificates are always declined (`src/main/security/hardening.ts`,
    `select-client-certificate`): sites that sign in with a certificate or smart card
    fail. Needs a certificate picker and a per-site choice.
  - NTLM and Negotiate (Kerberos) single sign-on is not configured or tested (D-046);
    intranet sites that rely on Windows sign-in will prompt or fail.
  - No managed settings (enterprise policies) for IT to configure the browser.
- **No extensions.** No password manager extensions (1Password, Bitwarden), writing tools,
  reference managers or developer extensions. See "Chrome extensions" below.
- **One profile, no sync.** There is one profile per install (private windows aside): no
  separate work and personal profiles. Nothing syncs between devices: bookmarks, history,
  passwords and AI conversations stay on one machine.
- **Smaller gaps that professionals notice:**
  - No address or payment card autofill (password manager leftovers above).
  - No page translation: only the AI sidebar's "Translate" for selected text, to the UI
    language only.
  - Spell check is off on Windows and Linux; no print preview (both listed above).
  - No DRM video, which also affects some training and webinar platforms (below).
- **Windows and Linux have never been used by a person** (CI only), see below.

## Bigger gaps

Each of these is a project of its own. Some depend on outside parties: certificates,
licences or API terms.

- **Phishing and malware protection.** There is no Safe Browsing, so there are no warnings
  for deceptive or malicious sites or downloads. Downloads get the OS quarantine flag
  (macOS) and Mark-of-the-Web (Windows, untested), but no reputation check. Any provider
  (Google Safe Browsing, etc.) has privacy and API-terms trade-offs that fit the
  local-first stance poorly. Decide deliberately.
- **Automatic updates and code signing.** There is no updater. Builds are unsigned unless
  `DAINAMO_SIGN=1`, and signing has never been exercised. Shipping updates needs signed
  builds: an Apple Developer ID with notarization, and a Windows code-signing certificate.
  See [docs/development.md](docs/development.md).
- **DRM video (Netflix, Spotify web, etc.).** Stock Electron has no Widevine. A fix needs
  castLabs' Electron build (ECS) plus Widevine VMP signing and licensing.
- **Chrome extensions.** Electron's extension support is partial. Not planned yet.
- **Real-world use and other platforms.** Not a feature, but a prerequisite for daily-driver
  confidence:
  - The app has only been tested by automated tests. It has not been used on real sites
    (login flows, video sites, complex web apps).
  - Since D14, CI runs every unit and e2e test, builds the installers, installs them (NSIS
    silently, the deb with apt) and smoke-tests the installed apps on macOS arm64, Windows
    x64 and Linux x64 (Ubuntu 24.04 under Xvfb). Nobody has used the app on Windows or
    Linux: the title bar's look, real key presses and drags, OS dialogs and
    notifications, the installer's UI, uninstalling, Linux desktop integration, other
    distributions and arm64 builds of both are unverified.
  - Skipped or narrowed in CI, with the reason in the test: the import e2e tests on
    Windows (fake-home profile layout), restoring a maximized window on Linux (Xvfb has
    no window manager), plus the tests that were already platform-specific (macOS-only
    behaviour such as staying open without windows, the quarantine attribute).
  - The Docker e2e image is unverified and not run in CI (D-094).
  - The D14 Windows "first-load stall" (a test's first navigation to the loopback fixture
    server got no response within 5 s) was explained in D16: runner disk stalls, which
    surfaced where the first page load waited for Chromium to open the new profile's
    cookie database. The e2e launch on Windows now waits for the app to open it, which is
    what keeps the tests stable (D-102); the app's Windows-only startup warm-up is a small
    latency gain (D-101). Left over: runner stalls can still hit other startup steps (the
    UI page load), and a page load right after launch can still wait for the database on a
    slow or busy disk; measured on CI runners only, a desktop not hanging is inferred. Also
    seen once in D14: an import pacing slice of 258 ms on a slow macOS runner.
  - Other known flakes that passed on their CI retry (docs/phase-1-plan.md, D14), not
    explained by D16: `private.spec.ts` line 183 (Windows; a new private window's UI page
    did not load, a different symptom; it passed five repeats on Windows in D16) and
    `local-network.spec.ts` 155 (macOS; not investigated).
  - On Linux systems that pipe crash dumps to a handler (`systemd-coredump` on the
    Ubuntu runners), the crash panel took over 3.5 s to appear; CI turns dumps off, so
    this is untested on a desktop.

## Rough sizing (as of 2026-11-30)

The "Missing features" list, plus automatic updates, is about four
milestones the size of M5–M9. The other bigger gaps are larger, and some are blocked on
outside parties.
