---
name: raw-intake
description: Use when a client or stakeholder says anything that might be a requirement (chat, meeting, email). File it as RAW-### within 24h - unfilled requests are lost requests.
---
# RAW intake

Everything a client says is potential scope. File within 24h.

## Steps
1. File the verbatim artifact under `docs/requirements/00-raw/<type>/` (`YYYY-MM-DD_<source>_<topic>.<ext>` — exact content, not your paraphrase), then append to `docs/requirements/RAW_INDEX.csv`: `raw_id,date,source_type,file,from,received_by,status` — RAW-### sequential, source_type from srs/brd/meeting/weekly/feedback/whatsapp/email, `file` pointing at the filed artifact, status `unprocessed`.
2. Do NOT promise, size, or design at intake. Intake is capture, not commitment.
3. Tag anything that sounds like scope change on a locked project: intake still happens, but note `post-lock` — it routes to change control, not the backlog.
4. BA normalizes later (ba-normalize skill); RAW rows never edited, only statused (`unprocessed → normalized → REQ-### | rejected | duplicate`).

Read `references/intake-format.md` when filing a row, choosing a
source-type, or a client comment lands on an already-locked project — full
column guidance, verbatim-capture rules, source-type taxonomy, post-lock
routing to change control, and the status lifecycle.
