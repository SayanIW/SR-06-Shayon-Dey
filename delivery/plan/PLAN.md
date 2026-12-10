# Plan (before code)

**Stack:** Python 3 + pytest (DEC-005) — no external dependencies needed for the required engine.

**Addendum (post-build, not part of the original plan):** Flask added as the one external dependency for an optional, not-required read-only viewer (DEC-006) — see "Not required, built anyway" in `sales/COMMERCIAL.md`. Everything below this line describes the required engine only; the viewer is documented separately in `delivery/HANDOVER.md`.

## Data model / schema

**Lead (input, from `starter/leads_sample.csv`)**
`lead_id, received_at (raw — ISO or US format), name, email, zip (raw — 5-digit, 4-digit, or ZIP+4), source`

**Lead (normalized, internal)**
`lead_id, received_at (canonical datetime), email_domain, zip_normalized (5-digit, or None if invalid), zip_prefix (3-digit, or None), source`

**Rep (from `starter/reps.json["reps"]`)**
`id, name, territories (list[str], 3-digit prefixes), capacity (int), on_leave (bool)`

**Account (from `starter/reps.json["accounts"]`)**
`domain, owner (rep id — may not exist in the roster; may repeat with a different owner)`

**AssignmentLogEntry (output)**
`lead_id, assigned_rep_id (nullable), assigned_rep_name (nullable), queue (nullable — e.g. "sales_manager_unassigned"), reason (str), processed_at (canonical timestamp)`

## Structure (modules, files)

```
src/
  models.py      # Lead, Rep, Account, AssignmentLogEntry
  normalize.py   # zip + date normalization (R-8, R-9)
  routing.py     # eligibility, territory lookup, named-account resolution,
                 # weighted round-robin, unassigned-queue fallback (R-2..R-7)
  assign.py      # assign_lead(lead, reps, accounts) -> AssignmentLogEntry — the pure function (R-11)
  run.py         # CLI: load starter/* , sort leads chronologically, run assign_lead per lead,
                 # write delivery/output/assignment_log.csv
tests/
  test_normalize.py
  test_eligibility.py
  test_named_accounts.py
  test_round_robin.py
  test_fallback_queue.py
  test_log_output.py
  test_end_to_end.py
  test_web.py          # optional viewer, not part of the required engine

# Optional, not required (see addendum above):
src/web.py              # read-only Flask route over delivery/output/assignment_log.csv
templates/index.html    # summary + searchable/sortable table, no server round-trip for search/sort
requirements.txt        # just flask, pinned — the one external dependency in this project
```

## Test list (write these first)

All 20 tests in `delivery/tests/TEST-PLAN.md` — written before any file in `src/` beyond empty stubs.

## Order of build

Matches `sales/DECOMPOSITION.md`'s 7 pieces exactly: normalize → eligibility/territory → named-account resolution → weighted round-robin → unassigned-queue fallback → log output → end-to-end run against the full sample. Each piece's tests are written and run red before its implementation is written.

## What you will NOT build in four hours

- A live/real-time feed, a dashboard/UI, rep or manager notifications, or source data-quality fixes — all explicitly out of scope per `sales/COMMERCIAL.md`, none of them required by the SOW's acceptance criteria.
- Configurable fairness rules beyond the single agreed capacity-weighted round-robin.
- Anything touching real client or personal data — the brief forbids it outright.
