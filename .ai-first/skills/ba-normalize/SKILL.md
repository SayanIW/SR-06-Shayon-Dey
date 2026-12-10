---
name: ba-normalize
description: Use when converting RAW-### intake rows into REQ-### requirements. Human approves every REQ - the AI drafts, the named human owns.
---
# BA normalize (RAW → REQ)

## Steps
1. Take RAW rows with status `unprocessed`. Group duplicates/overlaps.
2. Draft REQ-### in `docs/requirements/REQUIREMENTS.md`: `REQ-### · title · statement (testable, unambiguous) · source RAW-IDs · priority · acceptance sketch`.
3. Every REQ links back to at least one RAW-###; every consumed RAW row gets status `normalized → REQ-###`.
4. **Human approval gate:** a REQ is not approved because you wrote it. The BA/owner marks it approved by name. Unapproved REQs cannot enter planning.
5. Ambiguous money/scope/security statements → [NEEDS-OWNER], not creative interpretation.

Read `references/req-format.md` when drafting a REQ or merging overlapping
RAW rows — testable-statement rules, the MoSCoW priority scheme, RAW
linkage, the approval record, and duplicate/overlap merging guidance.
Read `references/approval-gate.md` when a REQ is ready to leave `proposed`,
or before planning consumes one — who approves, what "approved" actually
authorizes, and what an unapproved REQ may not do downstream.
