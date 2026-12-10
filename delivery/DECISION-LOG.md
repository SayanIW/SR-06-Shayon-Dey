# Decision Log

## DEC-001 — Tier and track for board-project

**Date:** 2026-12-10
**Decision:** Tier = `lite`, Track = A (greenfield)

**Rationale:**
- Track: no existing codebase for this project — greenfield by inspection, not inference.
- Tier: per `ai-first-kit`'s own intake rule (`board-project/references/tier-decision.md`), questions are asked in order and the first match wins:
  1. Steady-state changes to an already-boarded repo? No.
  2. Engagement under ~2 weeks of build effort? **Yes — this is a ~4-hour timed assessment.** → **Lite**.
  3. (Multi-week client build → Full) never reached, since row 2 matched first.

**Open item:** the kit's floor rule — *"touches money movement, permissions/tenancy, or regulated data → minimum Lite, HG-3 never skipped"* — can only be checked once the brief is read (Phase 1). It cannot push the tier below Lite, so it does not block boarding now, but revisit after reading the brief and note here if HG-3 becomes mandatory.

**Open item:** `.ai-first/config.json` does not yet set `srcGlobs`/`testGlobs`/`matrixPath` — these depend on the stack, which hasn't been chosen yet (no code, no client files read). Set these during Phase 4 (Plan) once the stack is decided.
