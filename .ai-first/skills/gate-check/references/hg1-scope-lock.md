# HG-1 Scope Lock — full evidence

Read this when preparing or reviewing an HG-1 package. HG-1 answers "are we
building the right thing?" and is **the last free change point** — after
signing, scope only moves via a written, signed change note.

## What Scope_Lock.md must contain

Produced by the BA. Sections, in order:

- **Mission** — one sentence: who gets what outcome, measurably.
- **In scope — Phase 1** — table `F-ID | Feature | Testable outcome (one
  line)`. Every row's outcome is phrased as proof, not intent: *"a user can
  … and the system proves it by …"* — not "the system should handle X."
- **Explicitly OUT of scope** — same rigor as in-scope, each with a reason
  tagged `defer` or `never` (e.g. "No SSO — defer", "No billing — never, out
  of product").
- **Actors** — table `Actor | Job-to-be-done | Permission level`.
- **Non-negotiable invariants** — table `# | Invariant | Enforced at`. These
  become I-IDs; every one must name where it's enforced (DB constraint, DB
  trigger, RLS) — an invariant with no enforcement column is a wish.
- **Success metrics** — 2–4 measurable statements.
- **Assumptions `[ASSUMED — accepted at signing]`** — numbered; signing
  accepts these as fact, not as open questions.
- **Dependencies** — external systems, client-provided items with dates,
  credentials needed.
- **Change control** — states that post-signing changes require a written
  change note signed by the gate owner; chat approvals do not count.
- **Change notes table** — `CN-# | Date | Change | F-IDs affected | Signed`,
  appended at the bottom, never edited in place.

## "Last free change" — what it means in practice

Before HG-1 signs, scope costs nothing to change — nothing downstream has
been built against it. The moment it signs, every subsequent scope change
has a cost (re-plan, re-design, possibly rework) and must be priced as a
change note, not absorbed silently. This is why assumptions are captured and
accepted explicitly at signing rather than left implicit: an unstated
assumption discovered later is a scope change nobody agreed to.

## Matrix seeding

HG-1 also seeds `docs/stage0/Traceability_Matrix.csv` — the F-IDs from
Scope_Lock become the first rows. Minimum at HG-1: `f_id`, `feature`, and
`req_refs` populated; `test_ids`, `screen_refs` etc. are `TBD` until later
gates. **A feature without a matrix row does not exist** — Scope_Lock alone
is not enough; the row is what CI and `gate_lint` can see.

## gate_lint HG-1-relevant checks (run before requesting signature)

Universal checks the linter runs for every gate, including HG-1:

- `scope-lock-exists` — a `Scope_Lock*.md` file under `docs/` (canonical
  `docs/stage0/Scope_Lock.md`; brownfield `Scope_Lock_AsBuilt.md` also
  accepted).
- `scope-lock-signed-line` — the file contains a signature line/status
  (`SIGN LINE` or `SIGNED`).
- `no-unresolved-blockers` — no unresolved `[NEEDS-*]` tag inside the signed
  doc.
- `matrix-exists` / `matrix-nonempty` — `Traceability_Matrix.csv` exists
  under `docs/` with at least one row.

The linter signs completeness; the human signs judgment. A gate package may
not reach the gate owner until it passes.

## Signoff record format

Record in `docs/gates/HG1_SignOff.md` (or the shared `Gate_Signoffs.md`),
named human, dated, against a named artifact version:

```
## HG-1 — Scope Lock
Signed by: {{name, role}} — {{date}}
Artifact signed: docs/stage0/Scope_Lock.md @ {{version/commit}}
This authorizes: planning + architecture + design spend against this scope.
This does NOT authorize: build spend (HG-2), go-live (HG-3), cutover (HG-4).
Change control from now: scope changes require a written change note
  appended to the Scope Lock, signed by the same owner. Chat approvals do
  not count.
Open [ASSUMED] items accepted at signing: {{list or "none"}}
```

Plus the teach-back block (required — see `gate-check` skill body and kit
doc 08): `DECISION` / `IN MY OWN WORDS` (what this trades away, not what it
gains) / `CONSEQUENCE I ACCEPT` — verified by the agent before the signoff
is treated as filed. "Approved, go ahead" is a bounce, not a signature.

## Worked example (ClientPulse, sample kit project)

Scope_Lock.md: mission — *"Brightline's account managers see client-
sentiment risk within 24 hours of any milestone, so no client churns
silently."* Six F-IDs (F1 milestone intake … F6 follow-up log), each with a
one-line testable outcome. Five invariants (I1 every owner NOT NULL … I5
tenant RLS FORCE). Out of scope: client portal login, Slack alerts,
multi-language forms (all `defer`); billing (`never` — out of product).

Signoff (`05-Gate_Signoffs.md`): *"Signed by: Ranendra Dutta, CTO —
2026-07-06. Artifact: docs/stage0/Scope_Lock.md v1.0 (commit a3f21c9).
[ASSUMED] accepted: CSV milestone import v1 · Brightline SMTP · ≤5K
rows/yr."* Note the artifact is pinned to a commit, not "the latest version"
— the signature is against a specific, frozen text.

---
Source: AI-First-Project-Template-Kit/12-GOVERNANCE.md,
repo-template/docs/templates/scope-lock.md,
repo-template/docs/templates/gate-signoffs.md,
repo-template/scripts/gate_lint.ps1,
sample-clientpulse/01-Scope_Lock.md, sample-clientpulse/05-Gate_Signoffs.md.
