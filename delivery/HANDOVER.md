# Handover

**Repo URL:** https://github.com/SayanIW/SR-06-Shayon-Dey

This project has two distinct parts, built to two different standards — read them as separate deliverables, not one blended thing:

| | Backend engine | Frontend (optional viewer) |
|---|---|---|
| Required by the client? | **Yes** — this is the actual deliverable | **No** — a PM-driven scope addition (see `sales/COMMERCIAL.md`) |
| Requirements traced to | `delivery/requirements/REQUIREMENTS.md` (R-1–R-11), client answers in `sales/UNDERSTANDING.md` | Decision log only (DEC-006/007/008) — no client requirement exists for it |
| Test coverage | 32 tests, TDD throughout, every one traced to a requirement | 10 tests (backend JSON contract only) + manual browser verification; the client-side JS itself has no automated test |
| Dependencies | None — Python 3 standard library only | Flask + Bootstrap (vendored locally) |

---

## Backend engine (the required deliverable)

**How to run:**
```
python3 -m src.run
```
Reads `starter/leads_sample.csv` and `starter/reps.json`, processes all 1790 leads in chronological order, writes `delivery/output/assignment_log.csv` (one row per lead: assigned rep or queue, reason, timestamp). No dependencies — nothing to install.

**How to run its tests:**
```
~/.local/bin/pytest tests/test_normalize.py tests/test_eligibility.py tests/test_named_accounts.py tests/test_round_robin.py tests/test_fallback_queue.py tests/test_log_output.py tests/test_end_to_end.py -v
```
32 tests, all for the engine specifically (excludes the 10 viewer tests in `tests/test_web.py`). The original Phase 4 plan specified 20; it grew as real edge cases surfaced during the build (e.g. real-data sanity checks against `starter/reps.json`, not just synthetic fixtures).

**What works:**
- All 11 requirements (R-1–R-11) implemented and tested — see `delivery/requirements/REQUIREMENTS.md`
- Full 1790-lead sample processes end-to-end with a correct, recorded reason for every lead
- Phase 6 check: every one of the 6 `ask_client` answers independently re-verified against the real output (not just unit tests) — ratio checks per real territory, exact-text checks on queue reasons, cross-territory proof for named-account overrides. See `sales/UNDERSTANDING.md` for the Q&A.
- Module layout: `src/normalize.py` (zip/date normalization), `src/routing.py` (eligibility, territory lookup, named-account resolution, weighted round-robin, unassigned-queue fallback), `src/assign.py` (the orchestration — `assign_lead()`, a pure function), `src/run.py` (batch CLI entry point)

**Known gaps:**
- Two code paths are structurally correct (verified by reading the code) but untested against real data because the combination doesn't occur in the 1790-lead sample: (a) a duplicate-domain account whose later-listed owner is also on leave, (b) a zip missing its leading zero AND in ZIP+4 format.
- No CI pipeline — tests run manually.

## Frontend (optional viewer — not required, see `sales/COMMERCIAL.md`)

**How to run:**
```
~/.local/bin/pip3 install -r requirements.txt   # installs flask
FLASK_APP=src.web ~/.local/bin/flask run
```
Open the printed local URL — starts empty. Click "Run Assignment Engine" (gear icon spins while running) to trigger a real run via the same tested backend pipeline — no need to call `python3 -m src.run` separately. Reveals: three stat cards (total/assigned/queued), three charts in one row (Assigned vs. Unassigned, Leads per rep top 10, Rep Active vs. On Leave), and a full table — lead name next to lead ID, dark header with readable labels, hover tooltips on truncated cells, Assigned/Unassigned/All filter, free-text search, column sort, customizable pagination (10/25/50/100, defaults to 10). "Re-run" repeats the flow without a page reload.

**How to run its tests:**
```
~/.local/bin/pytest tests/test_web.py -v
```
10 tests, covering the `POST /run` JSON contract thoroughly (idempotency, no-input-accepted, matches the backend pipeline exactly, lead name correctness, rep status counts). **Does not cover the client-side JS** (pagination/sort/search/filter) — verified manually in-browser only (screenshots, DOM inspection, pixel-level canvas checks where relevant), not by an automated test. If this viewer is ever taken further, that's the first gap to close.

**Architecture note:** `src/web.py` is a presentation layer only — it imports and calls the backend's own functions (`load_leads`, `run_batch`, `write_log`), never reimplements routing logic. The one action route (`POST /run`) takes zero user input and is idempotent; this is a deliberate, narrow exception to a read-only design (DEC-006 → DEC-007, reversed by explicit instruction after the conflict was surfaced) — not a general write/edit API, and `test_no_arbitrary_write_surface` / `test_run_route_rejects_unexpected_input` enforce that as tests, not just intent.

**Styling:** Bootstrap 5.3.3, vendored locally (not CDN — works offline). Charts are hand-drawn `<canvas>`, deliberately not a charting library (Chart.js considered, declined given time left).

**Bugs found and fixed during this feature's own verification** (not just trusted from the diff): a bar-chart label-clipping bug (fixed-size padding too small for 3-digit counts — now measures the actual label width), a Flask `jsonify` default that silently alphabetized JSON keys and reordered `lead_name` away from `lead_id` despite correct Python dict construction, and a UI "flash" from the scrollbar appearing/disappearing combined with rows re-animating on every interaction.

**Deployment:** considered (Vercel), deliberately not pursued — `/run` writes to a local file, which doesn't persist correctly on a stateless serverless platform without real rework, and the only authenticated deploy target on this machine was an account of uncertain ownership.

---

## Next steps (Phase 2, per `sales/COMMERCIAL.md` — none of this is built)
- Real-time/event-driven processing instead of batch
- Source data-quality fixes (zip formatting, account-list cleanup) instead of defensive normalization downstream
- Automatic rep/manager notifications
- Configurable fairness rules beyond the single capacity-weighted round-robin agreed for this phase
- If the viewer is ever taken further: rework `/run` to hold state in memory/a real database instead of a local file, add automated frontend tests, decide on real hosting

## Process note
Every change went through a feature branch + PR (#1–#9), no direct pushes to `main` (the kit's own hook blocks it, tested doing so), no force-pushes. Review comments are self-verified, stated as such — GitHub blocks self-approval in a single-identity environment, and the comments say that explicitly rather than overclaiming a sign-off that didn't happen.
