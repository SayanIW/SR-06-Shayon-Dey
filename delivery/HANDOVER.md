# Handover

**Repo URL:** https://github.com/SayanIW/SR-06-Shayon-Dey

## How to run (core engine — the actual required deliverable)
```
python3 -m src.run
```
Reads `starter/leads_sample.csv` and `starter/reps.json`, processes all 1790 leads in chronological order, writes `delivery/output/assignment_log.csv` (one row per lead: assigned rep or queue, reason, timestamp). No dependencies beyond the Python 3 standard library — nothing to install for this part.

## How to run the tests
```
~/.local/bin/pip3 install pytest    # if not already installed
~/.local/bin/pytest tests/ -v
```
42 tests total: 20 for the core engine per `delivery/tests/TEST-PLAN.md`, plus 22 for the optional viewer below. All pass as of this writing.

## What works
- All 11 requirements (R-1 through R-11, see `delivery/requirements/REQUIREMENTS.md`) implemented and tested
- Full 1790-lead sample processes end-to-end with a correct, recorded reason for every lead
- Phase 6 check: every client answer (6 `ask_client` Q&A pairs) independently re-verified against the real output, not just against our own unit tests — see `sales/UNDERSTANDING.md` for what was asked and answered, and this session's transcript for the Phase 6 verification detail (ratio checks per real territory, exact-text checks on queue reasons, cross-territory proof for named-account overrides, etc.)
- Git discipline held throughout: every change via feature branch + PR (#1–#9), no direct pushes to `main` (the kit's own hook blocks it and was tested doing so), no force-pushes. Self-verified review comments posted on each PR since no independent reviewer exists in this single-identity environment — GitHub itself blocks self-approval, which the comments say explicitly rather than overclaiming a sign-off that didn't happen.

## What does not / known gaps
- Two code paths are structurally correct (verified by reading the code) but have zero real-data test coverage because the combination doesn't occur in the 1790-lead sample: (a) a duplicate-domain account whose later-listed owner is also on leave, (b) a zip that is both missing its leading zero AND in ZIP+4 format. Both are handled by the same tested logic paths individually; the specific combination just never shows up in this dataset.
- No CI pipeline configured — tests are run manually (`pytest tests/`), not on every push.
- The optional viewer's client-side JS (pagination, sort, search, filter) has no automated test — only manual browser verification (screenshots, DOM inspection, pixel-level checks where relevant). Pytest covers the `POST /run` JSON contract thoroughly; it can't easily exercise embedded vanilla JS without a headless-browser harness, which wasn't justified for a beyond-scope feature given the time available.
- The viewer is a late, explicitly out-of-scope addition (see `sales/COMMERCIAL.md`) — treat it as a bonus, not certified to the same standard as the core engine.
- Deployment (Vercel) was considered and deliberately not pursued — the viewer's `/run` route writes to a local file, which doesn't persist correctly on a stateless serverless platform without real rework, and the only authenticated deploy target on this machine was an account of uncertain ownership. Stayed local.

## Next steps (Phase 2, per `sales/COMMERCIAL.md` — none of this is built)
- Real-time/event-driven processing instead of batch
- Source data-quality fixes (zip formatting, account-list cleanup) instead of defensive normalization downstream
- Automatic rep/manager notifications
- Configurable fairness rules beyond the single capacity-weighted round-robin agreed for this phase
- If the viewer is ever deployed: rework `/run` to hold state in memory/a real database instead of a local file, add automated frontend tests, decide on real hosting (not the ad-hoc account found on this machine)

## Optional viewer (not required — see `sales/COMMERCIAL.md` and DEC-006/007/008)
A local web dashboard at `src/web.py`. Run it with:
```
~/.local/bin/pip3 install -r requirements.txt   # installs flask
FLASK_APP=src.web ~/.local/bin/flask run
```
Open the printed local URL — the page starts empty. Click "Run Assignment Engine" (the gear icon spins while it works) to trigger a real run; no need to call `python3 -m src.run` separately, the button does that for you via the same tested pipeline. Once done, the empty-state card disappears and the dashboard reveals: three stat cards (total/assigned/queued), three charts in one row (Assigned vs. Unassigned, Leads per rep top 10, Rep Active vs. On Leave), and a full table — lead name shown next to lead ID, dark header with readable column labels, hover tooltips on any truncated cell, an Assigned/Unassigned/All filter, free-text search across all columns, column sort, and customizable pagination (10/25/50/100 rows per page, defaults to 10). "Re-run" inside the dashboard repeats the whole flow without a page reload.

**Scope discipline (DEC-006, DEC-007):** one action route (`POST /run`), not the originally-planned read-only-only design — reversed deliberately, by explicit instruction, after the conflict was surfaced. Still narrow: the route takes zero user input and only re-runs the already-tested `src/run.py` pipeline against the fixed sample files. It is not a general write/edit API and does not let anyone change *how* a lead is routed — `test_no_arbitrary_write_surface` and `test_run_route_rejects_unexpected_input` enforce both as tests, not just design intentions.

**Styling (DEC-008):** Bootstrap 5.3.3, vendored locally under `static/` (not a CDN link — works offline). Charts are hand-drawn `<canvas>`, deliberately not a charting library (considered Chart.js, declined given time left — logged, not silently decided).

**Bugs found and fixed during this feature's own verification, not just trusted from the diff:** a bar-chart label-clipping bug (fixed rightPad too small for 3-digit counts — now measures the actual label width), a Flask `jsonify` default that silently alphabetized JSON keys and reordered `lead_name` away from `lead_id` despite correct Python dict construction, and a UI "flash" caused by the scrollbar appearing/disappearing combined with every row re-triggering its fade-in animation on each page/sort/filter change.
