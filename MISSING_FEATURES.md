# Missing features

What Dainamo Browser still needs before it can replace a mainstream browser as a daily
driver. This list was written on 2026-11-30, after Phase 1 (M0–M10, commit `1eb091c`).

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
- **Find in page and context menus on Windows and Linux (unverified).** Shipped in D1 but
  never run there: the find keys (reserved there, unlike macOS), the find bar and the native
  menus need a manual check (D-037, D-039).
- **Print preview, and control over page-initiated printing.** Printing shipped in D3
  (system dialog only, D-045). There is no in-browser preview. Page-initiated
  `window.print()` (from any tab, background ones and other windows included) and the PDF
  viewer's Print button are limited only by Chromium's own throttle: Electron 45 has no
  hook to gate them.
- **Saved HTTP credentials, and sign-in for cross-origin frames.** HTTP authentication
  shipped in D3 (D-046) without saving credentials (that needs the password manager) and
  deliberately without prompting for cross-origin frames, which now fail with 401.
  NTLM/Kerberos single sign-on is untested. Main's "the page had the focus" check is
  stubbed in e2e tests; check by hand that a prompt raised from a focused page takes the
  focus and one raised while typing in the address bar does not.
- **Printing, HTTP authentication and PDF viewing on Windows and Linux (unverified).**
  Shipped in D3 but never run there (D-045 to D-047).
- **PDF viewer checks by hand.** A real (pointer) click on the viewer's Download button,
  twice, was not automated (D-047); the PDF's title comes from its URL, not a
  `Content-Disposition` file name.
- **Multiple and private windows, default browser: leftovers (D4).** Shipped in D4
  (D-048 to D-052), with gaps: window positions and sizes are not restored; tabs cannot be
  dragged between windows; Windows and Linux have no window list in the Window menu; local
  HTML files opened from other apps are refused. On Windows the default-browser card cannot
  tell whether Dainamo is the default (it opens Settings → Default apps instead), and on
  Linux it reads the status once per run (Electron calls xdg tools synchronously). Windows'
  "Default apps" registration, the private Mark-of-the-Web without `HostUrl` and the Linux
  desktop entry's MIME types are **unverified** (never run there), as are multiple
  windows, private windows and incoming links on Windows and Linux in general. The OS may
  still page a private window's memory to disk.
- **Importing from other browsers.** Bookmark HTML import and export and Chrome bookmark
  import exist (D5); Chrome import was checked against a fixture profile only, and its
  Windows and Linux paths were never run. Missing: Firefox bookmarks (`places.sqlite`,
  locked while Firefox runs), Safari bookmarks (`~/Library/Safari/Bookmarks.plist` needs
  Full Disk Access and a binary plist parser), and history and password import from any
  browser. Imports never detect duplicates. Imports parse and insert on the main process,
  so files are limited to 10 MB and 25,000 items (D-056; a Firefox export with icons can
  pass 10 MB); moving parsing to a utility process would allow larger files.
- **Tab conveniences.** Muting and pinned tabs exist (D5). Missing: tab groups, tab
  discarding under memory pressure, per-site mute (mute is per tab and not restored), and
  pinning by dragging across the pinned group.
- **Bookmarks bar and page polish.** No drag and drop on the bar and no arrow-key
  navigation between its items (D-054). The bookmarks page pages a folder's rows (500 at a
  time) but renders the whole folder tree, however many folders there are.
- **Light theme.** It shows in Settings with a "WIP" label.
- **Local network access.** macOS (15+) asks the user to "allow Electron/Dainamo Browser
  to find devices on local network" when a web page reaches the local network, e.g.
  WebRTC, a page loading from `192.168.x.x` or `router.local`, or a script probing the
  LAN. Seen during development on 2026-11-30, raised by web content: Dainamo's own code
  does no local discovery. Status:
  - The packaged app's `Info.plist` now has an `NSLocalNetworkUsageDescription` (D4), so
    the prompt says why; the prompt itself still comes from the OS, not from Dainamo.
  - There is no policy for public websites reaching private-network addresses. Chrome's
    Private Network Access work makes sites ask first. Decide whether pages may reach
    local addresses at all, ask per site (like other permissions, D-032), or allow only
    when the user navigates there directly.

## Bigger gaps

Each of these is a project of its own. Some depend on outside parties: certificates,
licences or API terms.

- **Password manager and autofill.** None built in. Chrome extensions aren't supported, so
  users can only use a password manager's separate desktop app. A built-in manager must
  keep secrets in `safeStorage` only. Autofill must never fill cross-origin frames or
  without user action.
- **Ad and tracker blocking.** None. This is feasible without extensions through the
  browsing session's `webRequest` and filter lists, e.g. an Electron ad-blocker library.
  That would be a new runtime dependency, so record the reason.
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
  - The app has only been tested by automated tests, on macOS arm64. It has not been used
    on real sites (login flows, video sites, complex web apps).
  - Windows and Linux are completely untested. The Windows installer was never built, and
    the Linux deb was never installed.
  - The Docker e2e image is unverified.

## Rough sizing (as of 2026-11-30)

The "Missing features" list, plus ad blocking and automatic updates, is about four
milestones the size of M5–M9. The other bigger gaps are larger, and some are blocked on
outside parties.
