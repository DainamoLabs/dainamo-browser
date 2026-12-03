# Development guide

How to set up a machine, run and test Dainamo Browser, build installers and fix the usual
problems. Rules for changing code are in [AGENTS.md](../AGENTS.md); the design is in
[architecture.md](architecture.md) and the security rules in [security.md](security.md).

What has been verified where: development happens on **macOS (Apple silicon)**. Since D14,
[continuous integration](#continuous-integration) runs the checks, unit tests, e2e tests,
packaging and a smoke test of the installed app on macOS (arm64), Windows (x64) and Linux
(x64, Ubuntu 24.04). What only a person can check (real dialogs, real drags between
windows, the OS's own integration) is still verified on macOS only. The Linux e2e Docker
image and code signing are written but **not verified**; this guide says so wherever it
matters.

## Host setup

All platforms:

- **Node.js 24.11 or newer** (scripts run TypeScript directly through Node's type
  stripping; Electron 45 itself runs Node 24, and CI uses Node 24 from `.nvmrc`; on
  Node 22 some unit tests fail, D-090, D-100) and
  **npm 11** (`npm install -g npm@11`). npm 11 enforces the `allowScripts`
  list in `package.json`: install scripts are denied unless approved there (D-008).
- `npm install`. Electron downloads its binary the first time it runs, not at install time.
  Behind a proxy or offline, see [Troubleshooting](#electron-binary-download).

macOS (verified): Xcode Command Line Tools (`xcode-select --install`) for `codesign`,
`hdiutil` and `ditto`, which packaging uses.

Windows (verified on CI's `windows-2025` runners, not on a developer machine): a normal
Node.js install does; building the NSIS installer needs no extra tools. Check out with
LF line endings (`.gitattributes` asks for them; D-090). Windows long paths may need
enabling for `node_modules`.

Linux (verified on CI's `ubuntu-24.04` runners, not on a desktop): Electron's runtime
libraries (GTK 3, NSS, libgbm, ALSA, libsecret …; the runner image has them) and, for
headless runs, Xvfb. Chromium's sandbox must work: on Ubuntu 23.10+ that takes an AppArmor
profile for the Electron binary, see [Continuous integration](#continuous-integration) and
[Linux sandbox errors](#linux-sandbox-errors).

## Everyday commands

| Command                 | What it does                                                               |
| ----------------------- | -------------------------------------------------------------------------- |
| `npm run dev`           | launches with HMR (renderer) and rebuild-on-change (main, preloads)        |
| `npm run check`         | typecheck (5 environments) + lint + format check + unit tests              |
| `npm test`              | unit tests (Vitest)                                                        |
| `npm run test:e2e`      | builds `out/`, then runs the Playwright `_electron` tests against it       |
| `npm run build`         | production bundles in `out/` + `scripts/verify-build.ts`                   |
| `npm run dist:dir`      | build + unpacked app in `dist/` (fastest packaging check)                  |
| `npm run dist`          | build + installers for the host platform, then `scripts/verify-package.ts` |
| `npm run dist:mac`      | … macOS dmg + zip (host architecture; `npm run dist:mac -- --universal`)   |
| `npm run dist:win`      | … Windows NSIS installer (x64); built and installed by CI                  |
| `npm run dist:linux`    | … Linux deb (host architecture; `-- --x64`); built and installed by CI     |
| `npm run test:packaged` | checks the packaged app in `dist/` and smoke-tests it (needs `dist:dir`)   |
| `npm run brand:icons`   | re-renders `resources/icons` from `resources/brand/dainamo-app-icon.svg`   |

`npm run lint` runs ESLint with a 4 GB heap (`--max-old-space-size=4096`): type-aware
linting holds the TypeScript programs of every environment at once, and at P3-2 it passed
Node's default of about 2 GB on CI's macOS runners (out of memory).

The `dist*` scripts run `scripts/dist.ts`, which passes any extra arguments after `--` to
electron-builder (`--universal`, `--x64`, `--arm64`, `--dir`, …; `--publish` is refused)
and then runs `scripts/verify-package.ts`.

### Trying model connections with a local Ollama

1. Install Ollama (ollama.com) and pull a small model: `ollama pull llama3.2:3b`. Ollama
   listens on `http://127.0.0.1:11434` by default.
2. `npm run dev`, then open Settings → AI (or `dainamo://settings/ai`), click **Add provider**,
   keep **Ollama** and its preset address, and click **Add provider**.
3. Expand the provider, click **Test connection**: the models Ollama has appear. Pick one
   as the default model.

LM Studio (start its server; preset `http://127.0.0.1:1234/v1`) and llama.cpp's
`llama-server` (preset `http://127.0.0.1:9931/v1`; older builds use port 8080) work the
same way. The dev profile is separate from your real one (D-034). Saving a cloud provider's
API key uses the OS keychain (safeStorage), so macOS may ask whether the app may use its
keychain item the first time. Chat itself arrives with P2-2; until then nothing beyond Test
connection contacts a provider.

Project layout: see [architecture.md, "Directory structure"](architecture.md#directory-structure).
Packaging lives in `electron-builder.config.ts`, `build/` (entitlements) and
`scripts/packaging/`.

## Profiles (user data directories)

| Run                                      | Profile directory (macOS)                           |
| ---------------------------------------- | --------------------------------------------------- |
| packaged app                             | `~/Library/Application Support/Dainamo Browser`     |
| unpackaged (`npm run dev`, `electron .`) | `~/Library/Application Support/Dainamo Browser Dev` |
| anything with `--user-data-dir=<dir>`    | `<dir>` (e2e tests, smoke test, throwaway profiles) |

On Windows the parent is `%APPDATA%`, on Linux `$XDG_CONFIG_HOME` or `~/.config`.

Development runs use their own profile (D-034) because a packaged build and a development
build must not share one:

- The packaged app has the **EnableCookieEncryption** fuse on, so it encrypts cookies with a
  key from the OS keychain ("Dainamo Browser Safe Storage" on macOS). Unpackaged Electron
  has the fuse off. Once the packaged app has encrypted a profile's cookies, an unpackaged
  run cannot read them, so pointing both at one profile loses sign-ins.
- A development branch may add migrations; the installed version then refuses that profile
  as "created by a newer version" (D-018).

The profiles are separate, but the macOS Keychain item holding the cookie key ("Dainamo
Browser Safe Storage") is shared by every build with that app name. A rebuilt, ad-hoc
signed app counts as a different program, so macOS may ask whether it may use the item; the
packaged smoke test passes `--use-mock-keychain` to avoid that prompt.

Note for existing checkouts: before M10, development runs used `Dainamo Browser`, which is
now the packaged app's directory. Delete or rename it if you do not want the packaged app to
pick up your old development profile.

**Default browser in development.** Settings → Startup → Default browser shows the status
but its "Make default" button is disabled in unpackaged runs (`npm run dev`, e2e), and main
refuses the request too (D-052): registering would send links from other apps to the
development copy of Electron. Test it with a packaged build (`npm run dist:dir`). On
Windows the button opens Settings → Default apps instead (untested). To undo
it on macOS, choose another default browser in System Settings → Desktop & Dock. Links
from other apps can be simulated in e2e with `app.emit('open-url', …)` and
`app.emit('second-instance', …)` (`tests/e2e/default-browser.spec.ts`).

A profile contains `profile/dainamo.db` (SQLite, WAL), `profile/wallpaper/`,
`profile/downloads-pending/`, `logs/main.log` (JSON lines, secrets redacted) and Chromium's
own data (cookies, cache, local storage) under the same directory.

## Testing

### Unit tests

`npm test` runs every `*.test.ts` next to its code in `src/`, plus `scripts/**/*.test.ts`
(packaging rules). Storage tests use `openTestDatabase()` and `testLogger()` from
`src/main/storage/testing.ts`. Modules that import `electron` are not unit-tested directly;
keep logic in pure functions next to them and test those.

### e2e tests

`npm run test:e2e` builds `out/` and runs `tests/e2e/*.spec.ts` with Playwright's
`_electron` against the **unpackaged** build, one worker, serially.

- Each test launches the app with `--user-data-dir=<temp dir>` (`launchApp()` in
  `tests/e2e/support/launch.ts`), so tests never touch your profiles. Pass
  `launchApp({ userDataDir })` to relaunch with the same profile, and
  `launchApp({ env })` for extra environment variables.
- `launchApp()` turns off Playwright's default `prefers-color-scheme: light` emulation
  (`colorScheme: null`), so pages follow the app's own theme (D-059).
- `launchApp()` passes `chromiumSandbox: true`: without it Playwright starts Electron with
  `--no-sandbox` on Linux (D-091). `security.spec.ts` fails if the app's command line has
  `--no-sandbox`, and on Linux checks each renderer's seccomp filter and PID namespace.
- On Windows, `launchApp()` returns once the app has logged `cookie database opened`
  (D-102): every page load that may send cookies waits for that database, and on stalled
  Windows runners opening it for a new profile took seconds. The wait gives up after 20 s,
  closing the app and attaching its log. macOS and Linux launches don't wait. Pass
  `waitForCookieStore: false` to look at the app's own startup (`first-load.spec.ts`).
  `readMainLog()` and `waitForMainLog()` read the app's log from a test.
- `DAINAMO_E2E_NET_LOG=1` makes each launch write Chromium's net-log (`--log-net-log`) into
  the test's output folder; it is kept and attached for failed tests only. Read one with
  `tests/e2e/support/net-log.ts`, or load it into Chromium's NetLog viewer
  (netlog-viewer.appspot.com). That is how D16 found where a stalled request waited.
- `killApp()` simulates a crash (SIGKILL; the whole process tree on Windows) and waits
  until every process of the app has exited. A failed test gets the app's `main.log`
  attached when it closes the app through `LaunchedApp.close()`.
- Fixture servers are all on loopback, which the local network gate treats as local. To
  test a "public" site reaching the local network (D-060), pass
  `env: { DAINAMO_E2E_PUBLIC_ORIGINS: '<origin>' }` (exact http(s) origins, comma
  separated, at most 8; ignored by packaged builds), as `local-network.spec.ts` does.
- Ad and tracker blocking (D15) is on in every e2e test with the bundled EasyList and
  EasyPrivacy. A fixture whose path or class names a list rule matches will be blocked or
  hidden there too. `adblock.spec.ts` builds the engine from its own rules with
  `env: { DAINAMO_E2E_FILTER_RULES: '<rules, one per line>' }` (at most 16 KB) and points
  list updates at a fixture with `DAINAMO_E2E_FILTER_LIST_URLS` set to
  `easylist=http://127.0.0.1:<port>/…,easyprivacy=http://127.0.0.1:<port>/…` (D-099).
  Both are ignored by packaged builds.
- The AI chat (P2-2) has no model in e2e tests unless one asks for fake ones:
  `env: { DAINAMO_E2E_FAKE_MODELS: 'local' }` (a local and a remote fake provider, the
  local one the default), `'remote'` (the remote one the default), `'no-default'` (both,
  no default model) or `'none'` (D-119;
  ignored by packaged builds). The fake answers depend on the message: `/echo <text>`,
  `/slow`, `/hang`, `/error <code>`, `/network`, `/burst <n>`; anything else is echoed as
  `<model> heard: <text>`. `chat.spec.ts` copies an answer, so it also overwrites the
  system clipboard. To try the chat by hand, run `DAINAMO_E2E_FAKE_MODELS=local npm run dev`.
- The password manager (D17) is on in every e2e test and uses the OS keychain only once a
  login is saved or read. `passwords.spec.ts` replaces it with
  `env: { DAINAMO_E2E_FAKE_SAFE_STORAGE: '1', DAINAMO_E2E_REAUTH: 'allow' }` (or `'deny'`,
  or `'none'` for a machine without re-authentication) so no keychain or Touch ID prompt
  appears (D-109); both are ignored by packaged builds. A test that signs in to a fixture
  page may see the offer to save bar. The real encryption is checked only on Linux, by the
  packaged smoke test: `node scripts/smoke-packaged.ts` checks logins are refused without a
  keyring, and `--login-keyring`, run in a session with an unlocked GNOME Keyring, that
  they are encrypted with it (D-104; CI's "Login encryption with an unlocked GNOME
  Keyring" step shows how to start one with `dbus-run-session`).
  `passwords.spec.ts` copies a password, so it overwrites the system clipboard (cleared
  again at the app's quit).
- Model providers (P2-1): `ai-models.spec.ts` starts a fixture server per wire format on
  127.0.0.1: Ollama's `/api/tags`, OpenAI's `/v1/models` (checking the Bearer key),
  Anthropic's `/v1/models` (checking `x-api-key` and `anthropic-version`) and Gemini's
  `/v1beta/models` (checking `x-goog-api-key`), plus a self-signed https server that must be
  refused. Local kinds are simply given the fixture's address. The cloud kinds' addresses
  are fixed, so the test points them at fixtures with
  `env: { DAINAMO_E2E_AI_ENDPOINTS: 'openai=http://127.0.0.1:<port>/v1,anthropic=…,gemini=…' }`
  (cloud kinds and `http://127.0.0.1` only; ignored by packaged builds, D-114), together with
  `DAINAMO_E2E_FAKE_SAFE_STORAGE=1` for the keys. Streaming chat, errors, malformed and huge
  streams and cancellation are covered per adapter by unit tests against fixture streams
  (`src/main/ai/adapters/adapters.test.ts`); no test talks to a real model.
- Tests never use the internet. `tests/e2e/support/fixture-server.ts` serves pages from
  `127.0.0.1` (and https with a self-signed certificate where needed), records requests
  and can delay responses.
- The window may not have OS focus while tests run, so check `document.activeElement`
  instead of `toBeFocused`. Use `browserUi()` for the browser UI page: Playwright also lists
  every tab's webContents as a page.
- Flakes: fix the cause. Wait on state (`expect.poll`, `tabsState`), not on timeouts. Close
  apps in `afterEach` so a failure does not leak a running app into the next test. CI
  retries a failed test once (local runs never do); a test that passes on its retry shows
  as "flaky" in the run's log and annotations: treat it as a bug to look into (D-090).
- Failure traces land in `test-results/` (`npx playwright show-trace <trace.zip>`).

### Packaged-app tests

Playwright cannot drive a packaged build: it attaches through the Node inspector, which the
EnableNodeCliInspectArguments fuse disables. After `npm run dist:dir` (or `dist`):

- `scripts/verify-package.ts` (also run by every `dist*` script) checks each unpacked app
  in `dist/` by reading files: the fuses and the `app.asar` file list (entry points present;
  only `out/**` and `package.json`, so no sources, tests, docs, source maps or
  `node_modules`; nothing unpacked outside the `sqlite-vec` pattern). On macOS it also
  checks the bundle id, the usage descriptions, the asar integrity entry and
  `codesign --verify --deep --strict`. For Windows apps it checks fuses and the archive only
  (not the integrity hash embedded in the exe). It unpacks every `.deb` with `ar` and `tar`
  and fails if a desktop entry or install script passes a sandbox-disabling switch, and it
  fails on any AppImage (D-036).
- `scripts/smoke-packaged.ts` launches the host's packaged app five times with a
  throwaway profile and `--use-mock-keychain` (so a rebuilt, differently signed app never
  waits on a keychain prompt for its cookie key). First: it must log "browser UI loaded",
  migrate the database to the latest schema, stay up for 5 s, quit with exit code 0 on
  SIGTERM and log no warnings or errors. Second: the same with
  `--dainamo-check-import-process` and `DAINAMO_SMOKE_IMPORT_CHECK=1` (the switch alone
  does nothing), which must also log "import process check passed" (the import
  sandbox's page, script and WebAssembly SQLite load from `app.asar` and parse a bookmark
  file and a database with a write-ahead log) and "import sandbox isolation check passed"
  (fetch, XHR, WebSocket, images, module imports, beacons and `file://` reads from inside
  the sandbox all fail and reach a local server zero times; D-087, D-089). Then with the
  e2e filter overrides set, which must log "filter engine loaded" with source `bundled`
  (the engine loads from `app.asar` and the overrides are ignored; D-095, D-099). Then: with
  `ELECTRON_RUN_AS_NODE`,
  `NODE_OPTIONS`, `--inspect` and a dev-server URL set, which the app must ignore. Last:
  with `--no-sandbox`, which it must refuse (on macOS an error dialog appears briefly; the
  test kills the app once the refusal is logged). It quits the app with SIGTERM on macOS
  and Linux and with `taskkill` (no `/F`: a window close) on Windows, and on Linux also
  checks that every renderer runs under seccomp-bpf (D-092). `--executable <path>` tests
  another copy than the one in `dist/` (an installed app). Run on all three platforms by
  CI.

Run both with `npm run test:packaged`.

## Filter lists and third-party notices

The ad and tracker blocker (D15) ships EasyList and EasyPrivacy in
`resources/filter-lists/` with `lists.json` (versions, rule counts, sha256). The build
checks them against `lists.json` and parses them into `out/main/adblock/engine.bin`;
`scripts/verify-build.ts` checks that file. To refresh them (for a release, say):

```bash
npm run lists:update   # downloads both lists from easylist.to, checks them, rewrites lists.json
npm run build          # rebuilds the engine
```

Commit the lists and `lists.json` together. The lists are CC BY-SA 3.0 (The EasyList
authors); keep their attribution in `THIRD_PARTY_NOTICES.md`, which `npm run notices`
regenerates from the bundled packages (after `npm run build`) and the filter-list section in
`scripts/third-party-notices.ts`. The build check fails if the notices miss a bundled
package. Run `npm run notices` after adding or updating any bundled dependency.

## Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main` and to milestone branches (`d1*`), on
pull requests and when started by hand (`workflow_dispatch`) (D-090). Each OS gets two
jobs, side by side:

| Job                      | Runner               | Steps                                                                                                              |
| ------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `check and e2e`          | `macos-15` (arm64)   | `npm ci`, `npm run check`, `npm run test:e2e`                                                                      |
|                          | `windows-2025` (x64) | same                                                                                                               |
|                          | `ubuntu-24.04` (x64) | same, after the sandbox host setup; e2e under `xvfb-run` (1920×1080×24)                                            |
| `package and smoke test` | all three            | `npm run dist:dir`, `npm run test:packaged`, `npm run dist` (dmg + zip, NSIS, deb), then the installed app (below) |

The installed app: on Linux the deb is installed with `sudo apt-get install ./dist/*.deb`
and `/opt/Dainamo Browser/dainamo-browser` is smoke-tested (its own AppArmor profile, from
the deb's post-install script, is what lets it sandbox; the job fails if `chrome-sandbox`
came out SUID); on Windows the NSIS installer runs silently (`/S`) and the app it put under
`%LOCALAPPDATA%\Programs\dainamo-browser` is smoke-tested; on macOS the dmg is mounted,
its app passes `codesign --verify --deep --strict` and is smoke-tested in place. The smoke
test takes `--executable <path>` for this (D-092).

Node comes from `.nvmrc` (24) and npm must be 11 (the job checks). Nothing is signed or
published and no secret is used; the workflow only has `contents: read`. The e2e tests
also run when `npm run check` failed, and the installers are built even when the unpacked
app's smoke test failed, so one run shows every failure (the job still fails).

**Reading a failure:**

- The job's log: Playwright's `list` output, with each failing test also annotated on the
  run's summary page (`github` reporter). `gh run view <run id> --log-failed` prints the
  failed steps' logs.
- Every e2e run uploads an artifact `e2e-results-<OS>` (kept 7 days) with `test-results/`
  (a trace and the app's `main.log` for each failed attempt, also when its retry passed:
  `npx playwright show-trace <trace.zip>`) and `playwright-report/` (open `index.html`).
  `gh run download <run id>` fetches it.
- A failed smoke test prints each failed check and the app's stdout and stderr in the log.
- A request that gets no response: rerun the e2e step with `DAINAMO_E2E_NET_LOG=1` (for
  instance in a temporary workflow running the spec with `--repeat-each` and
  `--retries=0`). The failed test's net-log shows where the request waited (proxy
  resolution, the cookie store, connecting, the response); D-101 is an example.

**Linux sandbox on the runners (D-091).** `.github/scripts/linux-sandbox-host.sh` runs
before any Electron binary starts. It sets
`kernel.apparmor_restrict_unprivileged_userns=1` (Ubuntu's default, whatever the runner
image chose), checks that an unconfined `unshare -Ur true` now fails, and installs an
AppArmor profile allowing `userns` for each binary it is given:
`node_modules/electron/dist/electron` for the e2e tests, `dist/linux-unpacked/dainamo-browser`
for the smoke test. That is the profile the deb installs for `/opt`, so Chromium uses the
same namespace sandbox there as on a user's Ubuntu machine. `security.spec.ts` and the
smoke test check it: every renderer must show `Seccomp: 2` and a PID namespace of its own
in `/proc/<pid>/status`. Never "fix" a runner with `--no-sandbox`,
`ELECTRON_DISABLE_SANDBOX` or by relaxing the sysctl.

To reproduce a Linux CI failure on an Ubuntu 24.04 machine: run the script with the
binaries' absolute paths (it needs sudo), then the same commands under
`xvfb-run --auto-servernum --server-args="-screen 0 1920x1080x24"`.

## Building and packaging

`electron-builder.config.ts` is the single packaging config (TypeScript, loaded by
electron-builder through jiti; D-035). `npm run dist*` runs `npm run build` first, so the
package always contains a fresh `out/`.

- **Contents:** `app.asar` holds `out/**` (no source maps) and `package.json` (19 files at
  D13).
  Every library, `zod` included, is bundled into `out/` by Vite and listed in
  `devDependencies`, so no `node_modules` ship (D-036); `scripts/verify-build.ts` fails if
  the main bundle imports anything but `electron` and Node built-ins, or if the import
  sandbox's bundle (`out/main/chunks/import-sandbox-<hash>.js`, the only chunk allowed
  next to `out/main/index.js`) imports or exports anything, calls `import()` or
  `require()`, or uses `Buffer`, `__dirname` or `__filename` (it runs in a sandboxed
  renderer; D-087). It inlines SQLite's WebAssembly build (`@sqlite.org/sqlite-wasm`, a
  devDependency bundled through `scripts/vite/sqlite-wasm.ts`; the bundle is about
  2 MB, 1.2 MB of it the WebAssembly as base64; D-088). The package check requires that bundle and `out/preload/import-sandbox.cjs`
  inside `app.asar`. `asarUnpack` is set
  up for `sqlite-vec`'s loadable library, which is not a dependency yet (Phase 5), so
  nothing is unpacked today.
- **Third-party notices:** `THIRD_PARTY_NOTICES.md` lists every package bundled into the
  app with its version, license and license text (D-088). Each build writes the packages
  it bundled to `out/{main,preload,renderer}/.bundled-packages.json` (from the module
  graph; left out of the package), and `scripts/verify-build.ts` fails when the notices
  file does not match: after adding, removing or updating a bundled library, run
  `npm run build` and then `npm run notices`, and commit the result. A package without a
  LICENSE file needs an entry in `scripts/third-party-notices.ts`. electron-builder copies
  the file next to `app.asar` (`Contents/Resources` on macOS, `resources` elsewhere) and
  `scripts/verify-package.ts` checks it is there and equals the repository's.
- **Fuses** are flipped in the `afterPack` hook from the table in
  `scripts/packaging/fuses.ts` (see [security.md, "Packaged builds"](security.md#packaged-builds)).
  Read them back with `npx @electron/fuses read --app "dist/mac-arm64/Dainamo Browser.app"`.
- **App id:** `com.dainamolabs.browser`, from `APP_ID` in `src/shared/project.ts`. It is an
  **unconfirmed placeholder**; confirm it before the first public build.
- **Output:** `dist/` (git-ignored): `dainamo-browser-<version>-<os>-<arch>.<ext>` plus the
  unpacked app (`mac-arm64/`, `win-unpacked/`, `linux-unpacked/`). Nothing is published
  (`publish: null`, `--publish never`).

### macOS

Targets: dmg and zip for the host architecture (arm64 on Apple silicon). Builds are
**unsigned**: `mac.identity` is `null`, so electron-builder does not pick up a development
certificate from your keychain. Flipping fuses edits the binary, and Apple silicon refuses to
run code without a valid signature, so the fuse step re-signs the bundle **ad hoc**
(`codesign --sign -`). The result runs on the machine that built it.

Downloaded copies carry the quarantine attribute, and Gatekeeper blocks unsigned apps
("damaged" or "cannot be opened"). Testers can allow it in System Settings → Privacy &
Security → Open Anyway, or remove the attribute (`xattr -dr com.apple.quarantine
"/Applications/Dainamo Browser.app"`). Real distribution needs signing and notarization.

`Info.plist` gets usage descriptions for camera, microphone and location (shown by macOS
when a site the user allowed first asks). Without them macOS refuses those devices even
after the user allowed the site.

### Signing and notarization (prepared, not exercised)

Signing is opt-in on macOS and Windows: without `DAINAMO_SIGN=1` the config sets
`mac.identity: null` and `win.signExecutable: false`, so electron-builder signs nothing even
if it finds a certificate. Set `DAINAMO_SIGN=1` together with electron-builder's own
variables; `forceCodeSigning` then makes a build fail rather than silently produce an
unsigned app. Linux packages are not signed.

- **macOS:** a "Developer ID Application" certificate, from the keychain (`CSC_NAME`) or a
  `.p12` (`CSC_LINK` + `CSC_KEY_PASSWORD`). The hardened runtime is on, with the
  entitlements in `build/entitlements.mac.plist` (JIT, camera, microphone, location).
  Notarization runs when one of these sets is present: `APPLE_API_KEY`, `APPLE_API_KEY_ID`
  and `APPLE_API_ISSUER` (preferred), or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and
  `APPLE_TEAM_ID`.

  ```bash
  DAINAMO_SIGN=1 CSC_NAME="Developer ID Application: …" \
    APPLE_API_KEY=… APPLE_API_KEY_ID=… APPLE_API_ISSUER=… npm run dist:mac
  ```

- **Windows:** `CSC_LINK` + `CSC_KEY_PASSWORD` (or Azure Trusted Signing configured in the
  `win` section).

Untested: whether the entitlements are sufficient (for example for loading `sqlite-vec`
under library validation in Phase 5) and the notarization round trip.

### Windows

Target: NSIS installer (x64), per-user, one-click. Packaged builds set the AppUserModelID
to the app id (`app.setAppUserModelId` at startup), as Windows needs for notifications;
unpackaged runs keep Electron's default so they never pose as the installed app. The Squirrel
installer is not used, so `electron-winstaller`'s install script stays denied (D-008).
CI builds the installer, installs it silently (`/S`, into
`%LOCALAPPDATA%\Programs\dainamo-browser`) and smoke-tests the installed app; the
installer's own UI, Start menu entries and uninstalling were never tried.

### Linux

Target: deb only (`dainamo-browser`, category Network), for the host architecture unless
`-- --x64` or `-- --arm64` is passed. Debs built on macOS (arm64 and x64) were unpacked and
inspected: its desktop entry runs
`"/opt/Dainamo Browser/dainamo-browser" %U` and it contains the AppArmor profile below. CI
builds it on Ubuntu 24.04 (x64), installs it with apt and smoke-tests
`/opt/Dainamo Browser/dainamo-browser` under the default user-namespace restriction: the
post-install script's AppArmor profile is what lets it sandbox (D-092). It was never
installed on a desktop (menus, MIME registration, a real session).

**No AppImage (D-036).** electron-builder 26 writes `Exec=AppRun --no-sandbox %U` into an
AppImage's desktop entry and generates an `AppRun` that adds `--no-sandbox` whenever user
namespaces are unavailable, so on Ubuntu 24.04 the app would run unsandboxed. AppImage
returns once it can be built without that fallback. Independently, a packaged build refuses
to start when its command line has `--no-sandbox` (or another sandbox-disabling switch) and
shows an error instead.

Chromium's sandbox needs unprivileged user namespaces, or a SUID-root `chrome-sandbox`.
Ubuntu 23.10+ restricts user namespaces through AppArmor
(`kernel.apparmor_restrict_unprivileged_userns=1`):

- **deb:** electron-builder's post-install script installs an AppArmor profile for
  the binary under `/opt` (when the system's AppArmor supports it) and makes
  `chrome-sandbox` SUID root only on systems without working user namespaces.
  The app must never be started with `--no-sandbox`, and no script or code path adds it.

## Linux e2e in Docker (UNVERIFIED)

Docker is not installed on the development machine, so `docker/e2e.Dockerfile` has never
been built or run, and CI runs the suite on the Ubuntu runner itself instead (D-094). It is a starting point: Debian bookworm with Node 24, npm 11, Electron's
libraries and Xvfb, running `npm run test:e2e` as the unprivileged `node` user under
`xvfb-run`.

Chromium's sandbox inside a container: Docker's default seccomp profile only lets processes
with `CAP_SYS_ADMIN` create namespaces (`clone` with namespace flags, `unshare`, `setns`),
which the sandbox needs. Options, best first:

1. **A seccomp profile that also allows those syscalls** (recommended). Take Docker's
   default profile for your Docker version (`profiles/seccomp/default.json` in the moby
   repository) and add one rule:

   ```bash
   jq '.syscalls += [{"names": ["clone", "unshare", "setns"], "action": "SCMP_ACT_ALLOW"}]' \
     default.json > docker/seccomp-chromium.json
   docker build -f docker/e2e.Dockerfile -t dainamo-e2e .
   docker run --rm --security-opt seccomp=docker/seccomp-chromium.json dainamo-e2e
   ```

   The host must allow unprivileged user namespaces too (on Ubuntu 23.10+ hosts, the
   AppArmor restriction above can apply to container processes).

2. **`--cap-add=SYS_ADMIN`.** Works with the default profile, but gives the container broad
   kernel privileges (mounts, namespaces, many admin operations). Acceptable only for a
   throwaway CI container that runs trusted code; never for a long-lived or shared one.

3. **SUID `chrome-sandbox`** (`chown root` + `chmod 4755` in the image). Docker drops
   `CAP_SYS_ADMIN` from the bounding set, so the setuid helper still cannot create its
   namespaces under the default profile; it does not avoid option 1 or 2.

Never "fix" a container by adding `--no-sandbox` or running as root.

## Troubleshooting

### Linux sandbox errors

`The SUID sandbox helper binary was found, but is not configured correctly` or `No usable
sandbox!`: user namespaces are unavailable. Check `sysctl kernel.unprivileged_userns_clone`
(Debian) and `kernel.apparmor_restrict_unprivileged_userns` (Ubuntu 23.10+). Fix with an
AppArmor profile for the binary, or make `chrome-sandbox` SUID root
(`sudo chown root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 …` for
development). In containers, see the Docker section. Do not use `--no-sandbox`.

### AppArmor (Ubuntu 23.10+)

A minimal profile that lets the binary create user namespaces, in
`/etc/apparmor.d/dainamo-browser` (adjust the path), then `sudo apparmor_parser -r` it:

```
abi <abi/4.0>,
include <tunables/global>

profile dainamo-browser /path/to/dainamo-browser flags=(unconfined) {
  userns,
  include if exists <local/dainamo-browser>
}
```

The deb package installs an equivalent profile itself.

### Tests that take many minutes on a Mac

If a local e2e test reports a duration of many minutes, check whether the Mac slept
(`pmset -g log | grep -E "Sleep|DarkWake"`). While the host sleeps, timers do not run, so a
test's 30 s timeout never fires, and the test usually fails when the host wakes. D16 saw this
(17.4 min for one test, exactly one sleep period). Keep the Mac awake and its lid open for a
full run; `caffeinate -i` did not prevent these maintenance sleeps.

### Stale `out/`

e2e tests and packaging use `out/`, and `npm run test:e2e` and `npm run dist*` rebuild it.
If you run Playwright directly (`npx playwright test`) after changing code, run
`npm run build` first. `npm run dev` writes the same `out/main` and `out/preload`, so a
build is also needed after a dev session before testing.

### Electron binary download

Electron fetches its binary on first run (and electron-builder fetches the platform zip
when packaging), into the cache (`~/Library/Caches/electron` on macOS). Behind a proxy set
`HTTPS_PROXY`; for a mirror set `ELECTRON_MIRROR`. A corrupt download: delete the cache
entry and `node_modules/electron/dist`, then run again.

### SQLite profile problems

- **`dainamo.db.corrupt-<timestamp>` files** next to `profile/dainamo.db`: the database was
  unreadable at startup, so it was moved aside (with its `-wal`/`-shm` files) and a fresh
  one created (D-018). The old file is kept for manual recovery (`sqlite3` can often
  `.recover` it). Delete them when you no longer need them.
- **"This profile was created by a newer version of Dainamo Browser"**: the database's
  schema is newer than this build knows, usually after running a newer branch with the same
  profile. The app quits without touching it. Use the newer build, or start with another
  profile (`--user-data-dir`). Development runs have their own profile for this reason.
- **"database is locked"**: two instances on one profile. The single-instance lock normally
  prevents it; check for a leftover process.
- Logs: `<profile>/logs/main.log`.

### Packaged app does not start (macOS)

- "is damaged and can't be opened": quarantine on an unsigned build (see macOS above).
- Killed at launch with no window: the signature is invalid, usually because the bundle was
  modified after packaging. `codesign --verify --deep --strict "<app>"` should pass;
  rebuild with `npm run dist:dir`.
- Nothing in `logs/main.log`: run the binary from a terminal
  (`"dist/mac-arm64/Dainamo Browser.app/Contents/MacOS/Dainamo Browser"`) to see stderr.
