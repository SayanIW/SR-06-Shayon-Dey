import unittest
from pathlib import Path

from src.run import load_leads, load_reps_and_accounts, run_batch

LEADS_PATH = Path(__file__).parent.parent / "starter" / "leads_sample.csv"
REPS_PATH = Path(__file__).parent.parent / "starter" / "reps.json"


class TestEndToEndFullSampleAcceptance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        leads = load_leads(LEADS_PATH)
        reps, accounts = load_reps_and_accounts(REPS_PATH)
        cls.leads = leads
        cls.results = run_batch(leads, reps, accounts)

    def test_every_lead_has_exactly_one_result_with_non_empty_reason(self):
        assert len(self.results) == len(self.leads) == 1790

        result_lead_ids = [r["lead_id"] for r in self.results]
        assert len(set(result_lead_ids)) == 1790

        for result in self.results:
            assert isinstance(result["reason"], str)
            assert result["reason"] != ""

    def test_at_least_one_lead_queued_out_of_territory(self):
        out_of_territory = [
            r for r in self.results
            if r["queue"] == "sales_manager_unassigned" and "out of territory" in r["reason"]
        ]
        assert len(out_of_territory) >= 1

    def test_at_least_one_named_account_match(self):
        named_matches = [r for r in self.results if "named account match" in r["reason"]]
        assert len(named_matches) >= 1

    def test_at_least_one_account_owner_unavailable(self):
        unavailable = [r for r in self.results if "account owner was unavailable" in r["reason"]]
        assert len(unavailable) >= 1


if __name__ == "__main__":
    unittest.main()
