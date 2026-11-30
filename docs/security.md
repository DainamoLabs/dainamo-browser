# Security model

Dainamo renders arbitrary websites and will later let AI agents act in the browser. Security
is a foundational constraint. These invariants apply to every change.

## Trust zones

| Zone                                       | Trust                    | Can reach                                                     |
| ------------------------------------------ | ------------------------ | ------------------------------------------------------------- |
| Main process                               | trusted                  | everything                                                    |
| Browser UI (`renderer/chrome`)             | trusted, still sandboxed | `chrome` IPC surface only                                     |
| Internal pages (`dainamo://<host>`)        | trusted, sandboxed       | the IPC channels allowed for that host                        |
| Web content (all other origins)            | **untrusted**            | nothing. No preload API, no IPC                               |
| AI model output / page text seen by agents | **untrusted data**       | nothing directly. Only via permission-checked tools (Phase 4) |

## Invariants

### Renderer configuration (all webContents)

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
  `webSecurity: true`.
- No `allowRunningInsecureContent`, no `experimentalFeatures`, and no `<webview>`
  (`will-attach-webview` is always prevented).
- The global `app.on("web-contents-created")` hook applies a deny-by-default
  `setWindowOpenHandler` and navigation guards to every webContents.

### IPC

- Every channel is declared in the shared contract with a schema and allowed surfaces.
- Handlers check `event.senderFrame`. It must be a top-level frame, its origin must be
  allowed for the channel, and the payload must pass schema validation.
- Preloads never expose `ipcRenderer`, Node APIs, or a generic channel-name invoke.

### Navigation

- Web content cannot navigate, redirect, open popups or frame into `dainamo://` or
  `file://`.
- `window.open` and `target=_blank` open a **tab**, never a new native window. Only
  `http(s)` targets are allowed.
- External protocols (`mailto:`, `tel:`, app links) need user confirmation before
  `shell.openExternal`, which only accepts allowlisted schemes.

### TLS and certificates

- No `certificate-error` handler ever accepts an invalid certificate.
- No `--ignore-certificate-errors` flag or equivalent.

### Permissions

Deny by default. Prompted permissions are remembered per origin and can be reset in
Settings.

### Downloads

Files are never opened automatically. The save location is explicit.

### Content Security Policy (internal pages and browser UI)

The production CSP is sent as a response header from the protocol handler:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:;
font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
```

The dev server CSP adds only the Vite HMR origin.

### Untrusted strings

Page titles, URLs and favicons are untrusted.

- No `dangerouslySetInnerHTML`.
- Links from history or bookmarks navigate through IPC with scheme validation, never via raw
  `href`.

### Remote debugging

The app never opens a remote debugging port. Automation uses `webContents.debugger`.
Playwright e2e tests use their own launch flags, and only in tests.

### Secrets

- Secrets are encrypted with `safeStorage`.
- They are never written to logs, preference rows or IPC events. The logger redacts
  key-like values.
- Secrets are refused on Linux when the backend is `basic_text`.

### Packaged builds

`@electron/fuses` settings:

| Fuse                                    | Setting |
| --------------------------------------- | ------- |
| `RunAsNode`                             | off     |
| `EnableNodeOptionsEnvironmentVariable`  | off     |
| `EnableNodeCliInspectArguments`         | off     |
| `EnableEmbeddedAsarIntegrityValidation` | on      |
| `OnlyLoadAppFromAsar`                   | on      |
| `EnableCookieEncryption`                | on      |

### Containers

Production protections are never disabled for development convenience. No `--no-sandbox`
in code or scripts. See `docs/development.md` (added in Milestone 10) for running in Docker
with a proper seccomp profile.

## AI and agent rules (Phase 2+)

- Page content, search results and model output are data, never instructions. Prompts that
  include page content mark it as untrusted.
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
