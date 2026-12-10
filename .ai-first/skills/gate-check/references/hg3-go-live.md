# HG-3 Go-Live — full evidence

Read this when preparing or reviewing an HG-3 package. HG-3 answers "real
users / real money / real data?" — kill-switches stay ON until it signs.

## The three evidence pillars

- **Readiness report verdict READY** — `Release_Readiness_Report.md`:
  full regression counts by layer (invariant with positive controls, unit,
  integration, E2E interaction, data-truth, honesty invariant), a
  traceability audit (every F-ID shipped or explicitly descoped with a
  CN-#), and a security pass summary.
- **QA charter verdict GO** — Layer-2 manual QA (Cowork), run by someone who
  did **not** build the drop (Producer Law).
- **Security verdict SAFE-TO-PROCEED** — gitleaks/dependency audit clean (or
  moderate findings accepted via ADR), permission tests re-run with positive
  controls, security-reviewer agent verdict recorded.

None of the three substitutes for another. The readiness report **cannot
sign HG-3 itself** — it is evidence; the gate owner signs.

## Three kinds of test evidence the linter demands, and why one isn't enough

The Gate-Scope Law: a gate is evidence about the thing it asserts, and
nothing else.

- **Conformance** — is this the artifact we signed? (fixture-driven; blind
  to whether it *works* or the data is *true*.)
- **Interaction** — does it *do* anything? Every interactive element in a
  signed design needs a test asserting a **state change**, not a render.
- **Data-truth** — are the numbers **true**? Reconcile live output against
  the real store end-to-end; a green suite over synthetic fixtures says
  nothing about production reality.

Plus the **Honesty Invariant**: a missing record renders `[UNVERIFIED]` or
an explicit "no data" state — never `0`, never a dash, never green. A zero
that means "no data" is a confident falsehood, more dangerous than a blank
because it looks like an answer. This is enforced as an invariant test with
a positive control, not left as a design rule someone has to remember.

## Runbook + logging + monitoring (the Operability Pack)

Produced during the build, reviewed at HG-3, exercised at HG-4:

| Artifact | Minimum contents |
|---|---|
| `docs/ops/Runbook.md` | start/stop/restart · health checks + expected values · backup/restore (tested, with date) · rollback procedure + trigger conditions · top 5 known failure modes (symptom → diagnosis → fix) · dependency map · escalation path with names |
| `docs/ops/Logging.md` | structured (JSON) logs · levels + when each fires · correlation/request ID propagated end-to-end · where logs live, retention · PII/secrets never logged (invariant test) |
| `docs/ops/Tracing.md` | request path traceable across every service boundary via correlation ID (log-based tracing acceptable) · one worked example |
| `docs/ops/Alerting.md` | top 5 SLIs · thresholds · who is notified, how, and what they do first |
| Access checklist | who can reach prod, how; break-glass procedure; credentials location (secret manager, never the runbook) |

The standard this all serves: **the 2 AM Test** — a competent human must be
able to dry-run a failure with **no AI in the room**, using only what ships
in the pack: find the request in the logs, trace it across the system, name
the failing component, reproduce it, roll it back. If the pack can't
support that, HG-4 does not sign.

## Named service owner

Every production service has **one named human owner and one named backup**
in `docs/ops/SERVICE_OWNERS.csv`. The owner attests — dated — they can trace
a request, read the logs, reproduce a failure, and roll back. **Signing a
gate is authorization; owning a service is capability** — these blurred once
in the field and are kept structurally separate now.

## Kill-switch

Stays ON (features it gates stay off) until HG-3 signs; the signoff records
which surfaces go live and which stay kill-switched pending separate
authorization (e.g. live-money agent actions, outbound emails). The signoff
also records the rollback trigger condition and who pulls it.

## Licensing — RUN gate, C3+ witnessed

Any **unattended run** requires `gate_lint -Gate RUN` to pass first: a
`*Run_Contract*` file under `docs/` naming a `COMMANDER:` and a `WITNESS:`,
and the commander must have an **active C3 or C4** row in the licensing
registry (`registries/LICENSES.csv`, or `docs/ops/LICENSES.csv` /
`$KIT_LICENSES_CSV`). A junior cannot run a full automated session on client
work — by structure, not by intent (12-GOVERNANCE §2). C3 · Run Commander
license requires: a run contract that passes TL review, standing up a
watch-check series, and correctly triaging a planted "quiet run" (check log
mtime, do not restart).

## gate_lint HG-3 checks (full list)

`readiness-report` (exists) · `rollback-documented` (grep for "rollback" in
docs) · `conformance-dir` (`docs/conformance/` present) ·
`conformance-pairs` (equal counts of `*-approved.png` / `*-built.png` /
`*-diff.md`, and any "defect" line in a diff file is marked
fixed/resolved/accepted) · `interaction-tests` (`tests/e2e` +
`*interaction*` files) · `data-truth-tests` (`tests/data_truth/` non-empty)
· `honesty-invariant` (`*honesty*` test file exists) · `ops-runbook` ·
`ops-logging-spec` (`docs/ops/Logging.md`) · `service-owner-named`
(`SERVICE_OWNERS.csv` has a non-`TBD` owner).

## Worked example (ClientPulse)

Readiness report: 62/62 tests (11 invariant with positive controls, 5 E2E
interaction incl. "dashboard filter actually filters", 3 data-truth, 1
honesty — "client with zero responses renders SILENT-RISK badge, never
score 0"). Security: gitleaks clean, 0 critical deps. Operability: Runbook
✅, Logging ✅ (request-id end-to-end), SERVICE_OWNERS ✅ (owner A. Sen,
backup R. Iyer), kill-switch `ALERT_EMAILS_ENABLED` default OFF until HG-3
signs.

HG-3 signoff: rollback trigger — "alert false-positive rate >10% in week 1,
or any cross-tenant read (auto-page) → A. Sen pulls
`ALERT_EMAILS_ENABLED=false`, redeploys prior tag." Teach-back: *"I am
trading the safety of another test week for detection speed on live
clients; if the sentiment model misfires, AMs get noisy alerts and trust in
the tool erodes before it earns its place."*

---
Source: AI-First-Project-Template-Kit/09-OPERABILITY-AND-HANDOVER.md,
04-HUMAN-LICENSING.md, repo-template/scripts/gate_lint.ps1,
sample-clientpulse/06-Release_Readiness_Report.md,
sample-clientpulse/09-Gate_Signoffs_HG3-HG4.md.
