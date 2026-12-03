# Phase 3 implementation plan — Contextual intelligence

Goal: the AI works with more than one page and one sitting. Conversations are kept, the
user can choose which tabs the AI sees, questions can be answered across several pages with
sources, and the AI can suggest how to organize tabs. Scope comes from
[roadmap.md](roadmap.md), "Phase 3". It builds on Phase 2 ([phase-2-plan.md](phase-2-plan.md),
D-110–D-134) without weakening any invariant in [security.md](security.md). As before, a
milestone's status says "done" only for work that is implemented and tested.

**Phase 3 status: done (2026-12-03).** P3-1 to P3-4 are merged, each after an independent
security review and a green CI run on macOS, Windows and Linux. P3-3's final run passed only
after its Linux packaged smoke test was re-run: the first attempt logged the new-tab page's
own script being blocked by the internal request gate while the frame's URL was not yet
readable, a race in code that predates Phase 3 (listed in
[MISSING_FEATURES.md](../MISSING_FEATURES.md)). Open across the phase: nothing was tried with
a real model or on real sites (fixture servers and pages only), and Windows and Linux were
tested only by CI. Leftovers are listed in MISSING_FEATURES.md ("AI features: leftovers").

## Ground rules

Phase 2's ground rules still apply: nothing leaves the machine unless the user configured a
provider and asked for something; providers run in main; keys only through `safeStorage`;
page text and model output are untrusted; `src/core` stays Electron-free. In addition:

- **No model call without a user action.** No automatic titles, summaries, suggestions or
  background indexing through a model. One user action may make several model requests
  (P3-3), but the UI then says how many and to whom before they start, shows progress, and
  can cancel them.
