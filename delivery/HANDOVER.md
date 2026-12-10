# Handover

*This file is still a draft — full handover is written in Phase 7. One section filled in early, by request, while the optional viewer was being built.*

- Repo URL:
- How to run:
- How to run the tests:
- What works:
- What does not / known gaps:
- Next steps:

## Optional viewer (not required — see `sales/COMMERCIAL.md`)
A read-only local web page at `src/web.py`, built with time remaining in the build window as a PM judgment call, not a client requirement. Run it with:
```
~/.local/bin/pip3 install -r requirements.txt   # installs flask
FLASK_APP=src.web ~/.local/bin/flask run
```
Then open the printed local URL in a browser. It only reads `delivery/output/assignment_log.csv` — regenerate that file first with `python3 -m src.run` if you want fresh data. No login, no write actions; the plain CSV log remains the actual required deliverable.
