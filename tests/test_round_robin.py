import unittest
from collections import Counter
from src.routing import WeightedRoundRobin


FAKE_REPS = [
    {"id": "RA", "name": "Rep A", "territories": ["999"], "capacity": 4, "on_leave": False},
    {"id": "RB", "name": "Rep B", "territories": ["999"], "capacity": 2, "on_leave": False},
    {"id": "RC", "name": "Rep C", "territories": ["999"], "capacity": 1, "on_leave": False},
]


class TestWeightedRoundRobin(unittest.TestCase):
    def test_weighted_round_robin_distribution_ratio(self):
        """Over many picks, the distribution should approximate the capacity
        ratio (4:2:1), within a reasonable tolerance."""
        selector = WeightedRoundRobin()
        n_picks = 700  # divisible by 4 + 2 + 1 = 7
        counts = Counter()
        for _ in range(n_picks):
            picked = selector.pick("999", FAKE_REPS)
            counts[picked["id"]] += 1

        total_capacity = 4 + 2 + 1
        expected = {
            "RA": n_picks * 4 / total_capacity,
            "RB": n_picks * 2 / total_capacity,
            "RC": n_picks * 1 / total_capacity,
        }

        for rep_id, expected_count in expected.items():
            tolerance = expected_count * 0.10
            assert abs(counts[rep_id] - expected_count) <= tolerance, (
                f"{rep_id}: expected ~{expected_count}, got {counts[rep_id]}"
            )

    def test_round_robin_interleaves_not_clumps(self):
        """Picks must interleave: within any contiguous window of 7 consecutive
        picks, all three reps should appear at least once. A naive
        'highest-capacity-first, every time' implementation would clump all
        of Rep A's picks before ever picking Rep B or Rep C, and would fail
        this check."""
        selector = WeightedRoundRobin()
        n_picks = 700
        sequence = [selector.pick("999", FAKE_REPS)["id"] for _ in range(n_picks)]

        window_size = 7
        for start in range(0, n_picks - window_size + 1):
            window = sequence[start:start + window_size]
            distinct = set(window)
            assert distinct == {"RA", "RB", "RC"}, (
                f"window starting at {start} missing a rep: {window}"
            )

    def test_round_robin_is_deterministic(self):
        """The same sequence of calls must always produce the same sequence
        of picks."""
        selector_1 = WeightedRoundRobin()
        sequence_1 = [selector_1.pick("999", FAKE_REPS)["id"] for _ in range(50)]

        selector_2 = WeightedRoundRobin()
        sequence_2 = [selector_2.pick("999", FAKE_REPS)["id"] for _ in range(50)]

        assert sequence_1 == sequence_2

    def test_round_robin_scoped_per_territory(self):
        """State for one territory must not affect picks in another territory."""
        selector = WeightedRoundRobin()
        other_reps = [
            {"id": "RX", "name": "Rep X", "territories": ["100"], "capacity": 1, "on_leave": False},
            {"id": "RY", "name": "Rep Y", "territories": ["100"], "capacity": 1, "on_leave": False},
        ]

        # Drive territory "999" state forward.
        for _ in range(10):
            selector.pick("999", FAKE_REPS)

        # Territory "100" should still start fresh (first pick goes to the
        # first rep in list order, since both start at current_weight 0).
        first_pick = selector.pick("100", other_reps)
        assert first_pick["id"] == "RX"


if __name__ == "__main__":
    unittest.main()
