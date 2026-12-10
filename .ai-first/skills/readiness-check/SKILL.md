---
name: readiness-check
description: Use before HG-3 Go-Live. Audit the matrix, QA, security, runbook, and ownership - produce the readiness report with evidence links.
---
# Release readiness (HG-3 pack)

Run the full regression suite from zero, then audit the Traceability
Matrix — every row bound for this release has test IDs and CI-green
evidence. A row without test IDs does not ship.

## Checklist
- [ ] Full regression from zero: counts by layer, runtime, flakes
- [ ] Matrix audit clean (or findings filed)
- [ ] QA charter run: exploratory findings filed as BUG-###; QA verdict GO/NO-GO recommendation, one paragraph why
- [ ] Security review: secrets scan clean, authz paths tested with positive controls, verdict SAFE by name
- [ ] Runbook exists: start/stop/rollback/kill-switch, on-call, escalation
- [ ] Logging + monitoring live (not planned — live, with evidence)
- [ ] Named service owner in service-owners.csv
- [ ] Rollback rehearsed or rollback plan signed
- [ ] License check: unattended runs need C3+ witnessed (no license, no unattended run)
- [ ] Release notes generated from the matrix — a release without notes is not released

Output: `docs/Release_Readiness_Report.md` — READY / NOT-READY with evidence links per line. NOT-READY items are BUG/KB entries, not prose.

Read `references/hg3-pack.md` when producing or reviewing the readiness
report — full report structure with per-line evidence requirements: full
regression, traceability audit, QA charter run (exploratory findings →
BUG-###, GO/NO-GO recommendation), security review scope, runbook minimum
contents, monitoring evidence, C3+ witnessed license check for unattended
runs, release notes.
