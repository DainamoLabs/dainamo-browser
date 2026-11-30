@AGENTS.md

## Claude Code notes

- Work milestone by milestone from `docs/phase-1-plan.md`. Update a milestone's status
  there only after its validation step has actually passed.
- Record new architectural choices in `docs/decisions.md` (append-only) and update
  `docs/architecture.md` when the implementation diverges from it.
- To verify UI changes, prefer the Playwright `_electron` e2e tests. Use manual launches
  (`npm run dev`) for visual checks.
- Report limitations and untested platforms (Windows, Linux) explicitly rather than
  claiming cross-platform behavior.
