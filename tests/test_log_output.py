import unittest

from src.assign import assign_lead
from src.routing import WeightedRoundRobin

FAKE_REPS = [
    {"id": "R1", "name": "Alice", "territories": ["021", "100"], "capacity": 3, "on_leave": False},
    {"id": "R2", "name": "Bob", "territories": ["021"], "capacity": 1, "on_leave": False},
    {"id": "R3", "name": "Carla", "territories": ["030"], "capacity": 2, "on_leave": True},
]

FAKE_ACCOUNTS = [
    {"domain": "namedaccount.example", "owner": "R1"},
    {"domain": "onleaveowner.example", "owner": "R3"},
    {"domain": "danglingowner.example", "owner": "R999"},
]

FAKE_LEADS = [
    {
        "lead_id": "LD-1",
        "received_at": "2026-10-12T06:51:00Z",
        "name": "Lead One",
        "email": "person@namedaccount.example",
        "zip": "02101",
        "source": "website",
    },
    {
        "lead_id": "LD-2",
        "received_at": "2026-10-12T07:00:00Z",
        "name": "Lead Two",
        "email": "person@otherdomain.example",
        "zip": "02101",
        "source": "website",
    },
    {
        "lead_id": "LD-3",
        "received_at": "2026-10-12T07:15:00Z",
        "name": "Lead Three",
        "email": "person@onleaveowner.example",
        "zip": "02101",
        "source": "website",
    },
    {
        "lead_id": "LD-4",
        "received_at": "2026-10-12T07:30:00Z",
        "name": "Lead Four",
        "email": "person@otherdomain.example",
        "zip": "99999",
        "source": "website",
    },
    {
        "lead_id": "LD-5",
        "received_at": "2026-10-12T07:45:00Z",
        "name": "Lead Five",
        "email": "person@otherdomain.example",
        "zip": "not-a-zip",
        "source": "website",
    },
]

REQUIRED_FIELDS = {
    "lead_id",
    "assigned_rep_id",
    "assigned_rep_name",
    "queue",
    "reason",
    "processed_at",
}


class TestEveryLeadHasExactlyOneLogRow(unittest.TestCase):
    def test_every_lead_has_exactly_one_log_row(self):
        """Running assign_lead over a handful of fixture leads produces
        exactly one result per lead, each with a non-empty reason."""
        round_robin = WeightedRoundRobin()
        results = [assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, round_robin) for lead in FAKE_LEADS]

        assert len(results) == len(FAKE_LEADS)

        result_lead_ids = [r["lead_id"] for r in results]
        assert result_lead_ids == [lead["lead_id"] for lead in FAKE_LEADS]
        assert len(set(result_lead_ids)) == len(FAKE_LEADS)

        for result in results:
            assert isinstance(result["reason"], str)
            assert result["reason"] != ""


class TestLogContainsRequiredFields(unittest.TestCase):
    def test_log_contains_required_fields(self):
        """Every result dict has all 6 required keys."""
        round_robin = WeightedRoundRobin()
        results = [assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, round_robin) for lead in FAKE_LEADS]

        for result in results:
            assert set(result.keys()) == REQUIRED_FIELDS


class TestAssignLeadIsPureAndCallableIndividually(unittest.TestCase):
    def test_assign_lead_is_pure_and_callable_individually(self):
        """No hidden global state: running the same fixture leads through a
        shared round-robin in a loop produces the exact same results as
        running them one at a time against a fresh round-robin that is fed
        the identical prior sequence of picks first."""
        shared_rr = WeightedRoundRobin()
        loop_results = [assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, shared_rr) for lead in FAKE_LEADS]

        # Rebuild a fresh round-robin and call assign_lead individually,
        # one call per lead -- same inputs, same order, nothing shared
        # except the explicit round_robin argument.
        individual_rr = WeightedRoundRobin()
        individual_results = []
        for lead in FAKE_LEADS:
            individual_results.append(assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, individual_rr))

        assert loop_results == individual_results

        # Calling assign_lead twice with truly identical inputs (including
        # an identical round_robin internal state) must give an identical
        # answer -- verify via two independent round-robins primed with the
        # same prior history.
        rr_a = WeightedRoundRobin()
        for lead in FAKE_LEADS[:-1]:
            assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, rr_a)
        result_a = assign_lead(FAKE_LEADS[-1], FAKE_REPS, FAKE_ACCOUNTS, rr_a)

        rr_b = WeightedRoundRobin()
        for lead in FAKE_LEADS[:-1]:
            assign_lead(lead, FAKE_REPS, FAKE_ACCOUNTS, rr_b)
        result_b = assign_lead(FAKE_LEADS[-1], FAKE_REPS, FAKE_ACCOUNTS, rr_b)

        assert result_a == result_b


if __name__ == "__main__":
    unittest.main()
