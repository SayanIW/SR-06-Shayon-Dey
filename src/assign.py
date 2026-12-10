from src.normalize import normalize_zip, parse_received_at
from src.routing import (
    eligible_reps,
    reps_for_territory,
    resolve_named_account,
    resolve_unassigned_reason,
    zip_prefix,
    WeightedRoundRobin,
)


def assign_lead(
    lead: dict,
    reps: list[dict],
    accounts: list[dict],
    round_robin: WeightedRoundRobin,
) -> dict:
    """
    Decide the assignment outcome for a single lead.

    Pure with respect to its explicit inputs: the only carried-forward
    state is whatever is already inside `round_robin` (R-11). No globals,
    no file I/O.

    Order of operations (must not be reordered -- see delivery/plan/PLAN.md
    and REQUIREMENTS.md R-1/R-10/R-11):
      1. Normalize the zip.
      2. Index reps by id.
      3. Extract the email domain.
      4. Named-account resolution -- an "assigned" outcome short-circuits
         everything else; a "fallback" outcome carries a note forward.
      5. Compute the zip prefix (territory key).
      6. Compute eligible reps covering that territory.
      7. Decide whether the lead must be queued instead of routed.
      8. If not queued, round-robin within the territory.
      9. Build the result row.
    """
    normalized_zip = normalize_zip(lead["zip"])

    reps_by_id = {rep["id"]: rep for rep in reps}

    # A malformed email (no "@") can't match any real account domain, so it
    # falls straight through to "no_match" below -- same "don't guess, don't
    # crash" philosophy as normalize_zip's handling of an unparseable zip.
    email = lead["email"]
    email_domain = email.split("@", 1)[1] if "@" in email else ""

    outcome, payload = resolve_named_account(email_domain, accounts, reps_by_id)

    if outcome == "assigned":
        rep = payload
        return {
            "lead_id": lead["lead_id"],
            "assigned_rep_id": rep["id"],
            "assigned_rep_name": rep["name"],
            "queue": None,
            "reason": f"named account match: {email_domain} -> {rep['name']}",
            "processed_at": parse_received_at(lead["received_at"]).isoformat(),
        }

    fallback_note = payload if outcome == "fallback" else None

    prefix = zip_prefix(normalized_zip) if normalized_zip is not None else None

    eligible = eligible_reps(reps)
    eligible_for_territory = (
        reps_for_territory(eligible, prefix) if prefix is not None else []
    )

    unassigned_reason = resolve_unassigned_reason(normalized_zip, eligible_for_territory)

    if unassigned_reason is not None:
        reason = (
            f"{fallback_note}; {unassigned_reason}"
            if fallback_note is not None
            else unassigned_reason
        )
        return {
            "lead_id": lead["lead_id"],
            "assigned_rep_id": None,
            "assigned_rep_name": None,
            "queue": "sales_manager_unassigned",
            "reason": reason,
            "processed_at": parse_received_at(lead["received_at"]).isoformat(),
        }

    picked = round_robin.pick(prefix, eligible_for_territory)

    base_reason = "territory match, round-robin share"
    reason = (
        f"{fallback_note}; {base_reason}" if fallback_note is not None else base_reason
    )

    return {
        "lead_id": lead["lead_id"],
        "assigned_rep_id": picked["id"],
        "assigned_rep_name": picked["name"],
        "queue": None,
        "reason": reason,
        "processed_at": parse_received_at(lead["received_at"]).isoformat(),
    }
