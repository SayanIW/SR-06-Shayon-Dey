# Stuck protocol — two-failure rule and routing

Read this when a build step has failed once already, or you're unsure
whether to kickback or escalate [NEEDS-OWNER].

## The two-failure rule

Two failed attempts at the same problem = stop. Do not try a third blind
variation. Switch to plan mode and diagnose (repo-template/CLAUDE.md,
07-DEV-WALKTHROUGH.md).

Blind retry loops are explicitly called out as the anti-pattern this rule
exists to kill. "Try again with a tweak" is not diagnosis. One workable
shape for "diagnose" — plugin recommendation, not kit doctrine — is:
restate expected vs. actual with the exact error text, re-read the
relevant code/spec deliberately, form one hypothesis and test it
narrowly, then check whether the problem is actually upstream (spec,
schema, design) — in which case it's a kickback, not a third patch
attempt.

## When you are stuck (any step) — the decision order

Walk this in order; the first line that matches is the answer:

1. **Is it money / scope / security / personnel?** → `[NEEDS-OWNER]`: question
   · options · recommendation · blast radius. Route around it, keep building
   what doesn't depend on the answer. This is never yours to resolve — see
   `needs-owner` skill.
2. **Is Claude's own claim suspicious?** (tests "pass", file "written", row
   "updated") → check the disk / CI directly. Claims are drafts; disk is
   truth. Never report a claim you haven't re-verified.
3. **Did an upstream artifact turn out wrong** (spec, schema, design,
   contract)? → KICKBACK (`docs/KICKBACK.md`), never a silent workaround —
   see `kickback` skill.
4. **Did the same step fail twice?** → stop, plan mode, diagnose per above.
   Never a third blind try.

## Kickback vs. [NEEDS-OWNER] — how to tell them apart

- **Kickback**: an upstream *artifact* is factually wrong or contradicts
  another artifact (schema mismatch, missing state, contradictory spec,
  a test asserting the wrong thing). The fix is technical and has an owner
  role (BA, Architect, Design) who can correct and re-lock it. You know
  *what* is wrong; you're routing the fix to whoever owns that artifact.
- **[NEEDS-OWNER]**: a *business* decision is unresolved — money, scope,
  security posture, or a client commitment. There's no artifact to fix;
  there's a choice only a named human can make. You don't know what the
  right answer is; you're asking for one.

They compose: diagnosing a kickback can surface a `[NEEDS-OWNER]` (e.g. a
schema delta that also changes scope) — file both, on their own threads,
and route around both while waiting.

## Never

- Patch the symptom downstream "to keep moving" — that's drift, and it's
  the exact failure kickback exists to prevent.
- Treat a suspicious claim as true because re-checking is slower — the
  re-check is the job, not overhead on top of it.
- Let a second failed attempt become a third without a written diagnosis
  in between.

---
Source: repo-template/CLAUDE.md ("Working method", two-failure rule,
kickback rule), kit FIELD-CARD.md ("When you're stuck", ten rules),
07-DEV-WALKTHROUGH.md ("When you are stuck (any step)").
