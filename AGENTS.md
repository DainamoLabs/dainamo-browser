# AGENTS.md — Dainamo Browser

Guidance for AI coding agents and human contributors. Read this file before changing code.

## Product

Dainamo Browser is an open-source (MIT), AI-first desktop browser from Dainamo Labs.
Philosophy: **Your web. Your models. Your rules.**

- It is local-first and model-agnostic, with no mandatory accounts or backend.
- AI is designed into the architecture (context, memory, agents), not bolted on as a
  chatbot.
- It should feel like a polished consumer product, not an admin dashboard.

Current phase: **between Phase 3 and Phase 4.** Phase 1 (browser foundation), the
daily-driver milestones D1–D17, Phase 2 (AI integration, P2-1–P2-5) and Phase 3
(contextual intelligence, P3-1–P3-4) are done; Phase 4 (agentic browsing) has no plan yet.
See [docs/roadmap.md](docs/roadmap.md) and [docs/phase-3-plan.md](docs/phase-3-plan.md). Do not
build Phase 4+ features (agents, autonomous browsing, semantic memory) unless asked. Leave
clean interfaces for them instead.

Dainamo talks to model servers over their HTTP APIs. It never starts or stops model server
processes itself; process management belongs to a dedicated manager such as LLM Hub (P2-5).

## Key documents

| Doc                                          | Read when                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [docs/architecture.md](docs/architecture.md) | before touching process boundaries, tabs, IPC or storage                                                     |
| [docs/security.md](docs/security.md)         | before touching webContents, IPC, navigation, permissions or secrets. **Its invariants are non-negotiable.** |
| [docs/decisions.md](docs/decisions.md)       | before reversing a design choice. Add a new entry when you make one.                                         |
| [docs/phase-1-plan.md](docs/phase-1-plan.md) | to see milestone scope and status (Phase 1 and daily-driver milestones D1–D17)                               |
| [docs/phase-2-plan.md](docs/phase-2-plan.md) | to see Phase 2 (AI integration) milestones, their shared seams and status                                    |
| [docs/phase-3-plan.md](docs/phase-3-plan.md) | to see Phase 3 (contextual intelligence) milestones, their ground rules, order and status                    |
| [docs/development.md](docs/development.md)   | to set up a machine, run tests, build installers or debug a failing setup                                    |
| [MISSING_FEATURES.md](MISSING_FEATURES.md)   | to see what still stands between Dainamo and a daily-driver browser, before planning new work                |

## Stack

- **App:** Electron 45 (WebContentsView), electron-vite, Vite 8, React 19, TypeScript 6.0
  (strict; pinned, see D-001), Tailwind CSS 4, Zustand 5, Lucide icons.
- **Data:** `node:sqlite` (+ `sqlite-vec` later), zod for IPC and settings validation.
- **Tooling:** Vitest, Playwright `_electron`, electron-builder, @electron/fuses.

## Commands

Requires Node.js 24.11+ (scripts run TypeScript directly; Electron 45 itself runs Node 24) and npm 11.

```bash
npm install
npm run dev          # launch with HMR (renderer) and rebuild-on-change (main/preload)
npm run check        # typecheck + lint + format check + unit tests
npm run typecheck    # tsc per environment: shared, main, preload, web, e2e
npm run lint         # eslint (type-aware, includes import-boundary rules)
npm test             # vitest unit tests
npm run test:e2e     # builds, then runs Playwright against the built app
npm run build        # production bundles in out/ + build invariant checks
npm run dist:dir     # build + unpacked app in dist/ + package checks (fastest)
npm run dist         # build + installers for this platform (dist:mac|win|linux)
npm run test:packaged  # package checks + smoke test of the packaged app (after dist:dir)
npm run brand:icons  # re-render resources/icons from the app-icon SVG
```

Setup, testing, packaging, signing, Docker and troubleshooting:
[docs/development.md](docs/development.md).

Before calling a change done, run `npm run check`. Also run `npm run test:e2e` if the
change touches windows, tabs, navigation, IPC, preloads or internal pages, and
`npm run dist:dir && npm run test:packaged` if it touches packaging, fuses, startup paths
or how files are loaded from the app bundle.

### Toolchain notes

- **TypeScript configs** are split by runtime environment. `tsconfig.shared.json` compiles
  `src/shared` and `src/core` without Node types, so Node-only code there fails to compile.
- **Preloads** must stay single, self-contained CommonJS files, because sandboxed preloads
  can't load ES modules or chunks. `scripts/verify-build.ts` enforces this after every
  build.
- **npm install scripts** are denied by default (npm 11 `allowScripts` in `package.json`).
  Electron downloads its binary on first run, so it needs no install script. Approve a new
  dependency's script only with a stated reason.
- **e2e tests** launch the app with `--user-data-dir=<temp dir>`, so they never touch your
  real profile. Unpackaged runs otherwise use a separate `Dainamo Browser Dev` profile
  (D-034).
