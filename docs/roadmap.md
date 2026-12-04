# Roadmap

**Your web. Your models. Your rules.**

| Phase | Theme                      | Status                                                         |
| ----- | -------------------------- | -------------------------------------------------------------- |
| 1     | Browser foundation         | **done**, see [phase-1-plan.md](phase-1-plan.md) (also D1–D17) |
| 2     | AI integration             | **done** (P2-1–P2-5), see [phase-2-plan.md](phase-2-plan.md)   |
| 3     | Contextual intelligence    | **done** (P3-1–P3-4), see [phase-3-plan.md](phase-3-plan.md)   |
| 4     | Agentic browsing           | not started                                                    |
| 5     | Memory and personalization | not started                                                    |
| 6     | Public release             | not started                                                    |

## Phase 1 — Browser foundation

- A secure Electron shell with WebContentsView tabs.
- Navigation and the address bar, with configurable search.
- New-tab page with shortcuts.
- History, bookmarks, session restore and downloads.
- Settings, keyboard shortcuts, and an AI sidebar placeholder.
- Typed IPC, tests and documentation.

## Phase 2 — AI integration

- Connections to local and cloud models: Ollama, llama.cpp, LM Studio, OpenAI-compatible
  endpoints, OpenAI, Anthropic and Gemini.
- Model configuration UI, with API keys stored via `safeStorage`.
- Streaming chat in the sidebar, with cancellation.
- Awareness of the current page, page summarization and actions on selected text.
- Replace the "WIP" new-tab feature cards with working features.

## Phase 3 — Contextual intelligence

- Awareness across tabs and explicit context selection.
- Research across multiple pages.
- AI-assisted tab organization.
- Persistent conversations stored in SQLite.

## Phase 4 — Agentic browsing

- Structured browser tools over in-process CDP.
- Autonomous navigation and multi-step tasks.
- Permission and approval system (see [security.md](security.md)).
- Agent activity visualization, with cancellation.

## Phase 5 — Memory and personalization

- Semantic browsing history and local embeddings (`sqlite-vec`).
- Persistent AI memory that users can inspect and delete.
- Retrieval of relevant context.

## Phase 6 — Public release

- Performance work and tab discarding.
- External security review.
- Testing on Windows, macOS and Linux (X11 and Wayland).
- Signed installers and secure auto-updates, with a routine for shipping Electron (Chromium)
  security releases promptly.
- The blockers for professional use listed in
  [MISSING_FEATURES.md](../MISSING_FEATURES.md) (screen sharing, passkeys, client
  certificates and corporate sign-in, extensions, profiles and sync), each either solved
  or documented as out of scope.
- User documentation and public distribution.
