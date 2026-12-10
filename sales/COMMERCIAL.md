# Commercial skeleton

**Phase 1 scope (what this sitting delivers)**
Automatic assignment of every lead in the provided sample file, using the agreed algorithm — named-account priority first, then territory-matched weighted round-robin, with an unassigned-queue fallback for out-of-territory leads or bad data — plus a readable assignment log showing rep and reason for every lead.

**Out of scope**
- A live, real-time lead feed (webhook/API) — today's build runs against the provided sample file. The assignment logic itself is written as a pure function, so wiring it to a live feed later doesn't mean rebuilding it.
- A login/auth system, or any action that changes *how* a lead is routed (reassign, resolve, edit, override) — this remains out of scope. See below for the one narrow exception.
- Automatic notifications to reps or managers when a lead is assigned.
- Fixing the underlying data problems at the source (leading-zero zip bug, dangling/duplicate account-owner records) — these get flagged back to the client, not silently patched in our pipeline.

**Not required, built anyway — a deliberate scope addition, not a client requirement**
The client explicitly confirmed a plain report/log satisfies today's delivery ("a preference, not a rule" — see `sales/UNDERSTANDING.md` Q5). On top of that confirmed minimum, we also built a small local web viewer (`src/web.py`) over the same `delivery/output/assignment_log.csv` — styled summary cards, charts, a searchable/sortable table, and one on-demand action that re-runs the already-tested assignment pipeline against the fixed sample data (not a general write/edit capability — see DEC-007). This is a project-management judgment call, made with time remaining in the build window, to give the client a better first impression of the output — **not** something the client asked for or that the acceptance criteria require. It changes nothing about the underlying assignment logic or business rules; the plain CSV log remains the actual required deliverable.

**Risks to the client**
- About 2% of sample leads have malformed zip data; we normalize the two known patterns and flag anything else rather than guess — a small number of edge-case leads could still need manual handling.
- The named-account list isn't kept current by the client's own account ("our account list isn't cleaned up when people leave") — so the override logic is only as good as data the client already told us is imperfect.
- This build is tested against a snapshot, not live traffic — real-world edge cases outside the sample aren't guaranteed to be covered.

**What a Phase 2 would add**
- Real-time, event-driven processing as leads arrive, instead of batch.
- A manager-facing dashboard instead of a static log.
- Automatic rep/manager notifications on assignment.
- Source data-quality fixes (zip formatting, account-list cleanup) rather than defensive normalization downstream.
- Configurable fairness rules, instead of the single hardcoded capacity-weighted round-robin agreed for this phase.

_No prices. Scope and risk only._
