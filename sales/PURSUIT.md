# Pursuit

- Trigger: client SOW received.
- Client: Derek Lin, Sales Operations Director, Summit Ridge Insurance Brokers.
- What hurts: a coordinator assigns leads by hand today; some wait a full day. No record of why a lead went to a given rep — no accountability if a manager asks.
- Success looks like: every lead assigned instantly, no human in the loop; distribution feels fair to the rep team; managers can check where a lead went and why, any time, without asking the coordinator.

**Pain points (first)**
- Manual assignment is slow and inconsistent — same coordinator, same day, two similar leads can land differently with no record of the reasoning.
- No visibility for managers — "where did lead X go, and why" has no answer today beyond asking the coordinator directly.
- Existing account relationships (166 named companies) aren't systematically protected — a coordinator might not know company X already has a rep, and hand it to someone else.

**Then constraints**
- 4-hour build window, Lite tier (no multi-week scope).
- Fictional/synthetic data only — nothing from this exercise touches a real customer.
- Must plan before code; every rule traced to the brief or a client answer, not invented.

**Then who else solves this**
- Generic CRM lead-routing (Salesforce Lead Assignment Rules, HubSpot routing) — would work, but is a platform migration, not a point fix.
- Insurance-vertical agency management systems (e.g. Applied Epic–style tools) with built-in distribution — overkill for a single workflow problem.
- Status quo (keep the human coordinator) — the actual competitor here, since it's free and already running; our pitch has to beat "just hire another coordinator," not another vendor.
