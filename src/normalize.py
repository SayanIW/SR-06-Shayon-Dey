from datetime import datetime


def normalize_zip(raw: str) -> str | None:
    """
    Normalize a zip code string.

    Rules:
    1. If the string contains '-', truncate at the dash (drop ZIP+4 suffix)
    2. If the result is exactly 4 digits, left-pad with '0' to make 5 digits
    3. If the result is a clean 5-digit numeric string, return it
    4. Otherwise return None (invalid)

    Args:
        raw: A raw zip code string that may be in various formats

    Returns:
        A normalized 5-digit zip code string, or None if invalid
    """
    # Handle empty string
    if not raw:
        return None

    # Truncate at dash if present
    if "-" in raw:
        raw = raw.split("-")[0]

    # Strip whitespace
    raw = raw.strip()

    # If it's exactly 4 digits, left-pad with '0'
    if len(raw) == 4 and raw.isdigit():
        return "0" + raw

    # If it's 5 digits and numeric, return as-is
    if len(raw) == 5 and raw.isdigit():
        return raw

    # Otherwise invalid
    return None


def parse_received_at(raw: str) -> datetime:
    """
    Parse a received_at timestamp from either ISO 8601 or US format.

    Supported formats:
    - ISO 8601: "2026-10-12T06:51:00Z"
    - US format: "10/22/2026 10:48 AM" (12-hour clock with AM/PM)

    Args:
        raw: A timestamp string in one of the supported formats

    Returns:
        A timezone-naive datetime object in UTC

    Raises:
        ValueError: If the format cannot be parsed
    """
    raw = raw.strip()

    # Try ISO 8601 format first
    if "T" in raw and "Z" in raw:
        try:
            return datetime.fromisoformat(raw.replace("Z", "+00:00")).replace(tzinfo=None)
        except ValueError:
            pass

    # Try US format: "MM/DD/YYYY HH:MM AM/PM"
    # Also handle format without space: "MM/DD/YYYYHH:MM AM/PM"
    if "/" in raw:
        try:
            # Try with space first
            return datetime.strptime(raw, "%m/%d/%Y %I:%M %p")
        except ValueError:
            pass

    # If nothing worked, raise an error
    raise ValueError(f"Cannot parse timestamp: {raw}")
