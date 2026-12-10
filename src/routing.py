def eligible_reps(reps: list[dict]) -> list[dict]:
    """
    Filter reps to return only those who are not on leave.

    Args:
        reps: A list of rep dictionaries from the reps.json data

    Returns:
        A list of reps where on_leave is False
    """
    return [rep for rep in reps if rep.get("on_leave") is False]


def reps_for_territory(reps: list[dict], zip_prefix: str) -> list[dict]:
    """
    Find reps that cover a given 3-digit zip prefix.

    Args:
        reps: A list of rep dictionaries (typically already filtered by eligible_reps)
        zip_prefix: A 3-digit zero-padded string like "021" or "607"

    Returns:
        A list of reps whose territories list contains the given prefix
    """
    return [rep for rep in reps if zip_prefix in rep.get("territories", [])]


def zip_prefix(normalized_zip: str) -> str:
    """
    Extract the 3-digit prefix from a normalized 5-digit zip code.

    Args:
        normalized_zip: A 5-digit zip code string (already normalized)

    Returns:
        The first 3 characters of the zip code
    """
    return normalized_zip[:3]


def resolve_named_account(
    email_domain: str, accounts: list[dict], reps_by_id: dict[str, dict]
) -> tuple[str, dict | str | None]:
    """
    Resolve a lead's email domain against the named-accounts list.

    Implements the client's exact rule (UNDERSTANDING.md Q2, Q4, Q6):
      1. Find all account entries matching email_domain.
      2. If none, there's no account involvement at all.
      3. If one or more, the LAST one in list order is the current owner
         (the CRM export is chronological, oldest-first).
      4. If that owner exists in the roster and is not on leave, assign
         directly to them. Otherwise, fall through to territory routing
         with a note that the account owner was unavailable.

    Args:
        email_domain: The domain portion of the lead's email address.
        accounts: The raw list from reps.json["accounts"], each entry
            shaped like {"domain": ..., "owner": rep_id}.
        reps_by_id: A mapping of rep id -> rep dict.

    Returns:
        A tuple of (outcome, payload):
          - ("no_match", None): no account entry matches this domain.
          - ("assigned", rep_dict): the matching account's owner should be
            assigned directly, bypassing territory/round-robin.
          - ("fallback", "account owner was unavailable"): a match was
            found, but the owner is on leave or missing from the roster;
            caller should fall through to territory routing and record
            this exact note.
    """
    matches = [a for a in accounts if a.get("domain") == email_domain]
    if not matches:
        return ("no_match", None)

    current_entry = matches[-1]
    owner_id = current_entry.get("owner")
    owner = reps_by_id.get(owner_id)

    if owner is not None and owner.get("on_leave") is False:
        return ("assigned", owner)

    return ("fallback", "account owner was unavailable")


def resolve_unassigned_reason(normalized_zip: str | None, eligible_reps_for_territory: list[dict]) -> str | None:
    """
    Determines whether a lead must be queued instead of assigned via
    territory routing, and why.

    Returns:
      - "invalid zip format -- needs manual review" if normalized_zip is None
        (the zip didn't match any known valid/fixable pattern during
        normalization in src/normalize.py)
      - "out of territory" if normalized_zip is valid but
        eligible_reps_for_territory is empty (no eligible rep covers this
        territory -- either nobody is assigned to it, or everyone who is
        happens to be on leave)
      - None if territory routing CAN proceed normally (zip is valid AND
        at least one eligible rep covers the territory) -- caller should
        NOT queue in this case, proceed to round-robin assignment instead
    """
    # Check normalized_zip first (priority order per requirements)
    if normalized_zip is None:
        return "invalid zip format -- needs manual review"

    # Then check if there are any eligible reps for this territory
    if not eligible_reps_for_territory:
        return "out of territory"

    # Territory routing can proceed
    return None


class WeightedRoundRobin:
    """
    Stateful smooth-weighted-round-robin selector, scoped per territory.

    The client's rule (UNDERSTANDING.md Q1/Q5): round-robin within a
    territory, weighted by each rep's fixed capacity -- not current
    workload. A rep with capacity 4 should get about twice as many leads
    as a rep with capacity 2 in the same territory, however many leads
    come in, and the picks must interleave rather than clump.

    Implements the "smooth weighted round-robin" algorithm (as used by
    nginx): each rep tracks a running current_weight, starting at 0. On
    each pick, every eligible rep's capacity is added to their
    current_weight, the rep with the highest current_weight is chosen,
    and the sum of all eligible reps' capacities is subtracted from the
    picked rep's current_weight.
    """

    def __init__(self):
        # territory -> {rep_id: current_weight}
        self._current_weights: dict[str, dict[str, int]] = {}

    def pick(self, territory: str, eligible_reps: list[dict]) -> dict:
        """
        Pick one rep from eligible_reps (all covering `territory`) for the
        next lead in that territory, weighted by each rep's capacity.

        Args:
            territory: The territory key this pick is scoped to. State is
                tracked independently per territory.
            eligible_reps: The reps covering this territory, each with an
                "id" and a "capacity".

        Returns:
            The chosen rep dict (the same dict instance passed in).
        """
        weights = self._current_weights.setdefault(territory, {})

        total_capacity = 0
        for rep in eligible_reps:
            rep_id = rep["id"]
            weights.setdefault(rep_id, 0)
            weights[rep_id] += rep.get("capacity", 0)
            total_capacity += rep.get("capacity", 0)

        picked = max(eligible_reps, key=lambda rep: weights[rep["id"]])
        weights[picked["id"]] -= total_capacity
        return picked
