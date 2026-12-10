# Handover

*This file is still a draft — full handover is written in Phase 7. One section filled in early, by request, while the optional viewer was being built.*

- Repo URL:
- How to run:
- How to run the tests:
- What works:
- What does not / known gaps:
- Next steps:

## Optional viewer (not required — see `sales/COMMERCIAL.md`)
A local web dashboard at `src/web.py`, built with time remaining in the build window as a PM judgment call, not a client requirement. Run it with:
```
~/.local/bin/pip3 install -r requirements.txt   # installs flask
FLASK_APP=src.web ~/.local/bin/flask run
```
Open the printed local URL — the page starts empty. Click "Run Assignment Engine" to trigger it; no need to run `python3 -m src.run` separately first, the button does that for you. It then shows gradient stat cards, a queue-reason donut chart, a leads-per-rep bar chart, and the full searchable/sortable table.

**On scope (DEC-006, DEC-007):** this has one action route (`POST /run`), not the read-only-only design originally planned. It's still deliberately narrow — the route takes zero user input and only re-runs the already-tested `src/run.py` pipeline against the fixed sample files, regenerating `delivery/output/assignment_log.csv` as a side effect. It is not a general write/edit API and does not let anyone change *how* a lead is routed — `test_no_arbitrary_write_surface` and `test_run_route_rejects_unexpected_input` enforce both properties as tests, not just as design intentions.
