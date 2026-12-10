# Routing — who owns which artifact, re-lock, kickback vs. change-request

Read this when deciding *who* a kickback routes to, or whether the situation
is actually a kickback rather than a scope change.

## Artifact class → owner

Route by which artifact is defective, not by who happens to be reachable:

| Defective artifact | Routes to | Vehicle |
|---|---|---|
| Code (implementation doesn't match spec/contract) | Claude Code session (the builder) | Issue → fix branch, regression test added so it can't return |
| Design (screen doesn't conform to the approved bundle) | Design surface | Kickback entry, re-lock bundle |
| Spec (requirement wrong or ambiguous) | BA thread | Kickback → a Scope change note (`CN-#`) if this is post-HG-1 |
| Schema/architecture (contradicts baseline) | Architect | Kickback entry; migration + kickback filed together if a schema delta is involved |

Every fixed defect gets a regression test named after it
(`test_bug_###_never_again`) so the same defect can't silently return.

## Ownership lanes (who signs off on a re-lock, by domain)

The kit assigns standing ownership by domain so "who fixes this" is a
lookup, not a negotiation:

| Domain | Decides alone (without escalating further) |
|---|---|
| AI autonomy, provider policy | Classification calls, run-contract standards |
| Competency + junior protocol, licensing sheet | License grants up to C2, drill scheduling |
| Observability, telemetry, cost | Metric definitions, tooling choices |
| Business gates, client claims, budgets | Gate signatures (or delegation), final call |
| QA discipline, artifact structure, reporting | Charter format, artifact locations |

Exact names live in the project's own governance doc — the point that
carries over is the *shape*: each domain has one named owner, and that owner
re-locks artifacts in their domain. Don't invent a routing target; if the
project hasn't named one for a domain, that gap is itself a
`[NEEDS-OWNER]`.

## The re-lock protocol

1. The routed-to owner fixes the artifact.
2. The owner **re-locks** it — a version bump, not a silent edit. The
   version bump is what makes "which version was this built against"
   answerable later.
3. Downstream resumes work **only against the re-locked version** — not
   against "the fix that's basically done." Resuming early against an
   unlocked fix is the same drift kickback exists to prevent, one step
   later.
4. Log the resolution as `DEC-###` once the re-lock lands (see
   `session-close` skill) — FIELD-CARD rule 8: a decision not in the
   DEC log was not made.

## Kickback vs. change-request (CN-#)

These are easy to conflate because both start with "something about the
locked scope is wrong":

- **Kickback**: the artifact was *always* wrong relative to what was
  already agreed — a defect in execution or documentation, not a change in
  intent. No new scope, no new price. Fix, re-lock, resume.
- **Change-request (`CN-#`)**: the client or business genuinely wants
  something *different* from what HG-1 locked. This is a scope change in
  either direction — no CN, no scope change, period. Priced from the CN's
  blast-radius analysis and agreed in writing before build resumes.

If diagnosing a kickback reveals the "fix" would actually change agreed
scope (not just correct a defect), stop and route it as a CN-# instead —
filing it as a kickback to avoid the change-control conversation is exactly
the kind of silent drift the whole protocol exists to prevent.

## Never

- Fix an upstream artifact yourself without the owner's re-lock — even a
  correct fix, applied without the owning role's sign-off, is drift, not a
  fix.
- Resume downstream work against an artifact still marked OPEN.
- Route a scope change through the kickback log to skip the CN-# paper
  trail.

---
Source: kit 01-PLAYBOOK.md §2 (surfaces table) and §6 (Kickback protocol),
repo-template/docs/templates/kickback.md (`{{who fixes it}}` field),
prompts/08-qa-charter.md ("Routing the output"), 12-GOVERNANCE.md §1
(ownership lanes), 21-COMMERCIAL-AND-CONTRACTS.md (CN-# as the
change-request), FIELD-CARD.md (rule 8).
