# KB entry template — field by field

Read this when actually filing a KB-### entry, not just citing the rule.

## The template (verbatim, from `docs/templates/kickback.md`)

```
## KB-{{###}} — {{one-line title}}

**Filed:** {{date}} · **By:** {{role/surface, e.g., Foundation Builder}} · **Severity:** {{BLOCKER / HIGH / NOTE}}
**Routes to:** {{who fixes it — BA / Architect / Design / PM}}
**Defective artifact:** {{path @ version}}

**What's wrong:** {{precise description; include the failing evidence — error text, contradiction between doc A §x and doc B §y}}

**Proposed fix:** {{the minimal correction}}

**Blast radius:** {{what already built on the defect; what re-work the fix causes; what is blocked meanwhile}}

**Status:** OPEN → {{RESOLVED date · re-locked artifact version · verified by}}
```

Entries append to `docs/KICKBACK.md`; never delete a resolved entry —
resolved entries are institutional memory, not clutter.

## Field-by-field guidance

- **KB-###**: sequential, project-scoped.
- **Filed / By**: the surface or role that *found* the defect, not the one
  that will fix it — those are usually different people.
- **Severity**: pick from the three defined below; don't invent a fourth.
- **Routes to**: name the *role* that owns the defective artifact (BA,
  Architect, Design, PM), not a person by default — routing is by artifact
  class (see `references/routing.md`).
- **Defective artifact**: path plus version/commit if the artifact is
  versioned — a kickback against "the spec" with no path is not filed.
- **What's wrong**: must include *evidence* — an error message, a failing
  test, or an explicit contradiction quoted from both documents (doc A §x
  vs. doc B §y). "Feels wrong" is not evidence; find the concrete
  contradiction before filing.
- **Proposed fix**: the minimal correction, not a redesign. You're
  proposing, not deciding — the owner may choose differently.
- **Blast radius**: three parts, all required — what already built on the
  wrong version, what the fix forces to be redone, what stays blocked while
  the fix is pending.
- **Status**: starts OPEN. Moves to RESOLVED only with a date, the
  re-locked artifact's new version, and who verified the re-lock — not just
  "fixed."

## Severity definitions

| Severity | Meaning | Effect |
|---|---|---|
| **BLOCKER** | Downstream work on this path stops now | Nothing on the dependent path proceeds until re-locked |
| **HIGH** | Path continues on other items; this one item parks | Work around this specific item, not the whole path |
| **NOTE** | Non-blocking observation worth recording | No work stops; filed for the record and for pattern-spotting |

## House rules

- The fixer re-locks the artifact with a version bump; downstream resumes
  **only** against the re-locked version — resuming against the old version
  because "the fix is basically done" is the exact drift kickback exists to
  stop.
- **Three kickbacks against the same artifact** = that artifact gets a full
  re-review, not a fourth patch. Repeated small fixes to the same document
  are a signal the document itself needs redoing, not incremental patching.
- Once resolved, log the decision as `DEC-###` in the decision log (see
  `session-close` skill) — the kickback's resolution is itself a decision
  (FIELD-CARD rule 8: a decision not in the DEC log was not made).

---
Source: kit repo-template/docs/templates/kickback.md, 01-PLAYBOOK.md §6
(Kickback protocol), FIELD-CARD.md (rule 8).
