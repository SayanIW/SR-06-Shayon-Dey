import unittest
import json
from pathlib import Path
from src.routing import resolve_named_account


class TestResolveNamedAccount(unittest.TestCase):
    def test_named_account_match_assigns_to_owner(self):
        """A domain with exactly one entry, owner exists and not on leave -> assigned."""
        accounts = [{"domain": "acme.example", "owner": "R1"}]
        reps_by_id = {
            "R1": {"id": "R1", "name": "Alice", "territories": ["021"], "capacity": 3, "on_leave": False},
        }
        outcome, payload = resolve_named_account("acme.example", accounts, reps_by_id)
        assert outcome == "assigned"
        assert payload == reps_by_id["R1"]

    def test_no_account_match_returns_no_match(self):
        """A domain not present in the accounts list at all -> no_match."""
        accounts = [{"domain": "acme.example", "owner": "R1"}]
        reps_by_id = {
            "R1": {"id": "R1", "name": "Alice", "territories": ["021"], "capacity": 3, "on_leave": False},
        }
        outcome, payload = resolve_named_account("unrelated.example", accounts, reps_by_id)
        assert outcome == "no_match"
        assert payload is None

    def test_duplicate_account_domain_uses_later_entry(self):
        """Same domain listed twice with different owners -> later entry wins."""
        accounts = [
            {"domain": "dupe.example", "owner": "R1"},
            {"domain": "dupe.example", "owner": "R2"},
        ]
        reps_by_id = {
            "R1": {"id": "R1", "name": "Alice", "territories": ["021"], "capacity": 3, "on_leave": False},
            "R2": {"id": "R2", "name": "Bob", "territories": ["030"], "capacity": 2, "on_leave": False},
        }
        outcome, payload = resolve_named_account("dupe.example", accounts, reps_by_id)
        assert outcome == "assigned"
        assert payload == reps_by_id["R2"]
        assert payload["id"] != "R1"

    def test_account_owner_on_leave_falls_back(self):
        """Owner exists but on_leave is True -> fallback with the exact note."""
        accounts = [{"domain": "acme.example", "owner": "R1"}]
        reps_by_id = {
            "R1": {"id": "R1", "name": "Alice", "territories": ["021"], "capacity": 3, "on_leave": True},
        }
        outcome, payload = resolve_named_account("acme.example", accounts, reps_by_id)
        assert outcome == "fallback"
        assert payload == "account owner was unavailable"

    def test_account_owner_missing_from_roster_falls_back(self):
        """Owner ID not present in reps_by_id at all -> fallback with the exact note."""
        accounts = [{"domain": "acme.example", "owner": "R999"}]
        reps_by_id = {
            "R1": {"id": "R1", "name": "Alice", "territories": ["021"], "capacity": 3, "on_leave": False},
        }
        outcome, payload = resolve_named_account("acme.example", accounts, reps_by_id)
        assert outcome == "fallback"
        assert payload == "account owner was unavailable"

    def test_real_data_dangling_owner_sanity(self):
        """Real reps.json has 7 accounts whose owner isn't in the roster -- must
        resolve to fallback, not crash."""
        reps_path = Path(__file__).parent.parent / "starter" / "reps.json"
        with open(reps_path) as f:
            data = json.load(f)

        accounts = data["accounts"]
        reps_by_id = {rep["id"]: rep for rep in data["reps"]}

        dangling = [a for a in accounts if a["owner"] not in reps_by_id]
        assert len(dangling) == 7

        target = dangling[0]
        outcome, payload = resolve_named_account(target["domain"], accounts, reps_by_id)
        assert outcome == "fallback"
        assert payload == "account owner was unavailable"


if __name__ == "__main__":
    unittest.main()
