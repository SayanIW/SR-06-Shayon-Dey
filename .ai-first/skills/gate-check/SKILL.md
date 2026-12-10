---
name: gate-check
description: Use before passing any human gate (HG-1 Scope Lock, HG-2 Design to Code, HG-3 Go-Live, HG-4 Handover). Walk the checklist; humans authorize, machines verify.
---
# Gate check

Gates are authorization, not ceremony. You may not pass without the listed evidence. If `scripts/gate_lint.ps1` exists, run it first and attach output.

## HG-1 Scope Lock — "right thing?"
- [ ] Signed Scope_Lock in repo (last free change point)
- [ ] Traceability Matrix seeded (F-IDs ↔ REQ-IDs)

## HG-2 Design→Code — "blueprint complete?"
- [ ] ADRs written and locked
- [ ] SME review done · red-team review done
- [ ] Design bundle IN the repo (schema, integration contract, test strategy, CI plan)
- [ ] gate_lint pass · kit tag pinned in CLAUDE.md/AGENTS.md

## HG-3 Go-Live — "real users/money/data?"
- [ ] Readiness report READY · QA GO · security SAFE
- [ ] Runbook + logging + monitoring in place
- [ ] Named service owner on record (service-owners.csv)
- [ ] Kill-switch tested

## HG-4 Handover — "client owns it?"
- [ ] Acceptance signed + tie-out complete
- [ ] AI-off dry-run performed BY THE OWNER (navigate, fix, deploy with the harness off)
- [ ] Retro filed (kit feedback loop)

Record the signoff in docs/Gate_Signoffs.md with date + named human. Missing evidence → the gate does not pass; file the gap, don't argue it away.

## Metrics (local only)
Log gate timing so `gate_wait_hours_avg` fills itself. Run from the repo root; it is a no-op outside kit repos or with metrics off and never fails:
- Package ready for the human (gate_lint PASS): `node .ai-first/core/metrics-log.js gate ready --gate HG-n`
- The named human signed: `node .ai-first/core/metrics-log.js gate signoff --gate HG-n`
Use the real gate number (HG-1 … HG-4). Only the event kind, gate id and time are stored. Same as `ai-first metrics log gate …`.
If `.ai-first/core/metrics-log.js` does not exist (repo runtime older than 0.7.0), skip this step: it is not a failure and blocks nothing; mention once that `ai-first update` (then commit `.ai-first/`) turns it on.

Read `references/hg1-scope-lock.md` when preparing or reviewing an HG-1
package — full Scope_Lock contents, matrix seeding, "last free change",
signoff record format.
Read `references/hg2-design-code.md` when preparing or reviewing an HG-2
package — ADR/SME/red-team/design-bundle detail, gate_lint checks, kit-tag
pinning.
Read `references/hg3-go-live.md` when preparing or reviewing an HG-3
package — readiness/QA/security evidence, runbook+logging+owner,
kill-switch, RUN licensing.
Read `references/hg4-handover.md` when preparing or reviewing an HG-4
package — acceptance/tie-out, AI-off dry-run protocol, retro filing,
teach-back.
