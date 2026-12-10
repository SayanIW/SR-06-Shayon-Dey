import unittest
import json
from pathlib import Path
import csv
from src.routing import resolve_unassigned_reason, eligible_reps, reps_for_territory, zip_prefix
from src.normalize import normalize_zip


class TestResolveUnassignedReasonInvalidZip(unittest.TestCase):
    def test_invalid_zip_routes_to_unassigned_queue(self):
        """
        When normalized_zip is None, should return "invalid zip format -- needs manual review"
        regardless of whether eligible_reps_for_territory is empty or not.
        This tests that the None-zip check takes priority.
        """
        # Test with empty eligible reps list
        result = resolve_unassigned_reason(None, [])
        assert result == "invalid zip format -- needs manual review"

        # Test with non-empty eligible reps list
        fake_reps = [
            {"id": "R1", "name": "Alice", "capacity": 5},
            {"id": "R2", "name": "Bob", "capacity": 3},
        ]
        result = resolve_unassigned_reason(None, fake_reps)
        assert result == "invalid zip format -- needs manual review"


class TestResolveUnassignedReasonNoEligibleRep(unittest.TestCase):
    def test_no_eligible_rep_routes_to_unassigned_queue(self):
        """
        When normalized_zip is valid but eligible_reps_for_territory is empty,
        should return "out of territory".
        """
        result = resolve_unassigned_reason("60788", [])
        assert result == "out of territory"

        # Test with another valid zip
        result = resolve_unassigned_reason("10495", [])
        assert result == "out of territory"


class TestResolveUnassignedReasonValidBoth(unittest.TestCase):
    def test_valid_zip_with_eligible_reps_returns_none(self):
        """
        When both normalized_zip is valid and eligible_reps_for_territory is non-empty,
        should return None (meaning: proceed normally, don't queue).
        """
        fake_reps = [
            {"id": "R1", "name": "Alice", "capacity": 5},
            {"id": "R2", "name": "Bob", "capacity": 3},
        ]
        result = resolve_unassigned_reason("60788", fake_reps)
        assert result is None

        # Test with another valid zip and single rep
        result = resolve_unassigned_reason("10495", [fake_reps[0]])
        assert result is None


class TestResolveUnassignedReasonRealData(unittest.TestCase):
    def test_real_data_uncovered_territory_sanity(self):
        """
        Load real leads_sample.csv and reps.json. Find at least one lead
        whose normalized zip-prefix has zero eligible reps covering it.
        Verify resolve_unassigned_reason correctly returns "out of territory"
        for that lead.
        """
        # Load real data
        leads_path = Path(__file__).parent.parent / "starter" / "leads_sample.csv"
        reps_path = Path(__file__).parent.parent / "starter" / "reps.json"

        with open(reps_path) as f:
            data = json.load(f)
        reps = data["reps"]
        eligible = eligible_reps(reps)

        # Read leads and find at least one with no eligible rep coverage
        found_uncovered = False
        with open(leads_path) as f:
            reader = csv.DictReader(f)
            for row in reader:
                raw_zip = row["zip"]
                normalized = normalize_zip(raw_zip)

                # Only proceed if zip was successfully normalized
                if normalized is not None:
                    prefix = zip_prefix(normalized)
                    reps_for_this_territory = reps_for_territory(eligible, prefix)

                    # If this territory has no eligible reps
                    if len(reps_for_this_territory) == 0:
                        # Verify resolve_unassigned_reason returns "out of territory"
                        result = resolve_unassigned_reason(normalized, reps_for_this_territory)
                        assert result == "out of territory"
                        found_uncovered = True
                        # We found one, we're done
                        break

        # Confirm we actually found at least one uncovered territory in the real data
        assert found_uncovered, "Expected to find at least one lead with no eligible rep coverage in real data"