- **Packaging** is configured in `electron-builder.config.ts`; fuses in
  `scripts/packaging/fuses.ts`. Builds are unsigned unless `DAINAMO_SIGN=1`. Never add
  `--no-sandbox` or weaken a fuse to make packaging or a container work.

## Architecture rules

- **Process boundaries:**
  - `src/main`: Electron main process.
  - `src/preload`: thin, typed bridges.
  - `src/renderer/chrome`: browser UI.
  - `src/renderer/internal`: `dainamo://` pages.
  - `src/renderer/ui`: shared design system.
  - `src/shared`: cross-process contracts and pure logic.
  - `src/core`: Electron-free domain logic, including future AI and agents.
- `core/` and `shared/` must never import `electron` or Node-only modules that renderers
  can't use.
- **Main owns state.** Renderers send intents and render the snapshots main sends back.
  Don't duplicate tab or navigation logic in React.
- **All webContents get `webPreferences` from `secureWebPreferences()`**
  (`src/main/security/web-preferences.ts`). Never build `webPreferences` by hand.
- **Every tab is one WebContentsView.** Never use `<webview>`, iframes for sites, or
  `BrowserView`.
- **Logging and cleanup in main:** log through `createLogger('<scope>')` from
  `src/main/logging`, which redacts secrets. Don't use `console.*`. Register cleanup with
  `onShutdown()` from `src/main/app/lifecycle.ts`.
- **Renderer bridges:** renderers use their app's `bridge.ts` accessor, never
  `window.dainamo` directly and never a global `Window` augmentation.
- Keep `src/main/index.ts` to bootstrap code only. Each feature lives in its own module
  with explicit setup and dispose functions.

## Adding an IPC channel

1. Declare it in `src/shared/ipc/contract.ts` with a zod schema, the response type and the
   surfaces allowed to use it.
2. Implement the handler in `src/main/ipc/handlers/<domain>.ts`.
3. Expose a typed method in the right preload façade. Never expose `ipcRenderer` or a
   generic invoke.
4. Add tests that a valid call succeeds, an invalid payload is rejected and a disallowed
   surface is rejected.

## Code conventions

- **Strict TypeScript.**
  - No `any`; use `unknown` and narrow it.
  - No non-null assertions without a comment explaining why.
  - `import type` for types.
- **Naming:**
  - Modules use kebab-case files (`tab-manager.ts`).
  - React components use PascalCase files (`TabStrip.tsx`).
  - Hooks are named `useX`.
  - Stores are named `xStore`.
- **Exports:** named exports only. No default exports, except where a tool requires one
  (config files).
- **Errors:** never swallow them. Log with context through `src/main/logging`, then rethrow
  or surface the error to the user. An empty `catch {}` is a bug.
- **Resources:** every `on(...)` has a matching removal in the owner's `dispose()`. Tabs,
  windows and services clean up on close and on app quit.
- **Main process:** never block it. No sync file or network I/O on hot paths. Keep SQLite
  queries small and indexed. Heavy work goes to a utility process.
- **UI:** reuse components from `src/renderer/ui`. Use design tokens, not hard-coded
  colors.
- **Untrusted strings:** never render page titles, URLs or history with
  `dangerouslySetInnerHTML`.
- **Dependencies:** prefer platform and Electron APIs. A new runtime dependency needs a
  stated reason in its PR or commit.
- **Tests:** unit tests sit next to their code (`*.test.ts`). e2e tests live in
  `tests/e2e` and must not depend on the internet (a local fixture server arrives in M3).

## Design language

- Dark-first, minimalist and desktop-native.
- Near-black and charcoal surfaces, hairline borders, restrained shadows.
- Orange accent from the turbine-D logo.
- System UI font; Lucide icons at consistent sizes.

Avoid:

- heavy gradients, glows and oversized rounded cards
- gratuitous animation
- generic "AI dashboard" styling

Features that aren't functional yet are labelled **"WIP"**. Don't silently show controls
that do nothing.

## Security (summary — full rules in docs/security.md)

- All webContents use `sandbox`, `contextIsolation`, no `nodeIntegration` and
  `webSecurity`.
- Web content gets **no** preload API. Internal pages get one only on the `dainamo:`
  origin, and main still verifies the sender on every call.
- Never bypass TLS or certificate errors. Never open a remote debugging port. Never add
  `--no-sandbox`.
- Secrets go through `safeStorage` only. Never log secrets or put them in settings.
- Treat page content and model output as untrusted data. Future agent actions with real
  effects need explicit user approval.

## Development environment

- Primary development is on a macOS host. The app must also stay runnable on Linux,
  including in Docker under Xvfb.
- In containers, keep Chromium's sandbox working with a proper seccomp profile. Do not
  disable security to make containers easier.
