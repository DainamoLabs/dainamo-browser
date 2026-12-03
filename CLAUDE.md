@AGENTS.md

## Claude Code notes

- Work milestone by milestone from the current phase's plan (`docs/phase-3-plan.md`;
  `docs/phase-2-plan.md` for Phase 2, `docs/phase-1-plan.md` for Phase 1 and D1–D17). Update a milestone's status
  there only after its validation step has actually passed.
- Record new architectural choices in `docs/decisions.md` (append-only) and update
  `docs/architecture.md` when the implementation diverges from it.
- To verify UI changes, prefer the Playwright `_electron` e2e tests. Use manual launches
  (`npm run dev`) for visual checks.
- Report limitations and untested platforms (Windows, Linux) explicitly rather than
  claiming cross-platform behavior.
