---
name: session-close
description: Use at the end of every working session (2 minutes). Status file, matrix rows, DEC log, TOKEN_LOG, open-items list. Evidence or it didn't happen.
---
# Session close ritual

Every session, before ending. The Stop hook reminds; this skill executes.

## Steps (in order)
1. **SESSION_STATUS.md** — current state · next actions · open [NEEDS-OWNER]/[NEEDS-*] items.
2. **Matrix rows** — every F-ID touched this session has status current (in-build/PR/merged…); path from `.ai-first/config.json` → `matrixPath` (default `docs/stage0/Traceability_Matrix.csv`).
3. **Decisions → DEC-###** — anything decided this session goes in the decision log with reversal cost. A decision not in the DEC log was not made.
4. **TOKEN_LOG row** — run `/cost` (or agent equivalent), append the row.
5. **Open items** — update the project's `OPEN_ITEMS.md` (in the orchestrator when the project has one, else at this repo's root): add every question, follow-up, parked piece or pending check this session leaves open; close every line it answered or finished (date, answer, evidence); re-check the lines you touched. Where the repo has `scripts/open_items_check.py`, run it.
6. **Re-verify claims** — every "done/green/written" you report is re-checked against disk/CI now, before you write the report. A status doc that drifts from the filesystem is a defect.
7. **Metrics** — from the repo root run `node .ai-first/core/metrics-log.js session-close` (local only: records that the ritual ran; a no-op outside kit repos or with metrics off). If `.ai-first/core/metrics-log.js` does not exist (repo runtime older than 0.7.0), skip this step: it is not a failure and blocks nothing; mention once that `ai-first update` (then commit `.ai-first/`) turns it on.

Read `references/ritual-detail.md` for the full per-artifact templates —
SESSION_STATUS.md fields, DEC-### format with reversal cost and
teach-back, TOKEN_LOG columns, and the evidence re-verification protocol.
