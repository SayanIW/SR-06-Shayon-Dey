# Decomposition

| # | Piece | Depends on | Test that proves it | Est. minutes |
|---|---|---|---|---|
| 1 | Normalize lead data: zip (pad/truncate known patterns, flag anything else) and date (parse ISO + US formats to one canonical timestamp) | — | Each known-bad zip pattern normalizes correctly; an unrecognized pattern is flagged, not guessed; both date formats parse to the same sortable value | 10 |
| 2 | Eligibility + territory lookup: filter reps by `on_leave`, match by zip-prefix | 1 | A lead's territory resolves to the correct set of eligible (not-on-leave) reps covering it | 10 |
| 3 | Named-account resolution: domain match, later-listed entry wins on duplicates, fall back with "account owner was unavailable" if owner is on leave or missing | 2 | Account match assigns correctly; duplicate domain picks the later entry; unavailable owner falls through to territory routing with the right reason | 15 |
| 4 | Weighted round-robin within a territory, by rep capacity | 2 | Over many leads in one territory, assignment ratio approximates each eligible rep's capacity share | 15 |
| 5 | Unassigned-queue fallback: no eligible rep for the territory, or an unrecognized zip | 1, 2 | A lead with no territory coverage queues with reason "out of territory"; an unparseable zip queues with reason "invalid zip format" | 10 |
| 6 | Assignment log output | 3, 4, 5 | Every processed lead has exactly one log row: lead ID, assigned rep or queue, reason, timestamp | 10 |
| 7 | End-to-end run against `leads_sample.csv`, checked against all three acceptance criteria | 1–6 | Every sample lead has a recorded reason; the log is human-readable; distribution matches the agreed fairness rule | 15 |

Total: ~85 minutes, matching the Build phase's time budget.
