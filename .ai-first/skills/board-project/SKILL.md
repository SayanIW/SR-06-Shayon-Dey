---
name: board-project
description: Use when adopting the kit on a project, new or legacy. Tier decision, Track A (greenfield) or Track B (brownfield), write .ai-first/config.json. Never board any other way.
---
# Board a project

## 1. Tier decision
- **Full** — client-facing, money/data/multi-module. All gates, block-level enforcement.
- **Lite** — internal tools, prototypes with a future. Gates HG-1/HG-3 minimum, warn-level trace.
- **Maintenance** — legacy upkeep, bugfix streams. BUG-### driven; trace checks off.
Record the tier decision + rationale as DEC-001 if no DEC log exists yet.

## 2. Track
- **Track A (greenfield):** Scope Lock → architecture pack → matrix seeded → HG-2 before first feature.
- **Track B (brownfield):** recon first — `docs/asbuilt/Recon_Report.md` (evidence-cited: what the system IS), as-built Scope Lock signed as baseline, THEN delta specs only. Bugfix specs carry Current/Expected/Unchanged Behavior.

## 3. Write config
`.ai-first/config.json`: set `tier`, `brownfield`, real `srcGlobs`/`testGlobs` for this stack, `matrixPath` (default `docs/stage0/Traceability_Matrix.csv`). Create the matrix CSV with header:
`f_id,feature,req_refs,epic_ref,use_case_ref,screen_refs,invariant_refs,test_ids,phase,status,pm_ids,release_ref,notes`

## 4. Verify enforcement
Run the installer's positive control (attempt a main-push and a fake `sk-…` write; both must block). The enforcer is never trusted untested.

## 5. How production changes ship after boarding
Both tracks, every tier: production code moves through the Dispatch SOP (HARD) — committed delta spec → prompt file → CLI dispatch → evidence from disk → gate → owner-side merge. Boarding sessions do not build by hand and do not build in-thread. Detail: `../feature-loop/references/dispatch-sop.md`.

Read `references/tier-decision.md` when the tier isn't obvious — full
criteria, what each tier switches on/off, mapping to plugin enforcement
levels.
Read `references/track-a-greenfield.md` when boarding a new build — the
condensed greenfield runbook.
Read `references/track-b-brownfield.md` when boarding an existing
codebase — recon report, as-built scope lock, delta-spec discipline,
bugfix spec format.
