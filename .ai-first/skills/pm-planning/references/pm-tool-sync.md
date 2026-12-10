# PM tool sync — full detail

Read this when writing to the matrix's `pm_ids` column, entering stories
into a sprint, or deciding whether the repo or the PM tool wins a conflict.

## First principle: repo is the system of record, PM tool is a projection

Truth lives in git — Scope_Lock, REQUIREMENTS.md, Traceability_Matrix.csv,
DECISION_LOG.md, test results, CHANGELOG. The PM tool (Zoho, Jira, Linear,
Azure DevOps — swap the connector, not the method) *displays* that truth
for planning, assignment, and client visibility. A connector syncs the two.

**Conflict rule:** repo wins for anything evidence-derived (status from
CI/matrix, test counts, release content). PM tool wins for human planning
fields (assignee, sprint allocation, dates, comments). The connector never
writes evidence-derived fields backwards into the repo — a human cannot
drag a story to "Done" in the PM tool and have that be true; "Done" is set
by the connector from CI evidence only.

## `pm_ids` column — write-once idempotency

`pm_ids` on the matrix row holds the external PM item key(s), each prefixed
by tool:

| Prefix | Tool / item |
|---|---|
| `ZP:` | Zoho Projects task |
| `ZS:` | Zoho Sprints item |
| `JIRA:` | Jira issue |

The prefix + key is the idempotency key: the connector writes it **once**,
on first sync of that F-ID, and treats a non-blank `pm_ids` cell as "already
created upstream" — never re-creates or overwrites it on a later sync.
Example row: `F1,Client feedback intake,"REQ-003,REQ-007",E-01,UC-1,...,
ZP:DEV-84-T12,R-1.0,`. If a project uses more than one tool item per F-ID,
comma-join keys inside the same cell rather than adding columns.

## Sprint entry rules

- A story enters a sprint (upstream, in the matrix `status: planned →
  in-build`) only with acceptance criteria and planned T-IDs already on
  the row — no acceptance criteria, no sprint entry.
- The PM tool's sprint/epic hierarchy mirrors the kit's ID chain: `E-##`
  epic → `F-###` story (title-prefixed `F-### · title` so it's greppable in
  the tool) → task/subtask breakdown as needed inside the tool only (kit
  IDs don't need to track sub-task granularity).
- Sync cadence: on PR merge, plus a nightly reconcile pass. If the
  connector is down, the repo remains fully authoritative and the tool
  catches up later — never block a merge on PM-tool availability.
- A defect that isn't filed as `BUG-###` in the PM tool's bug module does
  not exist as far as the chain is concerned — QA findings and client
  reports both route through it, linked to their F-ID.

## Connector contract (the pluggable part)

Any PM connector implements idempotent operations keyed by the kit's own
IDs: `upsert_epic`, `upsert_story`, `upsert_task`, `link_test`,
`post_checkin`, `create_defect`, `set_status` (evidence-derived only),
`log_time`, `upsert_release`, `post_comment`. Swapping the underlying tool
means remapping this contract, not changing the plugin's planning steps.

---
Source: AI-First-Project-Template-Kit/14-PM-INTEGRATION-AND-SPRINTS.md,
AI-First-Project-Template-Kit/repo-template/docs/templates/traceability-matrix.md.
