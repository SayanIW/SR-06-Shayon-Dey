# PR discipline and the matrix row

Read this when opening a PR or updating the Traceability Matrix.

## Conventional Commits, F-ID always cited

Commit format: `feat(F12): short description` (or `fix(F12): …`,
`test(F12): …`). The F-ID is not optional — a commit that touches a feature
without citing its ID breaks the chain `RAW → REQ → EPIC → STORY(F-ID) →
TASK → TEST(T-ID) → CODE → CHECKIN → TEST-PASS → RELEASE`. "Where is
REQ-012?" must be a lookup, never a meeting.

## PR template — fill every section (verbatim)

```
## What & why
- F-IDs / T-IDs: F-__ / T-__ (must exist in docs/stage0/Traceability_Matrix.csv)
- Spec refs: use case §__, workflow state(s) __, ADR-__ if a decision was touched
- Summary (2–4 lines, business language):

## Evidence (required — a PR without evidence is not reviewable)
- [ ] Tests written FIRST for the acceptance criteria; suite green locally
- [ ] Invariant suite green (test:invariants / tests/invariants)
- [ ] CI green on this branch
- [ ] Screenshots/GIF if UI (state coverage: empty / loading / error / success)
- Test counts: __ added / __ total · Coverage on changed lines: __%

## Traceability & hygiene
- [ ] Traceability_Matrix.csv row(s) updated (status, test IDs)
- [ ] BUILD_LOG.md updated (decisions + reversal cost)
- [ ] No secrets, no .env, no client PII in diff
- [ ] No cross-module system-of-record writes (Integration_Contract.md)
- [ ] Conventional Commits referencing F-IDs

## Risk
- Blast radius if this is wrong: __
- Rollback: revert-safe? migrations reversible? __

## QA notes
How to exercise this feature manually (for the Cowork QA charter): __

## Open items
[NEEDS-OWNER]: __ (or "none")
```

A PR without the evidence checklist filled is not reviewable — don't open it
half-done hoping review will fill gaps.

## Matrix row — update in the same PR, not after

The matrix is THE spine: CSV at `docs/stage0/Traceability_Matrix.csv`,
parseable by Code and CI. Columns:

| Column | Rule |
|---|---|
| `f_id` | From Scope_Lock — permanent, never renumbered |
| `req_refs` | REQ-### — every F row traces to at least one approved REQ |
| `epic_ref` | E-## grouping |
| `pm_ids` | External PM keys (`ZP:`, `ZS:`, `JIRA:` …) — connector-owned, written once, idempotency key. Do not hand-edit. |
| `release_ref` | R-x.y the row shipped in |
| `use_case_ref` | UC-n — every F-ID has one |
| `screen_refs` | S-IDs; "TBD" until Design; "—" for API-only |
| `invariant_refs` | I-IDs this feature touches — drives test-first priority |
| `test_ids` | T-IDs — planned at architecture, named in code |
| `phase` | Build phase from Delivery_Plan |
| `status` | `planned → in-build → PR → merged → QA-passed → shipped`, or `descoped` (requires a CN-# reference) |

Standing rules: a feature without a row **does not exist**; a row without
test IDs **does not ship**. PRs update their own rows in the same commit —
the PR template's "Traceability & hygiene" checklist enforces this, it is
not a follow-up task. `descoped` requires a change-note (CN-#) reference —
no silent gaps at the release audit. The release-readiness report audits
this matrix as its first act.

## Never

- Merge with the invariant merge-block failing — no override exists; treat
  it as a kickback (the invariant is wrong) or a real defect.
- Leave `pm_ids` hand-edited — that field is the connector's idempotency key.
- Open a PR whose matrix row still says the pre-PR status.

---
Source: kit repo-template/docs/templates/traceability-matrix.md,
repo-template/.github/pull_request_template.md.
