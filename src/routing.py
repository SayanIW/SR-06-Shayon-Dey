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
