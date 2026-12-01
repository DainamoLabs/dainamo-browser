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

- **Find in page (Cmd/Ctrl+F).** Not built. It was the M9 stretch goal. There is no
  `findInPage` and no find bar. Cmd/Ctrl+F currently reaches the page.
- **Right-click context menu.** There is no `context-menu` handler, so there is no "Open
  link in new tab", no "Copy link" and no "Save image as". Spellcheck is enabled in
  `webPreferences`, but suggestions have nowhere to appear. Copy and paste work only
  through the Edit menu and its shortcuts.
- **Address-bar suggestions.** There is no autocomplete from history, bookmarks or open
  tabs. Users must type full URLs or search.
- **Printing (Cmd/Ctrl+P).** No print command and no print preview.
- **HTTP authentication.** The `login` event (Basic/Digest auth and proxy auth) is not
  handled, so sites that use a browser credential prompt fail. It needs a main-owned prompt
  with the origin clearly shown. Credentials must never be stored outside `safeStorage`.
- **PDF viewing (unverified).** Electron's built-in PDF viewer is not enabled. There is no
  `plugins` setting, so PDFs most likely download instead of opening in a tab. Confirm
  before building anything.
- **Multiple windows and private windows.** The UI opens only one window, though the
  architecture supports more. There is no private or incognito window, which would need an
  in-memory session partition.
- **Default-browser registration and opening links from other apps.** There is no
  `setAsDefaultProtocolClient` and no `open-url` / `second-instance` URL handling, so links
  clicked in other apps don't open in Dainamo.
- **Importing from other browsers.** No bookmark, history or password import from Chrome,
  Safari or Firefox, and no bookmark HTML import.
- **Bookmark folders.** The bookmarks list is flat, with no folder UI.
- **Tab conveniences.** No tab muting (`setAudioMuted`), no pinned tabs, no tab groups, and
  no tab discarding under memory pressure.
- **Light theme.** It shows in Settings with a "WIP" label.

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
