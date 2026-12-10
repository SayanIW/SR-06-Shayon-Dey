import unittest
import json
from pathlib import Path
from src.routing import eligible_reps, reps_for_territory, zip_prefix


class TestEligibleReps(unittest.TestCase):
    def test_eligible_reps_excludes_on_leave(self):
        """eligible_reps should return only reps where on_leave is False."""
        fake_reps = [
            {"id": "R1", "name": "Alice", "territories": ["001"], "capacity": 5, "on_leave": False},
            {"id": "R2", "name": "Bob", "territories": ["002"], "capacity": 3, "on_leave": True},
            {"id": "R3", "name": "Charlie", "territories": ["003"], "capacity": 2, "on_leave": False},
        ]
        result = eligible_reps(fake_reps)
        assert len(result) == 2
        assert result[0]["id"] == "R1"
        assert result[1]["id"] == "R3"
        # Verify Bob (on_leave=True) is not included
        assert not any(rep["id"] == "R2" for rep in result)


class TestTerritoryLookup(unittest.TestCase):
    def test_territory_lookup_matches_zip_prefix(self):
        """reps_for_territory should return reps covering the given prefix."""
        fake_reps = [
            {"id": "R1", "name": "Alice", "territories": ["021", "100"], "capacity": 5, "on_leave": False},
            {"id": "R2", "name": "Bob", "territories": ["021"], "capacity": 3, "on_leave": False},
            {"id": "R3", "name": "Charlie", "territories": ["030"], "capacity": 2, "on_leave": False},
        ]
        result = reps_for_territory(fake_reps, "021")
        assert len(result) == 2
        assert result[0]["id"] == "R1"
        assert result[1]["id"] == "R2"
        # Verify Charlie (covering 030) is not included
        assert not any(rep["id"] == "R3" for rep in result)

    def test_territory_lookup_real_data_sanity(self):
        """Verify that zip-prefix 607 returns at least one eligible rep from real data."""
        # Load real reps.json
        reps_path = Path(__file__).parent.parent / "starter" / "reps.json"
        with open(reps_path) as f:
            data = json.load(f)

        reps = data["reps"]
        eligible = eligible_reps(reps)
        result = reps_for_territory(eligible, "607")

        # Should have at least one eligible rep covering 607
        assert len(result) > 0
        # Verify all results cover territory 607
        for rep in result:
            assert "607" in rep["territories"]
            assert rep["on_leave"] is False


class TestZipPrefix(unittest.TestCase):
    def test_zip_prefix_extracts_first_three_digits(self):
        """zip_prefix should return the first 3 characters of a normalized zip."""
        assert zip_prefix("60788") == "607"
        assert zip_prefix("10495") == "104"
        assert zip_prefix("02043") == "020"
