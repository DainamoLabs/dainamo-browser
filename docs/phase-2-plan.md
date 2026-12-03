# Phase 2 implementation plan — AI integration

Goal: real, model-agnostic AI in the browser, local-first, without weakening any invariant
in [security.md](security.md). Scope comes from [roadmap.md](roadmap.md), "Phase 2". As in
Phase 1, record "done" in a milestone's status only for work that is implemented and tested.

**Phase 2 status: done (2026-12-03).** P2-1 to P2-5 are merged, each after an independent
security review and a green CI run on macOS, Windows and Linux. Open across the phase:
nothing was tested against a real model, a real LLM Hub or real sites (fixture servers and
pages only), and Windows and Linux were tested only by CI. Leftovers are listed in
[MISSING_FEATURES.md](../MISSING_FEATURES.md) ("AI features: leftovers").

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
| P2-2      | D-115–D-119 | (none)    |
| P2-3      | D-120–D-124 | 014       |
| P2-4      | D-125–D-129 | 015       |
| P2-5      | D-130–D-134 | (none)    |

Migrations are contiguous: P2-2 needed none, so P2-3 took 014 and the later milestones'
numbers moved down by one (D-122).

## Milestones

### P2-1 — Model connections

Provider adapters behind `ModelProvider` for Ollama, llama.cpp (server), LM Studio,
OpenAI-compatible endpoints, OpenAI, Anthropic and Gemini; `ModelRegistry`; a model settings
UI (add/edit/remove a provider, endpoint, API key, test connection, list models, default
model); API keys in `safeStorage`; no network traffic until a provider is configured.

**Status: done (2026-12-02).** Verified results (macOS arm64 only):

- `npm run check` passes, with 2635 unit tests. New tests cover:
  - each wire format against fixture streams: normal, split at 1–64 characters, tool
    calls, 401/403/404/429/500/503, malformed, oversized, cut off, cancelled mid-stream,
    and provider removed mid-stream;
  - the untrusted-text framing, the parsers, the endpoint policy, the transport's limits,
    timeouts, redirects and certificates;
  - key storage (fake cipher, Linux refused without a keyring, origin binding, secure
    delete);
  - the registry, the IPC (valid, invalid, wrong surface) and redaction.
- `tests/e2e/ai-models.spec.ts` (3 tests) runs against fixture servers for the Ollama,
  OpenAI, Anthropic and Gemini formats and a self-signed https server. It checks:
  - adding Ollama, testing it, listing its models and setting the default;
  - OpenAI, Anthropic and Gemini with keys (D-109 keychain stand-in): each key reaches only
    its server and is absent from every renderer's DOM and field values, every AI IPC
    response and `main.log`;
  - removing a provider, and persistence of the config and keys across a restart;
  - the https, LAN-confirmation and certificate refusals.
- Mutations caught:
  - unit tests: allowing http to the internet, allowing unconfirmed LAN http, a full key as
    the hint, error messages quoting the response body, dropping the origin binding, a
    default model falling back to another provider (including local to remote), a disabled
    default kept, other providers' defaults not cleared, plain http to a host name that
    resolves to a public address;
  - e2e: the first and third of these.
- Independent security review: no critical or high findings; its medium and low findings
  are fixed (D-110–D-113). The final CI run passed on all three OSes; one unrelated Windows
  password test passed only on retry (the app took over 20 s to open its cookie database at
  startup, the runner disk stall described in D-101).
- The packaged smoke test checks that a packaged app ignores `DAINAMO_E2E_AI_ENDPOINTS` and
  uses the OS cipher.

Final registry shape: D-110.

Limitations:

- No chat UI yet (P2-2). Streaming chat is tested only in unit tests against fixture
  streams, never against a real model.
