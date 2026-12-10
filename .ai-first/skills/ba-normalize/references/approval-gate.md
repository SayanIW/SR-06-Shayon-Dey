# REQ approval gate — full detail

Read this when a REQ is ready to move past `proposed`, or when checking
whether a REQ is safe to plan against.

## Who approves

A REQ is not approved because an agent drafted it — normalization drafting
is AI work, reviewed by any C1+ under supervision. **Approval of a REQ is
human and named** (client-facing: **Ran/DM**) — on most projects that's
the BA/owner reviewing the draft; scope-defining REQs bundled into a Scope
Lock are approved when the gate owner signs HG-1. The line kit governance
draws: the dangerous judgment — "what did the client actually mean" —
belongs to a named human, forced into a written decision rather than an
agent's guess under demo pressure.

## What "approved" means

STATUS flips to `approved (HG-1)` when the REQ is part of a signed Scope
Lock, or `approved (CN-#)` when it's approved later via a signed change
note. Either way, approval is a recorded, named, dated act — not a chat
thumbs-up. "Approved, go ahead" in conversation is a bounce, not an
approval; it still needs to land as a STATUS change with a named approver
against a specific artifact version.

Approval authorizes exactly one thing: the REQ may now be planned — grouped
into an epic and cut into stories with F-IDs. It does not itself authorize
build spend (that's HG-2) or going live (HG-3).

## What unapproved REQs may and may not do

**May:** exist as `proposed` in the register, get refined, get grouped into
a draft epic for review, surface in `[NEEDS-OWNER]` discussion, get flagged
with a `CONFLICTS` line against another REQ.

**May not:** enter planning — no epic grouping that feeds a sprint, no
F-ID, no story, no acceptance criteria written against it as if it were
committed scope. Planning consumes only `approved` REQs; pm-planning's
precondition is exactly this. An agent that plans against a `proposed` REQ
because "it's obviously going to be approved" has skipped the gate, not
sped it up — the whole point of named approval is that the human's
judgment call is the one thing that isn't optional.

Downstream symmetry, from the matrix side: an `approved` REQ that never
gets an F-ID after planning is a leak (flag it); the reverse — an F-ID
whose `req_refs` points at a REQ that isn't `approved` — is the same defect
read backwards, and planning should refuse to create that row.

Ambiguous money, scope, or security statements never get approved by
inference — tag `[NEEDS-OWNER]` (question · options · recommendation ·
blast radius) instead of interpreting creatively toward an approval.

## Recording the approval

A REQ approval that only lives in the STATUS field is thin; the decision
behind it belongs in `DECISION_LOG.md` as a `DEC-###` row: date · decider
· context · options considered · choice · consequence accepted · linked
REQ-###. Append-only, never edited. "Why did we approve REQ-014?" is then
a lookup, not archaeology — a decision not in the log was not made, it was
drift.

---
Source: AI-First-Project-Template-Kit/15-REQUIREMENT-REPOSITORY.md,
AI-First-Project-Template-Kit/12-GOVERNANCE.md,
AI-First-Project-Template-Kit/14-PM-INTEGRATION-AND-SPRINTS.md.
