---
name: pm-planning
description: Use when planning approved REQs into epics and stories. Every story gets an F-ID and acceptance criteria - no criteria, no sprint entry.
---
# PM planning (REQ → EPIC → STORY)

## Steps
1. Group approved REQs into epics (E-##).
2. Cut stories with permanent F-IDs. Every story: `F-### · feature · REQ refs · acceptance criteria (testable, given/when/then or checklist) · planned T-IDs`.
3. Add the matrix row at planning time (`f_id,feature,req_refs,epic_ref,...` — status `planned`). A feature without a row does not exist.
4. **No story enters a sprint without acceptance criteria.** TDD is THE RULE and criteria are what tests are written from.
5. Sync to the PM tool; write the tool's item key into the matrix `pm_ids` column (write once — idempotency key).
6. Riskiest unknowns earliest; money-path last in build order.

Read `references/planning-protocol.md` when cutting epics/stories or
writing acceptance criteria — REQ→EPIC→STORY cutting rules, the
acceptance-criteria quality bar, F-ID permanence, matrix row seeding at
planning, and build-order heuristics.
Read `references/pm-tool-sync.md` when writing the matrix `pm_ids` column
or entering a story into a sprint — write-once idempotency, ID prefixes
(`ZP:`/`ZS:`/`JIRA:`), sprint entry rules, and the repo-vs-tool conflict
rule.
