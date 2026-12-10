# Tests first

| Test | Requirement | Written before code (Y/N) | Passing |
|---|---|---|---|
| `test_normalize_zip_pads_4digit` | R-8 | Y | Pending |
| `test_normalize_zip_truncates_zip_plus_4` | R-8 | Y | Pending |
| `test_normalize_zip_flags_invalid` | R-8 | Y | Pending |
| `test_parse_date_handles_iso_format` | R-9 | Y | Pending |
| `test_parse_date_handles_us_format` | R-9 | Y | Pending |
| `test_leads_processed_in_chronological_order` | R-9 | Y | Pending |
| `test_eligible_reps_excludes_on_leave` | R-5 | Y | Pending |
| `test_territory_lookup_matches_zip_prefix` | R-6 | Y | Pending |
| `test_named_account_match_assigns_to_owner` | R-2 | Y | Pending |
| `test_duplicate_account_domain_uses_later_entry` | R-3 | Y | Pending |
| `test_account_owner_on_leave_falls_back_to_territory` | R-4 | Y | Pending |
| `test_account_owner_missing_from_roster_falls_back_to_territory` | R-4 | Y | Pending |
| `test_fallback_reason_notes_account_owner_unavailable` | R-4 | Y | Pending |
| `test_weighted_round_robin_distribution_ratio` | R-6 | Y | Pending |
| `test_no_eligible_rep_routes_to_unassigned_queue` | R-7 | Y | Pending |
| `test_invalid_zip_routes_to_unassigned_queue` | R-8 | Y | Pending |
| `test_every_lead_has_exactly_one_log_row` | R-1, R-10 | Y | Pending |
| `test_log_contains_required_fields` | R-10 | Y | Pending |
| `test_assign_lead_is_pure_and_callable_individually` | R-11 | Y | Pending |
| `test_end_to_end_full_sample_acceptance` | R-1 (overall) | Y | Pending |

All 20 written before any implementation code, per the kit's TDD rule. "Passing" updates during Phase 5 (Build) and is re-verified in full during Phase 6 (Check) against the client's actual answers, not just against our own tests.
