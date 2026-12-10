# Handover

*Core-engine sections filled in now, while the optional viewer (below) is still mid-change. Will do one final pass over the whole file once the viewer settles.*

**Repo URL:** https://github.com/SayanIW/SR-06-Shayon-Dey

**How to run (core engine — the actual required deliverable):**
```
python3 -m src.run
```
Reads `starter/leads_sample.csv` and `starter/reps.json`, processes all 1790 leads in chronological order, writes `delivery/output/assignment_log.csv` (one row per lead: assigned rep or queue, reason, timestamp). No dependencies beyond the Python 3 standard library — nothing to install for this part.

**How to run the tests:**
```
~/.local/bin/pip3 install pytest    # if not already installed
~/.local/bin/pytest tests/ -v
```
40 tests total (20 for the core engine per `delivery/tests/TEST-PLAN.md`, plus tests for the optional viewer). All pass as of this writing.

**What works:**
- All 11 requirements (R-1 through R-11, see `delivery/requirements/REQUIREMENTS.md`) implemented and tested
- Full 1790-lead sample processes end-to-end with a correct, recorded reason for every lead
- Phase 6 check: every client answer (6 `ask_client` Q&A pairs) independently re-verified against the real output, not just against our own unit tests — see the Phase 6 summary in this conversation's transcript and `sales/UNDERSTANDING.md` for what was asked and answered
- Git discipline held throughout: every change via feature branch + PR (#1–#9), no direct pushes to `main` (the kit's own hook blocks it), self-verified review comments posted on each PR since no independent reviewer exists in this single-identity environment

**What does not / known gaps:**
- Two code paths are structurally correct (verified by reading the code) but have zero real-data test coverage because the combination doesn't occur in the 1790-lead sample: (a) a duplicate-domain account whose later-listed owner is also on leave, (b) a zip that is both missing its leading zero AND in ZIP+4 format. Both are handled by the same tested logic paths individually; the specific combination just never shows up in this dataset.
- No CI pipeline configured — tests are run manually (`pytest tests/`), not on every push
- The optional viewer (see below) is a late addition, not part of the original 11 requirements; treat it as a bonus, not a certified deliverable to the same standard as the core engine

**Next steps (Phase 2, per `sales/COMMERCIAL.md` — none of this is built):**
- Real-time/event-driven processing instead of batch
- Source data-quality fixes (zip formatting, account-list cleanup) instead of defensive normalization downstream
- Automatic rep/manager notifications
- Configurable fairness rules beyond the single capacity-weighted round-robin agreed for this phase

## Optional viewer (not required — see `sales/COMMERCIAL.md`)
A local web dashboard at `src/web.py`, built with time remaining in the build window as a PM judgment call, not a client requirement. Run it with:
```
~/.local/bin/pip3 install -r requirements.txt   # installs flask
FLASK_APP=src.web ~/.local/bin/flask run
```
Open the printed local URL — the page starts empty. Click "Run Assignment Engine" to trigger it; no need to run `python3 -m src.run` separately first, the button does that for you. It then shows gradient stat cards, a queue-reason donut chart, a leads-per-rep bar chart, and the full searchable/sortable table.

**On scope (DEC-006, DEC-007):** this has one action route (`POST /run`), not the read-only-only design originally planned. It's still deliberately narrow — the route takes zero user input and only re-runs the already-tested `src/run.py` pipeline against the fixed sample files, regenerating `delivery/output/assignment_log.csv` as a side effect. It is not a general write/edit API and does not let anyone change *how* a lead is routed — `test_no_arbitrary_write_surface` and `test_run_route_rejects_unexpected_input` enforce both properties as tests, not just as design intentions.

**On styling (DEC-008):** Bootstrap 5.3.3, vendored locally under `static/` (not a CDN link, so it works offline). Real client-side pagination (50 rows/page, windowed page numbers), search, and sort — all verified by hand in an actual browser (pagination, search, sort, dark mode all checked to genuinely work, not just render), but **there is no automated test for this client-side JS** — the kit's own git hook flagged this honestly (`src changed with no test change`). Pytest can check the `POST /run` JSON contract (and does, thoroughly) but can't easily exercise embedded vanilla JS without a headless-browser test harness, which wasn't justified for this beyond-scope feature given the time left. If this ever needs real test coverage, that's the gap to close first.
