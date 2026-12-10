"""
Tests for the optional read-only reporting dashboard (src/web.py).

This is a presentation layer only: it reads
delivery/output/assignment_log.csv fresh on every request and renders it.
These tests treat that CSV as the single source of truth and independently
recompute expected values directly from the file, rather than trusting the
route's own arithmetic.
"""

import csv
from pathlib import Path

import pytest

from src.web import app, CSV_PATH

PROJECT_ROOT = Path(__file__).resolve().parent.parent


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


def test_summary_counts_match_csv(client):
    rows = _read_csv_rows()
    expected_total = len(rows)
    expected_assigned = sum(1 for r in rows if r["assigned_rep_id"].strip())
    expected_queued = sum(1 for r in rows if r["queue"].strip())

    response = client.get("/")
    html = response.get_data(as_text=True)

    assert str(expected_total) in html
    assert str(expected_assigned) in html
    assert str(expected_queued) in html


def test_known_lead_appears_in_table(client):
    rows = _read_csv_rows()
    first_row = rows[0]

    response = client.get("/")
    html = response.get_data(as_text=True)

    assert first_row["lead_id"] in html
    # The rep name (or queue) associated with that lead should also show up
    # somewhere in the rendered row, confirming real data -- not just a
    # stray id -- is on the page.
    if first_row["assigned_rep_name"].strip():
        assert first_row["assigned_rep_name"] in html


def test_no_write_routes_exist(client):
    # POST to the only known route must not succeed -- this enforces that
    # the dashboard is genuinely read-only, not just read-only by convention.
    post_response = client.post("/")
    assert post_response.status_code in (404, 405)

    put_response = client.put("/")
    assert put_response.status_code in (404, 405)

    delete_response = client.delete("/")
    assert delete_response.status_code in (404, 405)

    # No other routes should exist either.
    other_route_response = client.get("/leads")
    assert other_route_response.status_code == 404

    other_post_response = client.post("/anything")
    assert other_post_response.status_code == 404
