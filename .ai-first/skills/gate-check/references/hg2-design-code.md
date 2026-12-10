# HG-2 Design→Code — full evidence

Read this when preparing or reviewing an HG-2 package. HG-2 answers "is the
blueprint complete and conformant?" and is **the last cheap point to change
direction** before build spend starts.

## ADRs — format and the minimum set

Template (`docs/templates/adr.md`): `ADR-###: {title}` with **Status**
(PROPOSED/ACCEPTED/SUPERSEDED), **Date**, **Decider** (Architect, ratified at
HG-2); sections Context (forces, constraints, what breaks if we decide
nothing), Decision (one imperative paragraph: "We will …"), Alternatives
rejected (table, real reasons not strawmen), Consequences (positive /
negative-accepted-debt / **reversal cost: LOW/MEDIUM/HIGH**), Enforcement
(where the decision becomes mechanical: schema constraint, CI check, hook,
lint rule, Integration_Contract clause — **an ADR nothing enforces is a
wish**).

Minimum ADR set for any project:
1. Deployment shape (default: one deployable, modular-monolith boundaries)
2. Datastore + tenancy/RLS model (+ non-superuser app role)
3. AuthN/AuthZ model
4. Integration approach + event contract
5. Error/retry/idempotency strategy
6. Model routing (dev + runtime if the product calls LLMs)
7. Observability (logs/metrics/alerts) + kill-switch design
8. Secret management

ADRs must be **locked** at HG-2 — not draft, not "mostly agreed in chat."

## SME review and red-team review

Both mandatory before HG-2, both fresh-context (the reviewer did not author
the artifact — Producer Law: no producer verifies its own output). Filed as
`docs/architecture/SME_Review.md` and `docs/architecture/Red_Team_Report.md`.
`gate_lint` checks both files exist; their absence blocks the gate
regardless of how good the design looks.

## The design bundle — contract locality

Per the Contract Locality Law: *"a binding artifact the builder cannot see
is not a contract, it is a wish."* The approved design bundle (screens per
F-ID, every state — empty/loading/error/success, interaction notes,
prototype) must be **committed into the repo** at `docs/design/`, not linked
from a cloud folder — a cloud-only bundle is exactly how a full-drop drift
shipped once (2026-07-13, InWork incident). `CLAUDE.md`'s read order must
also name `docs/design/` — a contract nobody is told to read is a contract
nobody reads.

Full design bundle, schema/integration contract, and test strategy together
form the architecture pack:
`ADRs.md · DataModel.dbml · Schema.sql · Integration_Contract.md ·
Test_Strategy.md · CI_Plan.md · Scaffold.md · SCHEMA_VALIDATION.md`.

`Test_Strategy.md` maps T-IDs to F-IDs and I-IDs, e.g. `T2 | invariant |
I2/F6 | creator closes own alert, no follow-up → must fail; positive
control: disable trigger in a sandbox txn and assert the test then fails`.
Every invariant/permission test needs a positive control designed in at this
stage, not bolted on later.

## gate_lint HG-2 checks (what it actually verifies)

Beyond the universal scope-lock/matrix checks (with `every-fid-has-tids` and
`screen-refs-resolved` now enforced — no more `TBD` at this gate):

- `kit-tag-pinned` — `CLAUDE.md` records a pinned kit tag (`plugin-vX.Y.Z`; legacy `kit-vX.Y.Z` still accepted). A
  project on an unpinned kit version cannot be audited against it.
- `architecture-pack` — `docs/architecture/ADRs.md` exists.
- `independent-review-filed` — `SME_Review.md` present (fresh-context,
  mandatory per P-04).
- `red-team-filed` — `Red_Team_Report.md` present (P-12).
- `design-conformance` — a `*Conformance*` report exists somewhere under
  `docs/`.
- `design-bundle-committed` — `docs/design/` is non-empty (Contract Locality
  Law, H20).
- `design-bundle-in-read-order` — `CLAUDE.md` read order mentions
  `docs/design`.

Any tracked condition in a SignOff doc must name an owner (not `TBD` or `?`)
— `gate_lint` checks this across every `*SignOff*.md`.

## Kit-tag pinning

A project pins the exact kit release it was built against
(`plugin-v0.8.1` etc.) in `CLAUDE.md`'s header at boarding (`20-ADOPTION-
RUNBOOK §0.3`) and re-confirms it at HG-2. This is what makes a project
auditable against the doctrine it actually followed, not "whatever the kit
said this week."

## Signoff record shape

`docs/gates/HG2_SignOff.md`: signed by/date, then an **approved bundle
table** —

| Stage | Artifacts | Status |
|---|---|---|
| Scope/SRS | Scope Lock vX, Use Cases, Workflows, Backlog, Screen Map, Matrix (F1–Fn) | approved (validated) |
| Design | Design bundle @ ref — conformance n/N | approved / with tracked conditions |
| Architecture | ADRs (count), DataModel, Schema (validated), Integration Contract, Test Strategy, CI Plan, Scaffold | approved (verified) |

Plus **tracked conditions** (non-blocking, each with owner + due date),
**this authorizes** (repo scaffold, migration 0000, foundation + module
build), **still human** (HG-3, HG-4 — kill-switches stay ON), and the
teach-back block.

## Worked example (ClientPulse)

ADR-002 (Postgres + RLS): context — tiny volume but I5 needs tenant
isolation, I1–I4 are DB-enforceable; decision — Postgres 16, RLS FORCE,
non-superuser `app` role; alternatives rejected — SQLite (no RLS), app-layer
tenancy (violates "rules live in the DB"); reversal cost MEDIUM; enforcement
— `migration 0000_baseline.sql` + `tests/invariants/test_rls.py` with a
positive control asserting the superuser bypass is caught. HG-2 signoff:
"8 ADRs, Schema validated (applies clean from zero, 5/5 invariants
enforceable, T1–T5 designed with positive controls)... **Tracked
condition:** S8 admin audit-view empty-state missing — F5 build may
proceed, audit-view UI merges only after the state ships. Owner: Design."
Note the tracked condition doesn't block the gate but does have a named
owner and a scoping rule for what may proceed around it.

---
Source: AI-First-Project-Template-Kit/12-GOVERNANCE.md, 01-PLAYBOOK.md,
repo-template/docs/templates/adr.md, repo-template/scripts/gate_lint.ps1,
sample-clientpulse/02-Architecture_Pack_Excerpt.md,
sample-clientpulse/05-Gate_Signoffs.md.
