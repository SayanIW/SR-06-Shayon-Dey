# [NEEDS-OWNER] escalation format — full detail and worked examples

Read this when actually writing a `[NEEDS-OWNER]` block, or when deciding
whether something qualifies as one.

## The tag, exactly

`[NEEDS-OWNER]` — one literal, machine-greppable tag across every project;
don't paraphrase it or invent a project-specific variant. It routes to the
project's named gate owner. Historical documents may carry older tags
(`[NEEDS-RAN]` etc.) — new ones always use `[NEEDS-OWNER]`.

## The block format (verbatim)

```
[NEEDS-OWNER] <one-line question>
- Options: A … / B … (2-4, each one line)
- Recommendation: <your pick + one-line why>
- Blast radius: <what is blocked, what breaks if answered late>
```

Written into `SESSION_STATUS.md`. All four lines are required — a
`[NEEDS-OWNER]` with no recommendation is half the work; you've identified
you're stuck without doing the thinking that makes the answer fast for the
owner.

## Reversible-default technical ambiguity vs. an owner question

This is the actual judgment call, and it's easy to get wrong in both
directions.

**Take a reversible default, log it, keep going** — do NOT escalate — when:
- The ambiguity is purely technical (naming, internal structure, a library
  choice with no user-facing or contractual consequence).
- The default is cheap to reverse later — changing it costs a refactor, not
  a client conversation or a re-signed gate.
- Nobody outside the build needs to be told before you proceed.

Log it as a decision + reversal cost in `BUILD_LOG.md`. This is normal,
expected, and should be the common case — escalating every small technical
choice is its own failure mode (it trains the owner to stop reading the
queue).

**Escalate `[NEEDS-OWNER]` instead** when the ambiguity touches:
- **Money** — pricing, billing logic, anything that changes what the client
  pays or what the system charges.
- **Scope** — does a behavior belong in this build at all; anything that
  would need a `CN-#` if guessed wrong.
- **Security** — permission boundaries, data exposure, anything where a
  wrong guess is a breach, not a bug.
- **Client commitment** — anything the client was told or implicitly
  promised; a technical choice that becomes a claim.

Rule of thumb: if reversing a wrong guess costs a re-signed gate, a client
conversation, or money already spent/committed — it was never yours to
default. Ask-don't-guess on money and scope is absolute, no exceptions for
being "pretty sure."

## Worked examples

**Money flavor**
```
[NEEDS-OWNER] Should the refund path reverse the platform fee or only the client's portion?
- Options: A) reverse full amount incl. platform fee / B) refund client
  portion only, platform fee stays / C) case-by-case per refund reason
- Recommendation: B — matches how the last two contracts were priced, but
  I have not seen this contract's refund clause.
- Blast radius: blocks the refund F-ID; nothing else depends on it, safe to
  park while building the rest of the payments module.
```

**Scope flavor**
```
[NEEDS-OWNER] Does "export report" (F-22) include PDF, or CSV-only as the acceptance criteria literally say?
- Options: A) CSV-only, ship as written / B) add PDF now, one extra day
  / C) ship CSV, file PDF as a new F-ID for next sprint
- Recommendation: A — acceptance criteria are the contract; expanding
  scope without a CN-# is exactly the drift this rule exists to prevent.
- Blast radius: if the client actually expects PDF, A ships something they
  reject at demo; C is the safe middle if timeline allows the follow-up.
```

**Security flavor**
```
[NEEDS-OWNER] Can a project manager see billing data for projects they don't own, or is that scoped to org admins only?
- Options: A) PM role gets read access to billing on their own projects
  only / B) billing is org-admin-only, PMs never see it / C) PM sees
  totals but not line items
- Recommendation: B — no invariant or spec currently grants PM billing
  access, and guessing wide on a permission boundary is the exact mistake
  the security clause exists to prevent.
- Blast radius: blocks the PM dashboard's billing widget; everything else
  on the dashboard ships without it.
```

Note the pattern in all three: the recommendation is a real pick with a
real reason, not "please decide" — you route around the blocked thread and
keep building everything that doesn't depend on the answer.

## Steps around the block

1. STOP the thread that depends on the answer — don't keep building on top
   of a guess for something in this category.
2. Write the block into `SESSION_STATUS.md`.
3. Route around it: keep building everything that doesn't depend on the
   answer. A blocked feature never blocks the whole session.
4. At session close, `[NEEDS-OWNER]` items lead the status update — they are
   the first thing the owner reads, not buried under "next actions."

## For juniors specifically

Escalating early is promoted behavior, not a sign of weakness — the ask-why
culture and the gates exist precisely so blind acceptance is structurally
unavailable. A junior who files a correct kickback or a well-formed
`[NEEDS-OWNER]` in writing, with no workaround code shipped around it, is
demonstrating the exact judgment the ladder to C2 is built to certify.

## Never

- Resolve money/scope/security/client-commitment ambiguity yourself because
  the owner is slow to answer — route around it, don't guess through it.
- File a `[NEEDS-OWNER]` with no recommendation — that pushes the thinking
  you already have back onto the owner.
- Bury `[NEEDS-OWNER]` items at the bottom of the session status.

---
Source: kit FIELD-CARD.md ("When you're stuck"), repo-template/CLAUDE.md
(clarification loop), 01-PLAYBOOK.md §5 (escalation table, tag grammar),
18-JUNIOR-PROTOCOL.md (escalation as promoted behavior, no workaround code).
