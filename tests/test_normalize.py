import unittest
from datetime import datetime
from src.normalize import normalize_zip, parse_received_at


class TestNormalizeZip(unittest.TestCase):
    def test_normalize_zip_pads_4digit(self):
        """4-digit zips should be left-padded with zero to become 5 digits."""
        assert normalize_zip("8416") == "08416"

    def test_normalize_zip_truncates_zip_plus_4(self):
        """ZIP+4 format should be truncated at the dash."""
        assert normalize_zip("11625-8316") == "11625"

    def test_normalize_zip_already_valid(self):
        """5-digit zips should pass through unchanged."""
        assert normalize_zip("60788") == "60788"

    def test_normalize_zip_flags_invalid(self):
        """Non-numeric or wrong-length zips should return None."""
        assert normalize_zip("ABCDE") is None
        assert normalize_zip("123") is None
        assert normalize_zip("123456") is None
        assert normalize_zip("") is None


class TestParseReceivedAt(unittest.TestCase):
    def test_parse_date_handles_iso_format(self):
        """ISO 8601 format should parse without error."""
        result = parse_received_at("2026-10-12T06:51:00Z")
        assert isinstance(result, datetime)
        assert result.year == 2026
        assert result.month == 10
        assert result.day == 12
        assert result.hour == 6
        assert result.minute == 51

    def test_parse_date_handles_us_format(self):
        """US format (MM/DD/YYYY HH:MM AM/PM) should parse without error."""
        result = parse_received_at("10/22/2026 10:48 AM")
        assert isinstance(result, datetime)
        assert result.year == 2026
        assert result.month == 10
        assert result.day == 22
        assert result.hour == 10
        assert result.minute == 48

    def test_both_date_formats_sort_correctly(self):
        """Timestamps from both formats should sort chronologically correctly."""
        # ISO format: 2026-10-12 06:51 UTC
        iso_time = parse_received_at("2026-10-12T06:51:00Z")
        # US format: 10/22/2026 10:48 AM (October 22 is later than October 12)
        us_time = parse_received_at("10/22/2026 10:48 AM")

        # October 22 should be after October 12
        assert iso_time < us_time
