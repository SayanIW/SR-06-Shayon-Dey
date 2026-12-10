# Understanding (play-back to the client)

## In your words: what the client asked for

Summit Ridge Insurance Brokers gets leads from three channels — website, partner referrals, events. Today a coordinator assigns them by hand and some wait a day. They want every lead automatically assigned to a sales rep, distributed fairly across reps, delivered fast, with managers able to see where each lead went and why.

## What was unclear, what we asked, what they answered

| # | Unclear | We asked | Client answered |
|---|---|---|---|
| 1 | What does a rep's "capacity" number control? | Does it cap how many leads a rep can be working at once, or is it a daily/weekly quota? (Total capacity across all reps is far below the lead volume, so it can't be a lifetime cap.) | Neither — it's each rep's **relative share** for round-robin. A rep with capacity 4 gets ~2x the leads of a rep with capacity 2, in the same territory. Not a workload cap. |
| 2 | 166 "named accounts" (company domain → owner rep) appear in the data but aren't mentioned in the brief. | If a lead's email domain matches an existing account, does it go to that account's owner, even outside their normal territory? | **Yes.** Relationship matters more than the map — named-account match overrides territory and round-robin entirely. |
| 3 | 14 sample leads fall outside every rep's assigned territory. | What happens when no rep covers a lead's territory? | Route to the **sales manager's unassigned queue**, logged with reason **"out of territory."** Never guess a nearest rep. |
| 4 | Some named-account owners are on leave, and 7 accounts point to rep IDs that don't exist in the roster (24 sample leads affected). | What should happen if the named-account owner can't actually take the lead? | **Fall back to normal territory round-robin**, as if there were no account match. Log the reason as "account owner was unavailable" so managers can see why it skipped the named account. |
| 5 | Full-plan play-back sent for sign-off before building, including the proposed manager-visibility format: *"Every assignment is written to a log that managers can check any time — a report, not a live dashboard, given today's timeframe."* | Does our overall plan (summarised in plain terms) match what you want? | Mostly yes, with two corrections: (a) the round-robin share is fixed by capacity, not current workload — we had mis-stated this; (b) "account record is unclear" is **not** the same as "owner unavailable" — don't extend the fallback rule to cover it without asking separately. On the report-vs-dashboard point specifically, unopposed and confirmed directly: **"A report from the sample file is fine for today; that is a preference, not a rule."** |
| 6 | 6 account domains are listed twice, each with a different owner rep — can't tell which is current. | What should happen to a lead from one of those companies? | Their CRM export is chronological, oldest-first — **the later-listed entry is the current owner.** Route there under the normal named-account rule; if that rep is on leave or missing, the already-agreed fallback applies. |

## What we assume, labelled ASSUMPTION

- **ASSUMPTION:** Leads are processed in chronological order (by `received_at`) before assignment, so the round-robin distribution is deterministic. The brief never states a processing order; this is an implementation necessity, not a business-policy choice, so we did not spend a client question on it.
- **ASSUMPTION:** A lead with an unparseable zip code (doesn't match the two known malformed patterns) routes to the same unassigned queue as "out of territory," with reason "invalid zip format -- needs manual review." This path has zero occurrences in the sample data; it's a safety net, not a modelled business rule.
