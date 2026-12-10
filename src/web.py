"""
Optional, beyond-scope reporting dashboard for the lead-routing engine.

This is a presentation layer ONLY. It does not assign leads, derive
routing decisions, or write anything. It reads
delivery/output/assignment_log.csv fresh on every request -- no caching,
no database -- and renders a read-only summary + table view of it.

Single source of truth: delivery/output/assignment_log.csv (produced by
src/run.py). Do not re-derive assignments here.
"""

import csv
from collections import Counter
from pathlib import Path

from flask import Flask, render_template

PROJECT_ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = PROJECT_ROOT / "delivery" / "output" / "assignment_log.csv"
TEMPLATE_DIR = PROJECT_ROOT / "templates"

app = Flask(__name__, template_folder=str(TEMPLATE_DIR))


def _read_rows(csv_path: Path) -> list[dict]:
    """Read the assignment log fresh. Returns [] if the file is missing
    rather than raising, so the dashboard still renders (empty) rather
    than 500ing before the first pipeline run."""
    if not csv_path.exists():
        return []
    with open(csv_path, newline="") as f:
        reader = csv.DictReader(f)
        return list(reader)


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
    rows = _read_rows(CSV_PATH)
    summary = _build_summary(rows)
    columns = list(rows[0].keys()) if rows else []
    return render_template("index.html", summary=summary, rows=rows, columns=columns)


if __name__ == "__main__":
    # debug=False deliberately: this is read-only and local-only, but Flask's
    # debugger console is itself a code-execution surface if ever exposed
    # beyond localhost. Documented usage is `flask run`, which doesn't hit
    # this block at all -- this is just a safe default for direct execution.
    app.run(debug=False)
