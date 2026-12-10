# Qualify

**Is this doable in the time? What would you cut?**
Yes, within the 4-hour Lite-tier window. Full routing logic (named-account priority, territory + weighted round-robin, unassigned-queue fallback for out-of-territory or bad data) and a readable assignment log satisfy all three acceptance criteria using the provided sample data.

If time runs short, in this order:
1. Drop any polish on the assignment log's format (plain CSV/table is enough — the brief's own words say "log," not dashboard).
2. Drop handling for the zero-occurrence edge cases (dead territory, unparseable zip) — keep the safety-net code simple rather than fully tested.
3. Never drop: named-account priority, the fairness algorithm, or the out-of-territory/unavailable-owner fallbacks — these are the acceptance criteria themselves.

**What must you know before you commit? (asked, in order sent)**
1. What does a rep's "capacity" number actually control — a cap, or a quota, or something else?
2. Does a named-account match override territory-based routing?
3. What happens when no rep covers a lead's territory?
4. What happens when a named-account owner is on leave or no longer exists in the rep list?
5. Does our overall plan (plain-language play-back) match what the client wants?
6. What happens when an account is listed twice with two different owners?

All six were answered precisely — see `sales/UNDERSTANDING.md` for the answers and `delivery/DECISION-LOG.md` for what we decided ourselves versus what the client decided.
