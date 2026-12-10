# TDD protocol — the full loop

Read this when running the loop step-by-step, not just citing the rule.

## 0. Before the loop starts (plan mode)

Any task over ~2h gets a written plan first — no plan, no code (PBYC). Read,
in order: the F-ID's row in the Traceability Matrix, its use case, its
workflow states, its screens (if UI), and Integration_Contract.md. Produce a
short written plan: files touched · schema deltas (if any → migration, and a
kickback if it contradicts the baseline) · tests to write FIRST, mapped to
T-IDs · risks · what you will NOT do. Wait for "proceed" on the plan unless
the feature was pre-approved in the PM plan and the plan surfaced no
[NEEDS-OWNER].

## 1. Tests first

Write the T-ID tests from the acceptance criteria (Given/When/Then from
Use_Cases.md), plus any invariant the feature touches. Test function names
reference their T-IDs — a T-ID is a lookup, never a hunt through the suite.
No implementation exists yet when these are written.

## 2. Prove they fail

Run the new tests and capture the failing output before writing any
implementation. A test that never failed proves nothing — it may be
vacuously true (wrong assertion, wrong wiring, tautology).

**Invariant and permission/isolation tests need a positive control**: prove
the test CAN fail before trusting that it catches a real violation. Example:
an RLS test must first demonstrate a superuser bypass is caught, or a
row-level leak trips it — otherwise a "passing" isolation test may just be
inert. This is non-negotiable for money, permission, and tenancy boundaries.

## 3. Build to green

Minimal implementation to pass the tests — nothing extra. Route by risk:
invariant/permission logic and hard debugging go to Opus; routine feature
wiring to Sonnet; boilerplate/scaffolding/lookups to Haiku.

**Two-failure rule:** two failed attempts at the same problem stop the loop.
Do not try a third variation blind — switch to plan mode and diagnose (see
`references/stuck-protocol.md`). Blind retry loops are a fired-for offense
in spirit, not a shortcut.

## 4. Full suite green

Not just the tests you wrote. The whole suite, including the invariant
merge-block. CI must be green on the branch — the invariant merge-block has
no override; a failure there is either a kickback (the invariant itself is
wrong) or a real defect, never something to work around.

## 5. Self-review before PR

Read your own diff as a hostile reviewer: correctness vs. the use case,
contract conformance (no cross-module system-of-record writes — modules talk
via events), error paths, N+1s, injection, secrets, dead code. Fix what you
find before opening the PR.

## 6. Definition of Done for an F-ID

Acceptance tests green · invariant suite green · CI green on the PR · matrix
row updated · no unlogged decisions · TOKEN_LOG row appended · a demo note
for QA (how to exercise it) written in the PR body. UI stories additionally
require the `docs/conformance/` evidence pair per screen touched:
`<S-ID>-approved.png` (from the design contract), `<S-ID>-built.png` (your
build, same state), `<S-ID>-diff.md` (deviations, each marked "intentional +
why" or "defect"). A builder's own "matches the design" is never sufficient —
someone who didn't build it compares the pair. This rule exists because a
full-drop drift shipped once (2026-07-13) behind a self-assessed visual
conformance claim.

"Done" is set by CI evidence, never by hand — including in the PM tool: its
"Done" state is written by the connector from CI evidence, not dragged by a
human.

## Never

- Implementation before a failing test.
- Weakening a test to make it pass — that is a kickback on the test or the
  spec, not a quiet edit.
- Working around a provider guardrail — redesign, switch providers, go
  deterministic, or decline; never engineer around it.

Session hygiene: `/compact` after each merged feature, `/clear` before an
unrelated one — a new chat per feature group keeps context clean and cheap.

---
Source: kit 07-DEV-WALKTHROUGH (Step 7), prompts/07-feature-loop.md,
repo-template/CLAUDE.md ("Working method", "v1.1 rules").
