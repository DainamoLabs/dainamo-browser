# Phase 2 implementation plan — AI integration

Goal: real, model-agnostic AI in the browser, local-first, without weakening any invariant
in [security.md](security.md). Scope comes from [roadmap.md](roadmap.md), "Phase 2". As in
Phase 1, record "done" in a milestone's status only for work that is implemented and tested.

Ground rules for every Phase 2 milestone:

- **Nothing leaves the machine unless the user configured a provider and asked for
  something.** No telemetry, no background model calls, no "phone home". A request to a
  remote provider happens only on an explicit user action, and the UI always shows where a
  request goes (local or the named remote provider).
- **Providers run in main** (or a utility process), never in a renderer. API keys go through
  `safeStorage` only (the D17 cipher rules apply, including refusing Linux without a real
  keyring) and never reach a renderer, a log, settings or a crash report.
- **Model output and page text are untrusted data** (security.md trust table). Model output is
  rendered as text/limited Markdown: no raw HTML, no remote images or other automatic
  fetches, links only http(s) and only on a click that shows the URL. Page text enters
  requests only as `untrusted-text` parts (`src/core/ai/types.ts`), only on a user action.
- `src/core/ai` stays Electron-free; provider adapters that need Node or Electron live in
  `src/main/ai`.

## Shared seam: `ModelRegistry` (main process)

P2-1 implements it in `src/main/ai/model-registry.ts`; P2-2 and later consume it (P2-2 may
build against a fake until P2-1 is merged). Shape (P2-1 may refine names, not semantics, and
records the final shape in its decision):

```ts
interface ModelSelection {
  readonly providerId: ProviderId
  readonly modelId: ModelId
}

interface ModelRegistry {
  /** Configured, enabled providers (adapters implementing `ModelProvider`). */
  providers(): readonly ModelProvider[]
  provider(id: ProviderId): ModelProvider | null
  /** The user's default model, or null when nothing is configured. */
  defaultModel(): ModelSelection | null
  /** Fires when providers, keys or the default model change. Returns an unsubscribe. */
  onChange(listener: () => void): () => void
}
```

Streaming uses `ModelProvider.chat(request, { signal }) → AsyncIterable<ChatEvent>` as already
defined in `src/core/ai/types.ts`.

## Numbering

| Milestone | Decisions   | Migration |
| --------- | ----------- | --------- |
| P2-1      | D-110–D-114 | 013       |
| P2-2      | D-115–D-119 | 014       |
| P2-3      | D-120–D-124 | 015       |
| P2-4      | D-125–D-129 | 016       |

## Milestones

### P2-1 — Model connections

Provider adapters behind `ModelProvider` for Ollama, llama.cpp (server), LM Studio,
OpenAI-compatible endpoints, OpenAI, Anthropic and Gemini; `ModelRegistry`; a model settings
UI (add/edit/remove a provider, endpoint, API key, test connection, list models, default
model); API keys in `safeStorage`; no network traffic until a provider is configured.

**Status: planned.**

### P2-2 — Streaming chat in the sidebar

Replaces the M9 placeholder sidebar: model picker, streaming responses, cancellation, error
states, safe rendering of model output. Conversations live in memory only (persistence is
Phase 3).

**Status: planned.**

### P2-3 — Page awareness and selected-text actions

"Ask about this page", page summaries, and actions on selected text (explain, translate,
rewrite…), sending page content only on a user action and only as untrusted data.

**Status: planned.**

### P2-4 — Working new-tab features

Replace the "WIP" feature cards on the new-tab page with working entry points into Phase 2
features; keep cards for later phases clearly marked.

**Status: planned.**
