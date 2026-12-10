"""
Tests for the optional reporting dashboard (src/web.py).

Per DEC-006/DEC-007 (delivery/DECISION-LOG.md): GET / always renders empty
(no CSV read, no stats, no table) and POST /run is the only action route --
it takes no user input, re-runs the already-tested src/run.py pipeline
against the fixed starter/* files, and regenerates
delivery/output/assignment_log.csv as a side effect. These tests treat
src.run.run_batch as the single source of truth and independently
recompute expected results directly from it, rather than trusting the
route's own arithmetic.
"""

import csv
from pathlib import Path

import pytest

from src.run import LEADS_CSV, REPS_JSON, load_leads, load_reps_and_accounts, run_batch
from src.web import CSV_PATH, app

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _run_pipeline_directly():
    """Call the real pipeline functions ourselves, independently of the
    route, so tests can compare against ground truth rather than trusting
    the route's own computation."""
    leads = load_leads(LEADS_CSV)
    reps, accounts = load_reps_and_accounts(REPS_JSON)
    return run_batch(leads, reps, accounts)


def _read_csv_rows():
    with open(CSV_PATH, newline="") as f:
        return list(csv.DictReader(f))


@pytest.fixture
def client():
    app.config.update(TESTING=True)
    return app.test_client()


def test_index_returns_200(client):
    response = client.get("/")
    assert response.status_code == 200


def test_index_starts_empty(client):
    """GET / must never show the full lead table or real counts before any
    POST /run has happened -- it should only show the empty-state
    call-to-action naming the source file."""
    response = client.get("/")
    html = response.get_data(as_text=True)

    assert "Run Assignment Engine" in html
    assert "starter/leads_sample.csv" in html
    assert "1790" in html

    # No populated table rows and no real lead data on the page before the
    # engine has ever been run -- the table body is built client-side only
    # after POST /run resolves, so no <td> cells should be server-rendered.
    assert "<td" not in html

    expected_results = _run_pipeline_directly()
    first_lead_id = expected_results[0]["lead_id"]
    assert first_lead_id not in html


def test_summary_counts_match_pipeline(client):
    expected_results = _run_pipeline_directly()
    expected_total = len(expected_results)
    expected_assigned = sum(1 for r in expected_results if r["assigned_rep_id"])
    expected_queued = sum(1 for r in expected_results if r["queue"])

    response = client.post("/run")
    payload = response.get_json()
    summary = payload["summary"]

    assert summary["total_leads"] == expected_total
    assert summary["assigned_count"] == expected_assigned
    assert summary["queued_count"] == expected_queued


def test_known_lead_appears_in_table(client):
    expected_results = _run_pipeline_directly()
    first_row = expected_results[0]

    response = client.post("/run")
    payload = response.get_json()
    rows = payload["rows"]

    matching = [r for r in rows if r["lead_id"] == first_row["lead_id"]]
    assert len(matching) == 1
    row = matching[0]

    if first_row["assigned_rep_name"]:
        assert row["assigned_rep_name"] == first_row["assigned_rep_name"]
        assert row["assigned_rep_id"] == first_row["assigned_rep_id"]
    else:
        assert row["assigned_rep_name"] == ""
        assert row["queue"] == first_row["queue"]


def test_run_route_includes_rep_status_counts(client):
    """active/on_leave rep counts come from the reps list already loaded
    for the run -- checked here against starter/reps.json directly, not
    trusted from the route."""
    reps_data, _ = load_reps_and_accounts(REPS_JSON)
    expected_active = sum(1 for r in reps_data if not r["on_leave"])
    expected_on_leave = sum(1 for r in reps_data if r["on_leave"])

    response = client.post("/run")
    summary = response.get_json()["summary"]

    assert summary["active_reps_count"] == expected_active
    assert summary["on_leave_reps_count"] == expected_on_leave
    assert summary["active_reps_count"] + summary["on_leave_reps_count"] == len(reps_data)


def test_run_route_includes_lead_name(client):
    """lead_name is display-only (not part of the required CSV schema,
    see R-10/write_log) but must be correct: looked up independently from
    starter/leads_sample.csv, not trusted from the route."""
    leads = load_leads(LEADS_CSV)
    leads_by_id = {lead["lead_id"]: lead for lead in leads}

    response = client.post("/run")
    rows = response.get_json()["rows"]

    checked = 0
    for row in rows[:20]:
        expected_name = leads_by_id[row["lead_id"]]["name"]
        assert row["lead_name"] == expected_name
        checked += 1
    assert checked == 20


def test_run_route_matches_cli_pipeline(client):
    """The route must not duplicate/drift from the pipeline logic -- its
    JSON response, decoded, must match calling run_batch directly with the
    same fixed inputs."""
    expected_results = _run_pipeline_directly()

    response = client.post("/run")
    assert response.status_code == 200
    payload = response.get_json()

    assert len(payload["rows"]) == len(expected_results)
    for actual, expected in zip(payload["rows"], expected_results):
        assert actual["lead_id"] == expected["lead_id"]
        assert actual["assigned_rep_id"] == (expected["assigned_rep_id"] or "")
        assert actual["assigned_rep_name"] == (expected["assigned_rep_name"] or "")
        assert actual["queue"] == (expected["queue"] or "")
        assert actual["reason"] == (expected["reason"] or "")
        assert actual["processed_at"] == (expected["processed_at"] or "")


def test_run_route_is_idempotent(client):
    """Same fixed input files every time -> byte-identical output. Two
    consecutive POST /run calls must return identical JSON."""
    first = client.post("/run").get_json()
    second = client.post("/run").get_json()
    assert first == second

    # The regenerated CSV on disk must also match what the route reported.
    csv_rows = _read_csv_rows()
    assert len(csv_rows) == first["summary"]["total_leads"]


def test_run_route_rejects_unexpected_input(client):
    """POST /run accepts NO user input -- a body, query params, or a file
    upload must be silently ignored, not change behavior or error."""
    baseline = client.post("/run").get_json()

    with_json_body = client.post("/run", json={"inject": "evil", "leads": []})
    assert with_json_body.status_code == 200
    assert with_json_body.get_json() == baseline

    with_query_params = client.post("/run?leads=999&force=true")
    assert with_query_params.status_code == 200
    assert with_query_params.get_json() == baseline

    with_form_body = client.post("/run", data={"anything": "goes here"})
    assert with_form_body.status_code == 200
    assert with_form_body.get_json() == baseline


def test_no_arbitrary_write_surface(client):
    """The real safety property: POST /run (the one documented action
    route) must succeed, but the page route itself must not accept writes,
    and no arbitrary made-up write route should exist either. A write
    route legitimately exists now (DEC-007) -- what must still be true is
    that it is exactly one, narrow, input-free route, not a general write
    API."""
    run_response = client.post("/run")
    assert run_response.status_code == 200

    post_index = client.post("/")
    assert post_index.status_code in (404, 405)

    put_index = client.put("/")
    assert put_index.status_code in (404, 405)

    delete_index = client.delete("/")
    assert delete_index.status_code in (404, 405)

    # GET /run shouldn't work either -- it's a POST-only action trigger.
    get_run = client.get("/run")
    assert get_run.status_code in (404, 405)

    # Arbitrary made-up write-shaped routes must not exist.
    assert client.post("/edit").status_code == 404
    assert client.post("/delete").status_code == 404
    assert client.post("/anything").status_code == 404
    assert client.get("/leads").status_code == 404
