# Decision log

| Time | Decision | Why | Alternatives |
|---|---|---|---|
| 2026-12-10 13:27 IST | Board project into ai-first-kit: tier **Lite**, track **A (greenfield)** | Kit's own intake rule (`board-project/references/tier-decision.md`) is first-match-wins: row 2 ("engagement under ~2 weeks of build effort") matches this ~4h assessment before row 3 ("Full", multi-week client build) is ever reached. Track A because no existing codebase. | Tier Full — rejected, only applies if row 2 didn't match first. Tier Maintenance — rejected, not steady-state work on an already-boarded repo. |

**Open items from DEC-001:**
- The kit's floor rule (money movement / permissions-tenancy / regulated data → minimum Lite, HG-3 never skipped) can only be checked once the brief is read — revisit after Phase 1.
- `.ai-first/config.json` doesn't yet set `srcGlobs`/`testGlobs`/`matrixPath` — depends on the stack, to be set during Phase 4 (Plan).
