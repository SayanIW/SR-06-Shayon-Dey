"""
Optional, beyond-scope reporting dashboard for the lead-routing engine.

Per DEC-006/DEC-007 (delivery/DECISION-LOG.md): this is still not a general
write surface. `GET /` renders empty -- it never reads
delivery/output/assignment_log.csv on page load. The one action route,
`POST /run`, takes no user input whatsoever (no body/query/file is ever
read) and does nothing but re-run the exact same already-tested pipeline
from src/run.py against the exact same fixed starter/* files:

    load_leads -> load_reps_and_accounts -> run_batch -> write_log

That pipeline logic is NOT reimplemented here -- it is imported and called
directly. This route only (a) triggers that pipeline, (b) regenerates
delivery/output/assignment_log.csv as a side effect (so the file on disk
always matches what the CLI would produce), and (c) reshapes the fresh
results into the same summary dict the old version used to compute from
the CSV, returned as JSON for the frontend to render. Because the input
files are fixed, every call is idempotent: same files in, byte-identical
output out.
"""

from collections import Counter
from pathlib import Path

from flask import Flask, jsonify, render_template

from src.run import (
    LEADS_CSV,
    OUTPUT_CSV,
    REPS_JSON,
    load_leads,
    load_reps_and_accounts,
    run_batch,
    write_log,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
TEMPLATE_DIR = PROJECT_ROOT / "templates"
STATIC_DIR = PROJECT_ROOT / "static"

# Kept as an alias so anything (tests included) that wants to inspect the
# regenerated file on disk has an obvious name to import.
CSV_PATH = OUTPUT_CSV

# static_folder is set explicitly (rather than relying on Flask's default,
# which resolves relative to this module's own directory, i.e. src/static)
# so that the project-root-level static/ directory (vendored Bootstrap
# assets) is actually served at /static/... regardless of how this module
# is imported or run.
app = Flask(
    __name__,
    template_folder=str(TEMPLATE_DIR),
    static_folder=str(STATIC_DIR),
)
# Flask's jsonify sorts dict keys alphabetically by default -- disabled so
# the deliberate lead_id/lead_name-first column order in run_pipeline()
# below actually reaches the frontend instead of being silently re-sorted.
app.json.sort_keys = False


def _stringify_row(row: dict) -> dict:
    """run_batch returns rows with real `None` for empty fields (matching
    write_log's CSV behavior, where None renders as an empty cell). The
    JSON/table-rendering side wants plain strings instead, consistent with
    what reading the CSV back would have given the old version of this
    route."""
    return {key: ("" if value is None else str(value)) for key, value in row.items()}


def _build_rep_status(reps: list[dict]) -> dict:
    """Active vs on-leave counts, from the reps list already loaded for the
    pipeline run -- not a new read, just a different summary over the same
    data."""
    active = sum(1 for rep in reps if not rep.get("on_leave"))
    on_leave = sum(1 for rep in reps if rep.get("on_leave"))
    return {"active_reps_count": active, "on_leave_reps_count": on_leave}


def _build_summary(rows: list[dict]) -> dict:
    total_leads = len(rows)

    assigned_rows = [r for r in rows if r.get("assigned_rep_id", "").strip()]
    queued_rows = [r for r in rows if r.get("queue", "").strip()]

    assigned_count = len(assigned_rows)
    queued_count = len(queued_rows)

    rep_counts = Counter()
    rep_names = {}
    for r in assigned_rows:
        rep_id = r["assigned_rep_id"].strip()
        rep_counts[rep_id] += 1
        rep_names.setdefault(rep_id, r.get("assigned_rep_name", ""))

    by_rep = [
        {"rep_id": rep_id, "rep_name": rep_names.get(rep_id, ""), "count": count}
        for rep_id, count in rep_counts.items()
    ]
    by_rep.sort(key=lambda x: x["count"], reverse=True)

    reason_counts = Counter(r.get("reason", "") for r in queued_rows)
    by_queue_reason = [
        {"reason": reason, "count": count} for reason, count in reason_counts.items()
    ]
    by_queue_reason.sort(key=lambda x: x["count"], reverse=True)

    return {
        "total_leads": total_leads,
        "assigned_count": assigned_count,
        "queued_count": queued_count,
        "by_rep": by_rep,
        "by_queue_reason": by_queue_reason,
    }


@app.route("/", methods=["GET"])
def index():
    # Always the empty state (DEC-007): no CSV read, no stats, no table
    # until the user explicitly triggers POST /run.
    return render_template(
        "index.html",
        source_file="starter/leads_sample.csv",
        source_lead_count=1790,
    )


@app.route("/run", methods=["POST"])
def run_pipeline():
    """Re-run the trusted batch pipeline on demand. Accepts no input of any
    kind -- request.form/args/json/files are never touched, so there is
    nothing here for a caller to inject or influence. Always loads the same
    fixed starter/* files and overwrites delivery/output/assignment_log.csv
    via the existing write_log, keeping the file in sync with what `python
    -m src.run` would produce."""
    leads = load_leads(LEADS_CSV)
    reps, accounts = load_reps_and_accounts(REPS_JSON)
    results = run_batch(leads, reps, accounts)
    write_log(results, OUTPUT_CSV)

    # lead_name is display-only, added here for the viewer -- NOT part of
    # delivery/output/assignment_log.csv's schema (write_log above already
    # wrote the file using the original, unenriched `results`, so R-10's
    # required CSV format is untouched). Looked up from the same `leads`
    # list already loaded above, not a new read. Inserted right after
    # lead_id (dict order = column order downstream) so it displays next
    # to the lead ID, not tacked on at the end.
    leads_by_id = {lead["lead_id"]: lead for lead in leads}
    rows = []
    for result in results:
        stringified = _stringify_row(result)
        row = {"lead_id": stringified["lead_id"]}
        row["lead_name"] = leads_by_id.get(result["lead_id"], {}).get("name", "")
        for key, value in stringified.items():
            if key != "lead_id":
                row[key] = value
        rows.append(row)

    summary = _build_summary(rows)
    summary.update(_build_rep_status(reps))
    return jsonify({"summary": summary, "rows": rows})


if __name__ == "__main__":
    # debug=False deliberately: this is read-only and local-only, but Flask's
    # debugger console is itself a code-execution surface if ever exposed
    # beyond localhost. Documented usage is `flask run`, which doesn't hit
    # this block at all -- this is just a safe default for direct execution.
    app.run(debug=False)
