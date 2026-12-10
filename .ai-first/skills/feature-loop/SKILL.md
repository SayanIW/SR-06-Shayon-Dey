---
name: feature-loop
description: Use when building any feature or fix. TDD loop - acceptance criteria first, failing test, build to green, PR citing the F-ID, matrix row updated. TDD is THE RULE.
---
# Feature loop

One F-ID at a time. No story enters work without acceptance criteria.

## Preconditions (refuse to code until true)
1. The F-ID exists as a row in the Traceability Matrix (`.ai-first/config.json` → `matrixPath`). No row → the feature does not exist; stop and add the row (or kickback if planning is upstream).
2. Acceptance criteria are written on the story. Missing → [NEEDS-OWNER] or kickback to planning.

## The loop
1. **Tests first.** Write the T-ID tests from the acceptance criteria. Test function names reference their T-IDs.
2. **Prove they fail.** Run them; capture the failing output. A test that never failed proves nothing. Invariant/permission tests need a positive control (prove the test CAN fail).
3. **Build to green.** Minimal implementation. Two failed attempts at the same problem → stop, diagnose in plan mode (two-failure rule). No blind retry loops.
4. **Full suite green.** Not just your tests.
5. **Commit + PR.** Feature branch. Conventional Commit citing the ID: `feat(F12): …`. PR cites the F-ID; PR updates the matrix row (status, test_ids) in the same PR.
6. **Done = CI evidence.** Never mark done by hand. Re-verify your own claims against disk/CI before reporting (evidence or it didn't happen).

Read `references/tdd-protocol.md` for the full loop detail — plan-mode
prep, T-ID mapping, positive controls, and the UI conformance-evidence
requirement.
Read `references/pr-and-matrix.md` when opening a PR or updating the
matrix — the full PR template and matrix column rules.
Read `references/stuck-protocol.md` when a step has failed once already,
or you're unsure whether to kickback or escalate [NEEDS-OWNER].
Read `references/dispatch-sop.md` when the build is commissioned by a
management surface rather than typed by a human in the repo — spec file →
prompt file → CLI dispatch → evidence from disk → gate → owner-side merge
(HARD, rules D1–D6).

## Never
- Implementation before a failing test.
- Weakening a test to make it pass (that's a kickback on the test or the spec).
- Working around a provider guardrail — redesign, switch, or decline.
