# Dainamo Browser

**Your web. Your models. Your rules.**

[![CI](https://github.com/DainamoLabs/dainamo-browser/actions/workflows/ci.yml/badge.svg)](https://github.com/DainamoLabs/dainamo-browser/actions/workflows/ci.yml)

Dainamo Browser is an open-source, AI-first desktop web browser from Dainamo Labs. It is
built around these principles:

- **Local-first.** Your data stays in your profile.
- **Model-agnostic.** Bring local models (Ollama, llama.cpp, LM Studio, LLM Hub) or cloud
  providers.
- **No mandatory accounts, subscriptions or backend.**

> **Status: pre-alpha.** Phase 1 (browser foundation) is complete on macOS: tabs,
> navigation, history, bookmarks, a new-tab page, settings, session restore, downloads,
> site permissions, keyboard shortcuts and a placeholder AI sidebar. Since then: find in
> page, address-bar suggestions, printing and PDF viewing, multiple and private windows,
> tab groups, browser import, local network protection, built-in ad and tracker
> blocking (EasyList and EasyPrivacy, no extension needed) and a built-in password
> manager (encrypted with the system keychain, filled only when you click the key), and
> screen sharing for video calls (D18: Dainamo's own picker for a screen, a window or a tab,
> asked every time, with a bar naming the site and a Stop button). Phase 2
> (AI) is complete. Settings → AI connects Ollama, LM Studio, llama.cpp, any
> OpenAI-compatible server, OpenAI, Anthropic and Gemini, with API keys encrypted by the
> system keychain and nothing contacted until you ask. The sidebar is a streaming chat with
> those models: a model picker that shows whether a message stays on your machine or is
> sent to a provider, safe rendering of model output (no HTML, no images, links open only
> on a click). Chats of regular windows are saved on this device (Phase 3, P3-1): a list
> with search, rename and delete in the sidebar, titled by the first question without asking
> a model, deletable from Settings → AI or Clear browsing data, with a setting to turn
> saving off; private windows keep nothing. The new-tab page's Ask AI sends a
> question to that chat, naming the model and where it goes before you press Enter. The
> chat can read the page you are on when you ask: "Ask about this page" attaches its text
> (you see exactly what will be sent), "Summarize page" sends it with a summary request,
> and the context menu explains, translates or rewrites selected text. "Add tabs" attaches
> up to eight of the window's tabs to one question, each its own chip, and "My open tabs"
> attaches just their titles and addresses (without query strings) (P3-2). Form fields and
> common kinds of hidden text are skipped, and page text goes to a cloud provider only
> after you confirm it. An [LLM Hub](https://github.com/William-Kruta/LLMHub) on your
> machine can be added too: its llama.cpp server configs appear as models with their status,
> and you can start (after confirming), stop or restart them from Settings → AI or the
> sidebar's model picker; the hub runs the servers, Dainamo never does (see the
> [roadmap](docs/roadmap.md) and [Phase 2 plan](docs/phase-2-plan.md)). Phase 3
> (contextual intelligence) is complete too (see the [Phase 3 plan](docs/phase-3-plan.md)): "Organize Tabs with AI…" in a tab's menu
> asks your default model to group the window's ungrouped tabs, sending only their titles
> and addresses without queries (a cloud provider only after you confirm), and shows the
> groups for you to rename, trim and apply. With two or more pages attached, "Research with
> sources" answers one question across them with numbered citations: a citation switches to
> the tab it came from (or offers to reopen the page if the tab has moved on), unknown
> numbers stay plain text, quotes that are not in the page are marked, and pages too long for
> one request are read one by one, with the number of requests shown before it starts
> (P3-3). Continuous integration builds and
> tests it on macOS, Windows and Linux; daily use has only happened on macOS, and builds
> are unsigned. It is not ready for professional work yet: there are no automatic security
> updates, no phishing protection, and no extensions, passkeys or client-certificate
> sign-in, and screen sharing is untested with real Meet, Teams and Zoom calls and on
> Wayland. See
> [MISSING_FEATURES.md](MISSING_FEATURES.md) ("Blockers for professional use").

## Documentation

- [Architecture](docs/architecture.md)
- [Security model](docs/security.md)
- [Phase 1 plan](docs/phase-1-plan.md)
- [Phase 2 plan](docs/phase-2-plan.md)
- [Phase 3 plan](docs/phase-3-plan.md)
- [Decision log](docs/decisions.md)
- [Development guide](docs/development.md) (setup, testing, packaging, troubleshooting)
- [Contributor and agent guide](AGENTS.md)

## Getting started

Requirements: Node.js 24.11+ and npm 11.

```bash
npm install
npm run dev
```

Build an unsigned app for your platform with `npm run dist` (output in `dist/`; on macOS a
dmg and a zip). See the [development guide](docs/development.md) for testing, packaging,
signing and Linux/Docker notes, and [AGENTS.md](AGENTS.md#commands) for all commands.

## License

[MIT](LICENSE) © 2026 Dainamo Labs

Third-party code and data bundled into the app are listed with their licenses in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), including the EasyList and EasyPrivacy
filter lists by The EasyList authors (https://easylist.to/), used under CC BY-SA 3.0.