- **What the AI sees is always visible and chosen by the user.** Page text, tab titles and
  addresses enter a request only after the user attached or confirmed them, and the UI shows
  exactly what goes (P2-3's chip rules, D-121). Every attachment stays bound to the page it
  showed: a stale one is never silently replaced by what the tab shows now.
- **Sending to a remote provider asks first** (D-122): page text and, new in Phase 3, lists of
  tab titles and addresses. The confirmation names the provider and what goes.
- **Private windows never write AI data to the profile** (conversations, consents, anything),
  and never see regular windows' tabs or conversations, nor the other way round.
- **Stored AI data is local browsing data.** It lives in the profile's SQLite database, the
  user can delete it (per item and through Clear browsing data), and it never leaves the
  machine except as part of a request the user makes. Text loaded back from storage is as
  untrusted as when it arrived: the same rendering rules and framing apply.
- **Model output never acts by itself.** Structured output (P3-4's group suggestions, P3-3's
  citations) is parsed with bounded zod schemas, checked against what was offered, and only
  shown as a proposal or a link; the user applies it. Phase 4 (agents) is out of scope.

## Milestones and order

| Milestone | What                            | Decisions   | Migration         | Starts after |
| --------- | ------------------------------- | ----------- | ----------------- | ------------ |
| P3-1      | Saved conversations             | D-135–D-139 | 015               | kickoff      |
| P3-4      | AI tab organization             | D-150–D-154 | 016               | kickoff      |
| P3-2      | Choosing which tabs the AI sees | D-140–D-144 | none              | P3-1 merged  |
| P3-3      | Research across pages           | D-145–D-149 | next free, if any | P3-2 merged  |

P3-1 and P3-4 run in parallel: they touch different code (the chat and its storage, against
the tab strip and tab groups). P3-2 and P3-3 change the same chat session and composer as
P3-1, so they follow it in order. Migrations stay contiguous: a milestone takes the next
free number when it is merged and renumbers if another milestone took it first. Decision
numbers are reserved per milestone; unused ones stay unused.

## Milestones

### P3-1 — Saved conversations

Chats survive closing the window and restarting Dainamo. Replaces D-115's "in memory only"
for regular windows.

- **Storage:** conversations and their messages in SQLite (migration 015), written by main as
  the chat changes (bounded, batched; never on every streamed delta). What is stored: the
  messages, the model and provider each answer came from (by id plus a display name kept for
  when the provider is removed), timestamps, and page attachments (title, URL, character
  count, truncation, and the text that was sent, so follow-up questions still have it).
  Bounds: per-message and per-conversation size, and a cap on the number of conversations
  (oldest unpinned dropped, or a clear message; decide and record it).
- **Titles without a model:** the first question, shortened. The user can rename. No model
  call writes titles.
- **Sidebar:** a conversation list (newest first, with search over titles and text), open,
  rename, delete, and New chat. The chat shows when a past conversation is reopened. A
  conversation open in one window and opened in another must not end up with two diverging
  copies (decide: move it, or open read-only; record it).
- **Consents after a reopen:** D-122's "already sent to this destination" records are not
  stored; continuing a reopened conversation that carries page text asks again before it
  goes to a remote provider (a stored "Don't ask again" for that provider still applies).
- **Deleting:** per conversation, all conversations (Settings → AI), and a new "AI
  conversations" kind in Clear browsing data (with its time range). Removing a provider keeps
  the conversations that used it, labelled with the stored name.
- **Setting:** "Save AI conversations" (default on). Turning it off stops saving and offers to
  delete what is stored; the sidebar then says chats are not kept, as now.
- **Private windows:** unchanged from D-115: memory only, never listed, never stored, and they
  never see the regular list.
- **Seam for P3-2 and P3-3:** the stored message format allows several attachments per
  message (tabs, a tab list, research sources), even if P3-1 only writes one page.

**Status: done (2026-12-03).** Decisions D-135 to D-139; migration 015. Verified results
(macOS arm64 locally, plus CI on macOS, Windows and Linux):

- `npm run check`: 236 unit test files, 3,020 tests pass. New: the repository (create,
  update, rows not kept deleted under `secure_delete`, load bounds, paging, search with
  literal wildcards, rename keeps order, delete and delete-all leave no rows, time range,
  cap), migration 015 over a seeded 014 profile, the stored format (round trip, streaming
  marker → "not finished", every refusal kind), the session (titles, rename, marker, final
  state on New chat/open/dispose, restore with a remote provider asking again), the service
  end to end on SQLite (batching: a 2,000-delta answer is at most 3 writes; private windows
  cause no repository call, also when the setting changes or `isPrivate` answers differently
  later; saving off, and chats held while off never saved after it is on again; no marker
  left when saving stops mid-answer; move and busy; delete, unknown ids, clear by range;
  invalid and oversized rows skipped and dropped; page titles cleaned again) and the IPC
  handlers (valid, invalid payloads, wrong surface, private window, unknown ids, another
  window's id moves it).
- e2e `chat-history.spec.ts` (4 tests, fake models and fixture servers): chat, quit,
  relaunch the same profile, list, search, rename, reopen, continue, delete; page text kept
  with its question and, after a relaunch, a remote fixture provider asks again before the
  follow-up; a private window stores and lists nothing (bridge refused, nothing in the
  database); Clear browsing data's "AI conversations", Settings' "Delete all", and the
  setting turned off. `newtab-ai.spec.ts` checks a private window's Ask AI stores nothing;
  `chat.spec.ts`, `security.spec.ts` (bridge keys) and `storage.spec.ts` (migration 015)
  updated.
- Mutation checks (each restored and compared): giving private windows the store fails the
  private-window test; not holding chats changed while saving is off fails the held-chat
  test; asking `isPrivate` at call time fails the fixed-kind test; tombstoning ids without
  checking they are stored fails three unknown-id tests; dropping the store's tombstone check
  fails three deletion tests; saving without `secure_delete` fails the scrubbing test.
  Dropping the explicit message delete is caught by nothing because the foreign key's
  `ON DELETE CASCADE` removes them too (foreign keys are on in every profile).

Limitations: search folds ASCII case only, does not search page text, and runs on the main
thread (queries at most 64 characters, D-138); no pinning (past 500 the least recently changed
go). Local full e2e runs had focus-dependent failures in unrelated specs while a dev app and
other e2e runs held the focus; they passed when run alone and on CI. Windows and Linux are
tested by CI only, never by hand.

### P3-2 — Choosing which tabs the AI sees

The user can attach several tabs to a question, not only the current page.

- **Tab picker** in the sidebar ("Add tabs"): the window's tabs with title and icon, chosen
  with checkboxes; keyboard accessible. Only tabs of the same window kind (a private window
  sees its own tabs, a regular window the regular windows' tabs; decide whether other
  regular windows are included). Reading uses P2-3's isolated-world reader (D-120) per tab,
  on the user's action only; unloaded (discarded) tabs say so and offer to load them first,
  never load silently.
- **Each attached tab is its own chip** with D-121's staleness rules, D-120's refusals, and
  its own preview. A total size budget across tabs (decide and justify) with per-tab
  truncation shown before sending.
- **Tab list as context:** optionally attach "My open tabs" (titles and addresses only, no
  page text) so the user can ask which tab had something. Addresses are shown before
  sending and bounded.
- **Remote confirmation** (D-122) names the provider and lists what goes (the pages, or the
  tab list); a stored "Don't ask again" covers page text and, separately, tab lists (decide
  whether one choice or two; record it).
- **Saved conversations** store multi-tab attachments through P3-1's format.
- `PageActionsDeps.siteAllowed` stays the hook for site exceptions; nothing sets it yet.

**Status: done (2026-12-03).** Decisions D-140 to D-144; no migration (the tab-list choice is
P3-4's `ai_tab_list_consents`, 016; the stored format is versioned JSON). Verified results
(macOS arm64 locally, plus the `CI` workflow run of this commit on `p3-2-tab-context`: all six
jobs green on macOS, Windows and Linux):

- `npm run check`: 245 unit test files, 3,164 tests pass. New: `shareBudget` and the budget
  bounds; `src/shared/tab-list.ts` (address stripping, title safety, bounds, line format),
  now also behind P3-4's `organizerTitle`/`organizerAddress`, whose tests pass unchanged;
  the session (several tabs each framed, a stale or unknown id refusing the whole send, the
  shared budget equal to what the chips show and computed over what a send carries, chip
  replacement and the 8-page limit, the tab list framed and never in the system prompt,
  consent per kind with local, remote, private, stored and earlier-content cases, a card
  naming an earlier tab list when one page follows, records saved as sent); stored format v2
  round trip, v1 still read, bad tab lists refused; `PageActions` (own window only, other
  windows' ids `missing`, unloaded tabs loaded only with `load` for one tab, site exceptions
  re-checked after a load, limit, `busy`, a replaced conversation); `nextLoadEnd`; the copy;
  and the IPC handlers (valid calls, invalid payloads including `load` with two ids, wrong
  surfaces, another window's tab id, and none of the tab channels reading or loading for
  another window's conversation).
- e2e `chat-tabs.spec.ts` (5 tests, fixture pages and model servers): two picked tabs reach
  the model as two framed blocks and a third tab's text never does; a background tab that
  navigates makes its chip stale and the send is refused; "My open tabs" sends titles and
  host-and-path addresses only (no query string or fragment) and the multi-tab conversation
  reopens after a relaunch; a discarded tab is not loaded (no webContents) until "Load and
  attach"; a remote provider gets one card listing the pages and the tab list, "Don't ask
  again" stores each kind (`ai_page_consents`, `ai_tab_list_consents`) and is honoured in
  a new chat, a private window's picker lists only its tabs, and its card offers no
  checkbox and stores nothing; a tab list sent to a local model and one page then sent to a
  remote one get a card that lists the page and "Tab lists from earlier in this chat".
  `page-ai.spec.ts` (notice text) and `security.spec.ts` (bridge keys) updated. Full suite:
  287 passed, 1 skipped.
- Mutation checks (each restored): skipping the staleness check fails four unit tests;
  resolving a tab id outside the sender window fails the page-actions and IPC tests; adding
  the query string to tab-list addresses fails four unit tests and the e2e tab-list test;
  dropping earlier content from a one-page card fails the session test and the e2e card test.
- An independent security review found no critical or high issues; its medium (the card
  omitting earlier content), lows (re-checking site exceptions after a load, the other-window
  test for the tab channels, `load` for one tab only) and nits are fixed.

Type-aware linting outgrew Node's default heap (about 2 GB) on CI's macOS runner with this
change (main was just under it locally), so `npm run lint` now runs ESLint with a 4 GB heap.

Limitations: only the sidebar's own window's tabs are offered; the budget is shared evenly
(no relevance-based cutting); a conversation holds 200,000 characters (D-116), so about two
full 8-tab messages fill it; messages are written as format v2, which an older Dainamo skips
and deletes (D-144). Windows and Linux are tested by CI only, never by hand.

### P3-3 — Research across pages

One question answered across several pages, with each claim linked to its source.

- **Sources:** the tabs attached through P3-2 (open pages only). Opening search results or
  fetching new pages by itself is Phase 4 and stays out.
- **Answer with citations:** the answer cites sources with numbered markers. Markers are
  checked in main against the sources that were sent: an unknown number is dropped or shown
  as invalid, never turned into a link to somewhere else. A citation opens (switches to) its
  tab; if the model quotes a passage, main checks that the quote occurs in that source's
  text and marks quotes it cannot find.
- **Pages that do not fit** in one request: a per-page step (extract what is relevant to the
  question) and a final step that combines them. Before starting, the UI says how many
  requests go to which model (local or remote); it shows progress ("Reading page 2 of 5"),
  can cancel, and reports pages that failed without failing the rest.
- **Remote confirmation** as in P3-2, once for the whole research request.
- Results are a normal conversation turn (saved by P3-1), with the sources listed.

**Status: done (2026-12-03).** Decisions D-145 to D-149; no migration (stored format v3 is
versioned JSON). Verified results (macOS arm64 locally, plus the `CI` workflow run of the
commit on `p3-3-research` on macOS, Windows and Linux):

- `npm run check`: 250 unit test files, 3,226 tests pass. New: the shared marker scanner
  (valid, listed, malformed, unknown numbers, quotes, inside code and links, linear on
  hostile input); citation resolution and quote checks (found, not found, case, whitespace,
  quote marks and dashes, failed sources, bounded on huge answers, KMP on adversarial
  quotes); the planner; the step runner (cut, errors, timeouts, at most 2 in flight, cancel
  aborting in-flight requests, `mayStart`); 16 session tests (offering and refusing research,
  the single request with numbered pages and no earlier turns, per-page steps each with only
  its own page and a final request with framed notes, progress, a failed page, all failed,
  Stop, step timeouts, a destination change aborting in flight, one card for the whole run
  for remote, none for local, always and never stored in private windows, citation targets
  same page / moved on / out of range, record and restore, regenerate); format v3 round trip
  with v2 and v1 still read; the IPC handlers (valid calls, invalid payloads including an
  extra `url`, rate limits, another window's conversation, out-of-range numbers, wrong
  surfaces); the e2e budget override; citation rendering; the copy.
- e2e `chat-research.spec.ts` (3 tests, fixture pages and model servers scripted per request
  body): research over 3 tabs sends one request with the pages numbered in chip order and
  shows citations, the sources list, `[9]` as plain text and a made-up quote marked; a
  citation and a source switch tabs; a tab that navigated away says so and "Open in new tab"
  opens the attached address; reopened after a relaunch the answer keeps its citations and
  quote marks. With the budget override: the plan says 4 requests, progress shows, the model
  server gets one request per page (each with only its own page's text) plus the final one
  (no page text), and Stop aborts both requests in flight with no more sent. A remote model's
  card names 4 requests and is asked once. `security.spec.ts` bridge keys updated. The new-tab page's Research card now says it works in the AI sidebar (`newtab.spec.ts`,
  `feature-cards.test.ts` updated). Full suite: 289 passed, 1 skipped before the review
  fixes; after them a run on a stalled machine (1.7 h) had 9 timeouts in untouched areas,
  which all passed when re-run, except `windows.spec.ts:110`, a known local focus failure
  that also fails alone here and passes on CI. `npm run dist:dir && npm run
test:packaged` pass (the packaged app ignores the research budget override).
- An independent security review found no critical, high or medium issues. Its lows are
  fixed: quote checks scan at most 5,000,000 normalized characters per answer and skip a
  source NFKC grew past twice its length (tested with U+FDFA); `[1, 9]` cites nothing; main
  refuses research with any non-page chip attached; only a run that starts uses the
  once-a-second slot, which also covers confirming a research card and regenerating a
  research answer. Nits fixed: stored records check `perPage` against the request count and
  http(s) addresses, the checked text is dropped after the check, research mode resets on a
  new or opened chat, "Open in new tab" too soon says so, and the composer's plan covers
  every chip while a card waits.
- Mutation checks (each restored and compared byte for byte): an unknown number rendered
  as a citation fails the rendering test; `chat:open-source` opening a renderer-supplied URL
  fails the IPC test; cancel not aborting in-flight steps fails three unit tests; another
  page's text in a step request fails three session tests.

Limitations: open pages only, nothing searched or fetched; the local budget is a fixed
24,000 characters, not the model's real context; quote checks are exact after normalization
(paraphrases are not checked, and a right number on a wrong claim is not caught); the tabs a
citation points at are not remembered after a relaunch (it offers the address); never tried
with a real model. Windows and Linux are tested by CI only, never by hand.

### P3-4 — AI tab organization

The AI suggests tab groups for the window's tabs; nothing changes until the user applies
them.

- **Entry points:** "Organize tabs with AI" in the tab strip's context menu (and in the
  sidebar or command menu if it fits; decide). Uses the default model.
- **What is sent:** the titles and addresses of the window's ungrouped tabs (bounded count
  and lengths), never page text. Tabs are offered to the model by short numbers, not real
  tab ids. Remote providers: a confirmation that names the provider and says how many tab
  titles and addresses go, with "Don't ask again for <provider>" stored per provider (as in
  D-122, private windows always ask and never store).
- **Output:** a bounded JSON proposal (group names, colours from the existing palette, tab
  numbers), validated with zod; unknown or repeated numbers are dropped; names are cleaned
  (length, bidi and control characters). Models that cannot produce valid JSON get a clear
  error, not a partial apply.
- **Preview:** a panel listing the proposed groups; the user can rename, uncheck groups or
  tabs, and apply. Applying uses the existing tab-group operations (D5 era), as one step
  that can be undone where tab groups already support it. Tabs closed or moved meanwhile
  are skipped, never mixed up.
- **Optional, if small:** "Name this group" for an existing group (same rules, one group's
  tab titles).

**Status: done (2026-12-03).** Verified results (macOS arm64 only):

- `npm run check` passes, with 3114 unit tests after P3-1 (93 new here). They cover:
  - request building: which tabs (web and Dainamo pages only), numbering, the 100-tab, 120-
    and 160-character bounds, address stripping (credentials, query, fragment, `;`
    parameters, token-like segments), titles that are or show the URL, framing;
  - parsing: plain, fenced, prose-wrapped and `<think>`-prefixed JSON, junk, broken and
    wrong-shaped JSON, oversized answers and fields, unknown and repeated numbers, hostile
    names, colours, the group cap, linear time on hostile input;
  - consent: local, remote, remembered, re-pointed (twice before answering), private,
    declined;
  - apply: the user's edits, skips (closed, moved, pinned, grouped, other webContents,
    navigated),
    only the proposal main issued for that window, edits outside it rejected;
  - model errors, too-long answers, timeouts, cancel and the run limit;
  - IPC: valid, invalid payloads, wrong surface, other window, unfocused, rate limit;
  - the tab menu item, the Settings "Ask again" channel and the panel's copy.
- `tests/e2e/tab-organize.spec.ts` (5 tests) runs against fixture model servers (a local
  OpenAI-compatible one, and OpenAI redirected per D-114). It checks:
  - menu → preview → rename and uncheck → Apply makes the right groups;
  - the request holds only numbered titles and stripped addresses, framed, with no page
    text, query or fragment, and nothing is sent before the click;
  - a page without `<title>` at `/cb?code=secret#tok` is sent as "(no title)" with its
    stripped address, and neither `secret` nor `tok` reaches the model;
  - invalid output shows an error and applies nothing; a tab closed before Apply is
    skipped;
  - the remote confirmation names the provider and tab count, "Don't ask again" is stored
    and honoured, a private window always asks and stores nothing, Settings' "Ask again"
    clears it;
  - without a model, the panel links to Settings → AI and nothing is sent.
- The full `npm run test:e2e` (rebased on P3-1): 281 passed, 1 skipped, and one
  window-stacking test (`bookmark-cross-window.spec.ts:344`) that failed while a dev build
  of the app was open on the same desktop and passed when rerun. An earlier full run had 3
  such timing failures in other specs that passed when rerun alone.
- Mutations caught: applying without the user's click (9 unit tests), a number outside its
  proposed group (2 unit tests), sending full URLs (11 unit tests and the e2e request
  check), and sending titles unfiltered (2 unit tests and the e2e no-title check, which
  received `127.0.0.1:…/cb?code=secret#tok` as the title). Each file was restored and
  compared with `cmp`.

Limitations: one entry point (the tab strip menu), the default model only, no undo (the
panel says what Apply does), at most 100 tabs per suggestion, already grouped and pinned
tabs are never offered, tabs on schemes other than http(s) and `dainamo:` are not offered,
a title is dropped whenever it contains a non-empty query string or fragment (a short one
can hide an innocent title), and "Name this group" is not built. Its migration is 016
(P3-1 took 015). Windows and Linux are covered by CI only.

## Testing (every milestone)

No real model, provider or internet in tests: P2-1's fixture servers and P2-2's fake models
(D-119), fixture pages for page text. Unit tests for storage and bounds, parsing of model
output, IPC (valid, invalid, wrong surface), and private-window rules; e2e for the user
flows, asserting what the fixture model server received. Each milestone mutation-checks its
key guards (for example: a private window writing a conversation, a stale attachment being
sent, an unknown citation becoming a link, a proposal applied without the user's click).
All four touch IPC and model requests, so each gets the full process: an independent
security review and one green CI run on macOS, Windows and Linux before merging.