- Windows and Linux are untested beyond CI (on Linux, CI tests key refusal without a
  keyring only through the password manager's cipher check).
- Anthropic requests omit temperature (API version 2026-10-21).
- llama.cpp's preset uses port 9931 (current docs); older builds use 8080.
- Model lists are cached for 60 s per provider connection; a listing after that, or an
  explicit refresh, contacts the providers again.
- The check that a plain-http host name doesn't resolve to a public address is unit-tested,
  but its wiring at startup is not (e2e can't resolve a public name offline).
- Providers cannot be reordered.

### P2-2 — Streaming chat in the sidebar

Replaces the M9 placeholder sidebar: model picker, streaming responses, cancellation, error
states, safe rendering of model output. Conversations live in memory only (persistence is
Phase 3).

**Status: done (2026-12-02).** Verified results:

- A streaming chat in the AI sidebar, owned by main, one conversation per window, in memory
  only (D-115). Send, stop (button and Esc), regenerate, new chat, and copy (through main).
  Errors (no model, each provider error code, network, timeout) have friendly copy and link
  to Settings → AI where that helps.
- Bounds, timeouts, a stream cap and coalesced deltas with offsets (D-116). The model's
  Markdown goes through our own parser: no HTML, no images, and http(s) links only, opened
  on a click through main (D-117). A model picker with local and remote badges and a "Sent
  to …" destination label; the shortcut focuses the input from a page; a throttled polite
  live region (D-118). The placeholder's WIP badge is gone.
- Unit tests: 77 new tests (session state machine, coalescer, catalog, IPC handlers
  including another window's conversation, the fake-model switch, Markdown hostile and
  fuzzed input, the cumulative cost of re-parsing streamed hostile answers, rendering,
  deltas); `npm run check` passes with 2712 tests (with P2-1's). e2e: `chat.spec.ts` (8 tests, with
  fake providers, D-119) covers streaming, Stop and Esc, no model, providers without a
  default model, unauthorized, network and rate-limited errors, the picker, hostile
  Markdown (no request in the fixture server's log, no navigation, a link that opens a
  tab only on click), a private window, and two windows with independent chats;
  `sidebar.spec.ts` and `security.spec.ts` were updated. `chat-providers.spec.ts` runs the
  whole path with P2-1: the sidebar's settings link lands on Settings → AI, an OpenAI
  provider is added there with a key (fixture server, D-114) and made the default, and a
  message from the sidebar streams its answer back, sent with the key; the picker lists
  through P2-1's listing without a second request. The full e2e suite (252 passed) passed apart
  from `windows.spec.ts` › "a menu command without a window…", which fails the same way on
  `main` on this machine (the OS did not give the window focus). Mutation checks: making an
  image an `<img>`, or dropping the link-scheme check, fails unit and e2e tests; restoring
  the quadratic trailing-parenthesis count, dropping the destination scan bounds or the
  bare-URL run cache makes the streaming perf test take 37 s, 17 s and 28 s against its
  budget of about 1.1 s (6 times ordinary Markdown, measured in the same run). The packaged
  smoke test checks that a packaged app ignores the fake models.

Limitations: conversations are lost when a window closes (persistence is Phase 3). No
page content is sent (P2-3). Before the picker is first opened, the default model is named by
its id. Only macOS was tested locally; Windows and Linux rely on CI.

### P2-3 — Page awareness and selected-text actions

"Ask about this page", page summaries, and actions on selected text (explain, translate,
rewrite…), sending page content only on a user action and only as untrusted data.

**Status: done (2026-12-02).** Verified results:

- "Ask about this page" and "Summarize page" in the sidebar, and a page context menu with
  "Summarize Page with AI" and, on a selection, Explain, Translate to <UI language>,
  Rewrite (Clearer) and Ask AI About Selection (D-123). Main reads the page in isolated
  world 1120 with a fixed script, top frame only, only on these actions, without form
  values, elements marked editable or text hidden by the common CSS patterns (known gaps
  listed in D-120), capped at 60,000 characters (selections 10,000)
  with a visible "cut" note (D-120). Internal, error, PDF and non-http(s) pages are refused
  with a reason; a site-exception hook exists (D-121).
- A chip shows the title, URL, size, truncation and a preview of exactly what will be sent,
  with a remove button. It goes stale when its tab navigates and main refuses to send it;
  a different page is never sent in its place (D-121). Page text goes only as framed
  `untrusted-text` parts before the user's text, never in the system prompt (D-124).
- Remote providers ask first, naming the provider, with "Don't ask again for <provider>"
  stored per provider and endpoint origin (migration 014, see Numbering) and "Ask again" in
  Settings → AI; local models never ask; private windows always ask and never store or use
  the choice. A provider re-pointed to another address (or from this device to the LAN or
  the internet) asks again, and a card shown for the old address sends nothing (D-122).
- After an independent security review: the reader also skips text hidden by opacity, font
  size, text-indent, clipping, 1 px overflow boxes and off-page positioning, user-modifiable
  elements and `designMode` documents; selection actions are offered in the top frame only
  and the sent message shows the selected text; the confirmation focuses Cancel and
  ignores key repeats; titles are bounded in UTF-16 units; stored choices are dropped when
  a provider moves or is removed.
- Unit tests: `npm run check` passes with 2840 tests (2712 at P2-2): the reader run in a
  `vm` on fake DOMs (forms and passwords, hidden and visually hidden content, editable
  elements and `designMode`, main/article choice, tables,
  shadow roots, the length and node caps, 50,000-deep nesting), answer validation and
  bounds, staleness, the reader's timeout and refusals, page actions (menu, selection
  bounds, site hook), consent rules and store (pruning included), the session's attachment
  and confirmation logic (re-pointed providers: local to remote, origin A to B, and while a
  card is shown), the context menu items (top frame only), the copy, the repository and migration 014, and the IPC
  channels (valid, malformed, other surfaces, another window's conversation). e2e:
  `page-ai.spec.ts` (7 tests) asserts on the bodies the fixture model servers received:
  Summarize sends the page framed and streams the answer, with no form value, typed text,
  hidden or navigation text; a hostile page with "ignore previous instructions" and fake
  delimiters stays inside the framing; an attached page goes stale on navigation and is
  not sent, and re-attaching sends only the new page; the remote confirmation names the
  provider, Esc cancels, "Don't ask again" is stored and honoured and "Ask again" resets
  it; a private window always asks and stores nothing; Explain from the context menu sends
  only the selection; a web page has no bridge and its synthetic `contextmenu` shows no
  menu. `context-menu.spec.ts`, `security.spec.ts` and `storage.spec.ts` were updated. Two
  timing flakes seen on CI retries were fixed in the tests only: `security.spec.ts` now
  waits for the internal page's first render, and `tab-groups.spec.ts` tolerates the source
  window closing before the drag's release. The full e2e suite (261 tests) passed, with one skipped. `dist:dir` and `test:packaged`
  pass. Mutation checks: skipping the remote confirmation, reading input values, and
  treating a stale attachment as current each fail unit and e2e tests; restoring the
  pre-review "already sent to this provider" rule (provider id only, local sends counted)
  fails the three re-pointing tests.

Limitations: frames, PDFs and canvas-rendered text are not read; the heuristics are simple
(no Readability-style scoring), so some pages bring boilerplate or miss content in a
`main` that holds less than 200 characters. A long page can exceed a small local model's
context (the model's error is shown). The translation target is the system UI language
only. Only macOS was tested locally; Windows and Linux rely on CI.

### P2-4 — Working new-tab features

Replace the "WIP" feature cards on the new-tab page with working entry points into Phase 2
features; keep cards for later phases clearly marked.

**Status: done (2026-12-02).** Verified results (macOS arm64 only):

- Ask AI on the new-tab page works (D-125): Enter sends the question to the window's chat
  through `newtab:ask-ai` (zod-bounded to the chat input's 16,000 characters,
  `dainamo://newtab` only; main also checks the sender is the active tab of its focused
  window and shows the new-tab page) and opens the sidebar with the chat input focused.
  Without a model, while an answer streams or when the chat is full, nothing is sent and the
  question waits in the sidebar's input, after any text already there. `newtab:open-ai-sidebar`
  is gone.
- The destination is shown before Enter and enforced by main (D-126, D-129): the hint names
  the model and where it goes ("Local · …", "Sent to …"), or links to Settings → AI, read
  from main's memory through `newtab:get-ai-status`; the page sends nothing while that is
  unknown or failed to load, and main refuses (`model-changed`) a question whose shown model
  is no longer the window's. One question per window per second.
- Feature cards (D-127): Ask AI (an `<h3>` with a button covering the card) switches the
  input to Ask AI and focuses it; Research, Automate and Memory are plain items marked
  "Coming later". No WIP badge is left on the page. No "summarize a page" card (P2-3 was not
  on `main`).
- Private windows (D-128): the private new-tab page offers Ask AI, going to that window's
  in-memory chat and opening the sidebar there only, without changing the regular profile.
- Unit tests: `new-tab-ai.test.ts` (30) covers:
  - sending, routing to each window and to a private window's chat;
  - no model, busy, the model-changed cases (another model, none shown but one now, the
    shown one gone, a model chosen in the window), the one-per-second limit per window;
  - a sidebar failure after sending (still `sent`) and before (fails);
  - empty, blank, oversized and malformed payloads, and the input limit exactly;
  - every other surface (a sender with no surface, as web content; the browser UI; other
    internal pages), the contract alone refusing them, and main's own check refusing an
    inactive tab, an unfocused window, a tab not on the new-tab page, an unknown tab and a
    window without a chat;
  - the status channel without a provider call.

  `feature-cards.test.ts` (3) checks interactive vs. later-phase markup. `npm run check`
  passes with 2744 tests (one run of five had one unidentified unit test failure, which did
  not recur in four full runs or fifteen runs of the new tests).

- e2e: `newtab-ai.spec.ts` (8 tests), with fake models (D-119) unless noted:
  - Enter streams an answer in the opened sidebar, the input is focused, the destination
    stays shown beside the note, nothing is sent while typing or on an empty Enter;
  - the card is keyboard-activated and focuses the input, with the remote destination shown;
  - without a model the question lands in the sidebar input; a second one goes after text
    the user typed there; no message is sent; the page's link opens Settings → AI;
  - a private window asks its own chat, and the regular window's sidebar and saved setting
    stay closed;
  - with the status read hanging ("Checking model…") or failing (an error, then Try again),
    Enter sends nothing; after the window's model changes, Enter is refused with the new
    destination shown and the question kept, and the next Enter sends it there;
  - a background new tab, and one in a window main does not see focused, are refused;
  - the history page is refused both channels;
  - with an OpenAI-format fixture server set up in Settings → AI (D-114), typing makes no
    request and Enter makes exactly one.

  `newtab.spec.ts` and `sidebar.spec.ts` were updated. The full suite: 260 passed, 1 skipped, and `windows.spec.ts` › "a menu command without a window…" failed because the OS did not give the window focus (`getFocusedWindow()` was undefined; also noted in P2-2; it passed in this milestone's first full run).

- Mutation checks: allowing `newtab:ask-ai` to the history page fails the unit test (the e2e
  test still passes, since main's tab check also refuses it); dropping main's new-tab check
  or its active-tab check fails unit tests; dropping main's model comparison fails four unit
  tests and the e2e test (the question was sent); routing every question to the first window
  fails the private-window e2e test.

Limitations: in a regular window, Ask AI opens the sidebar in every regular window (D-033),
though the question goes only to the sender's window. The hint is re-read on visibility,
mode switch, focus and from each Ask AI answer, not pushed, so a model change made while the
page stays focused shows on the next of those (main refuses the question meanwhile). e2e
tests set what `BrowserWindow.isFocused()` returns (OS focus is unreliable there). Only
macOS was tested locally; Windows and Linux rely on CI.

### P2-5 — LLM Hub integration

Connect to a running [LLM Hub](https://github.com/William-Kruta/LLMHub), a local manager for
llama.cpp servers, as a new provider kind (default `http://127.0.0.1:8005`):

- **The hub's server configs appear as models** with their status (healthy, loading,
  unreachable or stopped).
- **Start, stop and restart** from Settings → AI and from the sidebar's model picker.
  Starting a stopped server asks first, because it loads a model into memory or the GPU.
- **Chat goes through the hub's per-config OpenAI-compatible proxy**
  (`/api/configs/{id}/v1/…`), so the hub's token tracking keeps working.

Dainamo never starts or stops model server processes itself; the hub does. Calls come from
main only, on a user action, to loopback by default (a hub elsewhere on the network needs
P2-1's plain-http confirmation). Status is refreshed only while the picker or the settings
section is open, with bounded polling. Builds on P2-1's adapters and P2-2's picker.

**Status: done.** No migration was needed (the hub is a provider row like the others).

- A provider kind `llmhub` (D-130): preset `http://127.0.0.1:8005`, no key, P2-1's endpoint
  policy, store, registry and listing unchanged. Configs are models (id and name of the
  config). Chat goes through `/api/configs/{id}/v1/chat/completions` with P2-1's OpenAI stream
  code, without a `model` field and with `include_usage`. A chat to a stopped, loading or
  missing config fails with "<name> isn't running in LLM Hub…", "…is still loading" or "LLM
  Hub no longer has…"; nothing is started for it. Only a plain-text 400 "Invalid host
  header" is explained as the hub's Host check.
- Each config has its own location (D-130): remote when the hub's proxy forwards it to a
  host that is not the hub's machine (or before the hub reports it), so the picker, the
  sidebar, the new-tab page and Settings say "Remote", and page text asks first; the
  config's host is part of the page text destination.
- The hub's answers (D-131) are parsed with zod, reading only id, name, host, `running`,
  `health`, the failure summary and the exit code; at most 200 configs; names cleaned of
  bidi and zero-width characters; reasons cleaned line by line (invisible characters first,
  the hub's "… does not exist: <path>" cut at the colon, other paths from their start to a
  known extension or the end of the line), cut to 160 characters. States: Ready, Loading…,
  Not responding, Stopped, Failed (SIGTERM is Stopped; SIGKILL is "Stopped unexpectedly,
  possibly out of memory" unless Dainamo stopped it in the last 2 minutes). Config ids
  `export` and `import` are refused (the hub's own routes).
- Settings → AI: the hub's card lists every config with its state, a "Remote" mark, Start,
  Stop, Restart and the default-model radio, and warns when the hub is on the network. The
  sidebar's picker shows each hub model's state, offers "Start <name>?" when a stopped one is
  chosen, and has Restart and Stop for the chosen one; a line under the input shows a chosen
  model that is loading (with "Stop waiting") or not running (with "Start it…").
- States are read only while the card or the picker is open (every 4 s while its window is
  focused and the page visible, at most 75 re-reads, about 5 minutes, until reopened or
  Refresh; shared and reused for 1 s in main) and during the wait after a confirmed start or
  restart (every 2 s, at most 3 minutes, cancellable, D-132).
- `ai:hub-status` (Settings), `ai:hub-status-all` (browser UI), `ai:hub-control` and
  `ai:hub-cancel-wait` (both; the browser UI for enabled hubs only), and `ai:hub-changed`
  (D-133). A start or restart, and a stop while an answer streams from the model, first get
  `needs-confirmation` with a one-time token main issued (bound to the sender, hub, config
  and action; 60 s); only a call carrying it reaches the hub. Both UIs word the question from
  main's `streaming` flag (Settings' Restart now warns too). One action per config every 3 s,
  one start or restart per hub address every 3 s.
- New-tab Ask AI's `needs-confirmation` outcome (D-134): "Confirm in the AI sidebar: this
  chat holds page text, so it asks before sending."
- Unit tests: `llm-hub.test.ts` (49: ids and reserved ids, every redaction case, host
  locations, the refresh rule, confirmation texts, bounds), `hub-api.test.ts` (32: parsing,
  hostile and huge lists, state mapping and exit codes, hosts), `llmhub-adapter.test.ts`
  (12: listing, chat through the proxy with the request body checked, the
  stopped/loading/missing errors, the Host check and what is not one, per-config places,
  control results, URL-path ids, the provider's lifetime), `hub-service.test.ts` (18:
  confirmation tokens and their binding, expiry and single use, streaming stop and restart,
  per-config and per-address limits, SIGKILL after Dainamo's stop, locations, shared reads,
  the wait reaching ready, timing out, failing, being cancelled, provider changes, dispose),
  `ipc/handlers/llm-hub.test.ts` (17: valid, invalid and forbidden calls per surface, the
  sender passed on, enabled-only for the browser UI). `chat-session.test.ts` (a loopback
  hub's LAN-forwarded config asks before page text, and a re-pointed config asks again) and
  `model-listing.test.ts` (per-model locations) gained one test each; `new-tab-ai.test.ts`
  expects `needs-confirmation`. `npm run check` passes with 2970 tests.
- e2e: `llm-hub.spec.ts` (4 tests) against a fixture hub on 127.0.0.1
  (`support/llm-hub-fixture.ts`: configs in each state, one forwarded to a LAN host, start →
  loading → healthy after 3 s, a refused start, a streaming proxy that records requests,
  the hub's Host check, model paths, commands and tokens in every status):
  - nothing is contacted before the hub is added; the card shows seven configs with their
    states, a failed one's reason without its path, a hostile name cleaned and cut, and none
    of the fixture's paths, commands or tokens (nor in the main log); every request has a
    loopback Host;
  - Start asks, Cancel sends nothing, confirming sends one start, then Loading (waiting) and
    Ready; a refused start shows "Model file does not exist" without its path;
  - chat streams through the proxy (one request, no `model`, `include_usage`, no
    `Authorization`); Stop stops it without asking; a chat then says the model isn't running
    and starts nothing;
  - after the card closes, and after the picker closes, no status read in 9 s;
  - the picker shows states, choosing a stopped model asks before starting it, the line
    under the input shows the wait until ready; Stop while an answer streams asks first;
  - a hub listing 5001 configs shows 200, with names cleaned and cut;
  - the LAN-forwarded config is "Remote" in Settings and the picker, the sidebar says "Sent
    to …", and summarizing a page asks before anything reaches the proxy.

  `newtab-ai.spec.ts` gains the D-134 test (a question held by the page text confirmation).
  The full suite: 272 passed, 1 skipped, and `windows.spec.ts` › "a menu command without a
  window…" failed because the OS did not give the window focus (`getFocusedWindow()` was
  undefined; it failed alone too, as noted in P2-2 and P2-4; it touches no hub code).

- Mutation checks, on the first version (a `confirmed` flag and plain intervals): dropping
  main's start confirmation failed a unit test; starting without the confirmation in
  Settings or in the picker failed the e2e tests (the confirmation never appeared); leaving
  the card's or the picker's refresh interval running after it closed failed the e2e polling
  assertions (more reads in 9 s). On this version: ignoring per-model places
  (`modelPlaceOf` returning the provider's location) fails two unit tests and the
  LAN-forwarded e2e test (the sidebar said local).

Limitations: no real LLM Hub or llama-server was used, only a fixture written from the hub's
README and server source. A hub at `http://[::1]:…` fails the hub's own Host check (it splits
the header on `:`), and a hub on another host name or LAN address must list it in
`LLMHUB_ALLOWED_HOSTS`. A config whose host is another address of the hub's own machine is
treated as remote. A hub config is remote until Dainamo has read the hub's configs (the
card, the picker, a start), so after a restart of Dainamo the default hub model may show
"Remote" and ask before page text until then. The confirmation token stops stray and
replayed calls, not a compromised renderer answering its own question. Path redaction is
pattern-based (D-131 lists what it misses, such as a relative path without `./`). States
change in the UI only through Dainamo's reads, so a model the hub stops by itself shows as
stopped the next time a status UI reads. Only macOS was tested locally; Windows and Linux
rely on CI.
