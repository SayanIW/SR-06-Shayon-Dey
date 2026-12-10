# Readiness report — full HG-3 pack

Read this when producing or reviewing `Release_Readiness_Report.md`. The
report is evidence for HG-3, not a signature — "You cannot sign HG-3 — the
gate owner does." Every line below needs a link or a number next to it;
prose without evidence is not readiness.

## 1. Full regression (run from zero)

Fresh DB → migrations 0000..n → seed → all tests. Report **counts by
layer**, not a single pass/fail:

| Layer | What it proves |
|---|---|
| Invariant (with positive control) | the constraint holds AND the control proves the test *could* have failed |
| Unit | function-level correctness |
| Integration | components combine correctly |
| E2E interaction | a real **state change**, not a render (H29) |
| Data-truth | screen numbers reconcile to the store on real/realistic records |
| Honesty invariant | missing data renders `[UNVERIFIED]`/a named empty state, never a silent `0` |

A flaky test is a defect — fix or quarantine with an issue, never leave it
unexplained in the count. Report runtime per layer and total.

## 2. Traceability audit

The traceability matrix is the source; run the audit against it, not
against memory:

- Every F-ID in scope for this release → one of: `shipped` (test IDs named,
  CI-green evidence linked) or `descoped` (with the `CN-#` that authorized
  it). **No silent gaps** — a row with neither state is a blocker, not a
  footnote.
- A row without test IDs **does not ship**, full stop.
- Report by CI run number, e.g. "F1 ✅ shipped (T4,T6,T7), CI run #47" —
  the run number is what makes the claim checkable later.

## 3. QA charter run (Layer 2, independent of the builder)

Cowork runs the charter — the person who did **not** build the drop
(Producer Law: producers cannot verify their own conformance). All three
passes or the charter is void:

1. **Conformance pass** — walk each F-ID's primary flow against
   `Use_Cases.md`; compare every screen to the design bundle from
   `docs/conformance/` side-by-side pairs. Missing/incomplete pairs = the
   drop is NOT READY for QA, return it before scoring anything.
2. **Hostile pass** — boundary values, double-submit, back-button
   mid-flow, wrong-role access. For money/permission features: attempt the
   forbidden action explicitly and confirm the system makes it
   **impossible**, not just hidden.
3. **Data-truth pass** — n≥5 real/realistic records end-to-end reconciled
   exactly. Green tests with wrong data = CRITICAL defect.

**Exploratory findings become `BUG-###`**, each filed in the PM tool's bug
module too — a defect not in the tracker does not exist (FIELD-CARD rule
3). Every fixed bug gets a regression test named after it
(`test_bug_###_never_again`). Report ends with a **GO / NO-GO
recommendation for this drop, one paragraph why**. A charter that ran only
two of three passes returns **INCOMPLETE**, not a verdict — it cannot flip
to GO on data-truth alone.

## 4. Security review scope

- Secrets scan of the **repo history** (not just HEAD) — gitleaks or
  equivalent, clean or moderate findings accepted via a named ADR.
- Dependency audit — fail on known-critical; moderate accepted only with
  an ADR.
- Permission tests **re-run with positive controls** (prove the test could
  fail).
- `[UNVERIFIED]`-data rules honored — no invariant test bypassing the
  honesty rule.
- Security-reviewer agent verdict recorded by name: **SAFE-TO-PROCEED** or
  not.

## 5. Runbook minimum contents (Operability Pack, produced during build)

| Artifact | Minimum contents |
|---|---|
| `docs/ops/Runbook.md` | start/stop/restart · health checks + expected values · backup/restore (tested, dated) · rollback procedure + trigger conditions · top-5 known failure modes (symptom → diagnosis → fix) · dependency map · escalation path with names |
| `docs/ops/Logging.md` | structured (JSON) logs · levels + when each fires · correlation/request ID end-to-end · where logs live, retention · PII/secrets never logged (invariant test) |
| `docs/ops/Tracing.md` | request path traceable across every service boundary via correlation ID (log-based acceptable) · one worked example |
| `docs/ops/Alerting.md` | top-5 SLIs · thresholds · who is notified, how, and what they do first |
| Access checklist | who can reach prod, how; break-glass procedure; credentials location (secret manager, never the runbook) |

Standard served: the **2 AM Test** — a competent human dry-runs a failure
with no AI in the room using only this pack.

## 6. Monitoring evidence

Not "planned" — **live, with evidence**: logging/tracing/alerting actually
emitting, env-var inventory reconciled against the secret manager, and
`docs/ops/SERVICE_OWNERS.csv` carrying a named owner (not `TBD`) and named
backup, each attesting — dated — they can trace a request, read the logs,
reproduce a failure, and roll back. Kill-switch locations + default state
(ON/OFF) recorded; features gated by a kill-switch stay OFF until HG-3
signs.

## 7. License check (C3+ witnessed for unattended runs)

Any unattended run behind this release requires `gate_lint -Gate RUN` to
pass: a `*Run_Contract*` naming a `COMMANDER:` and a `WITNESS:`, and the
commander holding an **active C3 or C4** row in `registries/LICENSES.csv`
(or `docs/ops/LICENSES.csv` / `$KIT_LICENSES_CSV`). No license, no
unattended run (FIELD-CARD rule 5) — this is a structural block, not a
judgment call the readiness report can waive.

## 8. Release notes

Per `docs/templates/release-notes.md`, generated from the matrix's
`release_ref` rows: F-IDs + REQ lineage, closed BUG-###s, breaking changes
with rollback lines, operability delta, deploy record. **A release without
release notes is not released** (FIELD-CARD rule 4, prompts/10 §1 item 5)
— the HG-3 pack is not complete without them.

## Verdict line

`READY` / `NOT-READY`, blockers listed by name — never a bare pass/fail.
Tracked (non-blocking) conditions get their own line: item · owner · due.
The report cannot sign HG-3 itself; it is the evidence the gate owner signs
against.

## Worked example (ClientPulse v1.0)

62/62 tests (11 invariant with positive controls, 5 E2E interaction incl.
"dashboard filter actually filters," 3 data-truth, 1 honesty — zero-response
client renders SILENT-RISK, never score 0), 0 flakes. Matrix: F1–F6 all
shipped, CI run #47, zero descopes. Security: gitleaks clean, 0 critical
deps (1 moderate accepted via ADR-009). Operability: Runbook/Logging/
Tracing/Alerting all ✅, owner A. Sen / backup R. Iyer. QA charter: GO
(07-QA_Charter_Report.md), BUG-001 and BUG-002 both fixed with pinned
regressions before the verdict. Verdict: **READY**, 2 non-blocking tracked
conditions.

---
Source: AI-First-Project-Template-Kit/09-OPERABILITY-AND-HANDOVER.md,
prompts/08-qa-charter.md, prompts/10-release-delivery.md,
04-HUMAN-LICENSING.md, FIELD-CARD.md (rule 4),
repo-template/docs/templates/release-notes.md,
repo-template/scripts/gate_lint.ps1,
sample-clientpulse/06-Release_Readiness_Report.md,
sample-clientpulse/07-QA_Charter_Report.md.
