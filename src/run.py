import csv
import json
from pathlib import Path

from src.assign import assign_lead
from src.normalize import parse_received_at
from src.routing import WeightedRoundRobin

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LEADS_CSV = PROJECT_ROOT / "starter" / "leads_sample.csv"
REPS_JSON = PROJECT_ROOT / "starter" / "reps.json"
OUTPUT_CSV = PROJECT_ROOT / "delivery" / "output" / "assignment_log.csv"

LOG_FIELDS = [
    "lead_id",
    "assigned_rep_id",
    "assigned_rep_name",
    "queue",
    "reason",
    "processed_at",
]


def load_leads(path: Path) -> list[dict]:
    with open(path, newline="") as f:
        reader = csv.DictReader(f)
        return list(reader)


def load_reps_and_accounts(path: Path) -> tuple[list[dict], list[dict]]:
    with open(path) as f:
        data = json.load(f)
    return data["reps"], data["accounts"]


def run_batch(leads: list[dict], reps: list[dict], accounts: list[dict]) -> list[dict]:
    """
    Process leads in chronological order (R-9) through one shared
    WeightedRoundRobin instance, so round-robin state persists across the
    whole run.
    """
    sorted_leads = sorted(leads, key=lambda lead: parse_received_at(lead["received_at"]))

    round_robin = WeightedRoundRobin()
    results = []
    for lead in sorted_leads:
        results.append(assign_lead(lead, reps, accounts, round_robin))
    return results


def write_log(results: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=LOG_FIELDS)
        writer.writeheader()
        for row in results:
            writer.writerow(row)


def main() -> None:
    leads = load_leads(LEADS_CSV)
    reps, accounts = load_reps_and_accounts(REPS_JSON)
    results = run_batch(leads, reps, accounts)
    write_log(results, OUTPUT_CSV)
    print(f"Wrote {len(results)} rows to {OUTPUT_CSV}")


if __name__ == "__main__":
    main()
