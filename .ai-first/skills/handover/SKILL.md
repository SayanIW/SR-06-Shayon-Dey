---
name: handover
description: Use at HG-4 when the client takes ownership. Acceptance, tie-out, AI-off dry-run by the named owner, retro filed.
---
# Handover (HG-4)

Client owns it = client can run it without us and without the AI.

## Steps
1. **Acceptance:** client signs against the Scope Lock + change notes. Deviations are listed, not discovered later.
2. **Tie-out:** every F-ID row reconciled — shipped/descoped(CN-#), with evidence links. No orphan rows.
3. **AI-off dry-run — BY THE OWNER:** the named human navigates the codebase, reproduces a known bug, and fixes it, with all AI assistance off and only logs + runbook. Fail → handover does not pass; schedule remediation, not a waiver.
4. **Ops transfer:** runbook walkthrough done, access revocation and credential handling per runbook/contract (or support contract terms recorded as DEC-###).
5. **Retro filed:** what the kit got right/wrong this project → kit feedback (KIT_FEEDBACK.md / retros/). The kit improves or the failure repeats.
6. Gate signoff recorded with date + named humans on both sides.

Read `references/handover-protocol.md` when preparing or reviewing the
handover package — acceptance vs Scope_Lock + change notes, tie-out
reconciliation mechanics (row states), ops transfer checklist (runbook
walkthrough, access revocation and credential handling, support terms as
DEC), gate signoff record.
Read `references/ai-off-dry-run.md` when scheduling or reviewing the
AI-off dry-run — what the named owner must do, pass/fail criteria, the
remediation-not-waiver rule, relation to teach-back and licensing drills.
