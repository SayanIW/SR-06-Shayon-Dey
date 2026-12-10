# Planning protocol — full detail

Read this when cutting epics/stories from approved REQs, writing acceptance
criteria, or sequencing build order.

## REQ → EPIC → STORY cutting rules

1. Group **approved** REQs (never `proposed` ones) into `E-##` epics — a
   coherent theme, mapped to the PM tool's epic/milestone.
2. Cut each epic into stories with permanent `F-###` IDs. Every story:
   `F-### · feature · req_refs (REQ-### it descends from) · epic_ref (E-##)
   · use_case_ref · acceptance criteria · planned T-IDs`.
3. Every F-ID traces to at least one approved REQ. An approved REQ with no
   F-ID after planning is a leak — flag it, don't let it silently drop.
4. Flag any use case with no home in the plan as a gap, `[NEEDS-OWNER]`.
5. Estimates (S/M/L) are relative sizing for sequencing, not promises.

## Acceptance-criteria quality bar

No story enters a sprint without acceptance criteria — TDD is THE RULE, and
criteria are what the tests get written from. The bar:

- **Testable.** Given/When/Then, or an equivalent checklist, phrased so a
  test can be written directly from it — not "works correctly," but "given
  an unauthenticated request, when POSTing to /leads, then the response is
  401 and no row is written."
- **One outcome per criterion.** Don't bundle two behaviors into one bullet
  — each becomes its own T-ID later, and a bundled criterion produces a
  bundled, harder-to-diagnose test.
- **Covers the failure paths, not just the happy path** — per Use_Cases.md's
  primary flow / alternates / error paths shape.
- **Traces to the REQ's ACCEPTANCE SKETCH** it descends from — planning
  expands the sketch into concrete criteria, it doesn't invent new scope.

A story missing this bar isn't "mostly ready" — it doesn't enter the sprint.

## F-ID permanence

IDs are permanent once cut: downstream code branches, PRs, commits, and
tests all reference them (`feat(F12): …`). Never renumber or reuse an F-ID,
even if the story is later descoped — a descoped F-ID's matrix row stays,
marked `descoped` with a `CN-#` reference, so the audit trail doesn't have
gaps.

## Matrix row seeding at planning

Every F-ID cut during planning gets a row in `Traceability_Matrix.csv` at
the same time — not later. Minimum populated at planning: `f_id`,
`feature`, `req_refs`, `epic_ref`, `use_case_ref`, `phase`, `status:
planned`. `screen_refs` is `TBD` until Design; `test_ids` is planned (named
in code later); `pm_ids` is left blank for the connector to write once. A
feature without a matrix row does not exist — planning is the moment the
row is born, gate-check and feature-loop both assume it's already there.

## Build-order heuristics

Order stories: **riskiest unknowns earliest** (the thing most likely to
force a re-plan should fail fast, not on week 6), **foundation before
features** (auth/RLS/audit before anything that depends on them), **money
path last** (billing sits on approved data from everything upstream, so it
builds once the rest is proven). This is also why the money path being
last isn't a scheduling nicety — building it early means building it
against unstable assumptions.

---
Source: AI-First-Project-Template-Kit/prompts/03-pm-planning.md,
AI-First-Project-Template-Kit/14-PM-INTEGRATION-AND-SPRINTS.md,
AI-First-Project-Template-Kit/repo-template/docs/templates/traceability-matrix.md,
AI-First-Project-Template-Kit/FIELD-CARD.md,
AI-First-Project-Template-Kit/15-REQUIREMENT-REPOSITORY.md §3 (ACCEPTANCE
SKETCH field), prompts/07-feature-loop.md (Given/When/Then), prompts/02-ba-intake.md
(Use_Cases.md primary flow / alternates / error paths shape).
