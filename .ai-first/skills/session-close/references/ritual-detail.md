# Session close — per-artifact detail

Read this when actually writing the close-out artifacts, not just running
through the checklist.

## SESSION_STATUS.md — fields

Rewritten (not appended) at the end of every session. The next session reads
it but VERIFIES against reality (git log, CI, tests) before trusting it, and
always re-confirms scope with the gate owner before building anything new.

```
**Last session:** {{date · duration · model used}}
**Authorized cycle:** {{the explicit scope named for this cycle}}
**Gate state:** HG-1 {{✓}} · HG-2 {{✓}} · HG-3 {{—}} · HG-4 {{—}} · kill-switches {{ON}}

## State of the build
| Area | Status | Evidence |
|---|---|---|
| {{Foundation / F-IDs in flight}} | {{merged / PR open / parked}} | {{PR link · test counts · CI run}} |

## [NEEDS-OWNER] queue (answer these to unblock)
| # | Question | Options | Recommendation | Blast radius |
|---|----------|---------|----------------|--------------|
| 1 | {{…}} | {{a/b}} | {{b, because…}} | {{what it blocks}} |

## Next session should
1. {{first action, concrete}}
2. {{…}}

## Decisions taken this session (also in BUILD_LOG.md)
- {{decision · why · reversal cost}}
```

Every "Status" and "Evidence" cell must be something you just checked, not
recalled — an "Evidence" column with no link/count in it is a claim, not
evidence. `[NEEDS-OWNER]` items go at the top of the queue table in filing
order, oldest unresolved first.

## BUILD_LOG.md — append-only, one line per event

```
{{date}} · {{F-ID/area}} · DECISION: {{what}} · WHY: {{one line}} · REVERSAL COST: {{low/med/high — one line}}
{{date}} · KICKBACK filed: KB-### → {{routes to}}
{{date}} · MERGED: PR #{{n}} ({{F-IDs}}) · tests {{added/total}}
```

Reversal cost is not optional filler — "low" means a config flip, "high"
means a re-signed gate or client conversation. Write the actual cost, not
the convenient one.

## DEC-### — the decision log entry (full format, verbatim)

Append-only, one block per human decision: gate signatures, `[NEEDS-OWNER]`
answers, scope calls, license grants, budget changes, kill/keep calls. **A
decision not in this log was not made — it was drift.**

```
### DEC-001 · {{one-line decision}}
- DATE: {{YYYY-MM-DD}} · DECIDER: {{named human}} · TYPE: gate / needs-ran / scope / budget / license / ops / technical*
- CONTEXT: {{what forced the decision, one or two sentences}}
- OPTIONS: {{a) … b) … c) …, with the recommendation that was on the table}}
- CHOICE: {{what was decided}}
- CONSEQUENCE ACCEPTED: {{the specific exposure, named concretely — not what it gains}}
- LINKS: {{REQ-/F-/BUG-/CN-/HG- IDs · PM item · commit/PR}}
- TEACH-BACK: {{gate-level only: verbatim block, or "n/a"}}
```

Notes on the fields that get skipped in practice:
- **TYPE technical*** is a plugin extension — the kit's own
  `decision-log.md` template enum stops at `ops`. Boundary: a reversible
  config-level choice (env flag, library swap with a same-day rollback)
  stays in BUILD_LOG only, no DEC entry. A decision with real reversal
  cost — a technical choice that isn't a gate/scope/budget/license/ops
  call but would be expensive to unwind (e.g. a transport swap that
  touches contracts other modules depend on) — gets a DEC-### with TYPE
  `technical`.
- **DECIDER** is a named human, never "the team" or "we agreed."
- **CONSEQUENCE ACCEPTED** must name what is being risked, not restate the
  benefit — "we ship two days later" is a consequence; "faster delivery" is
  not one.
- **TEACH-BACK** is required at gate-level decisions (HG-1..4): the
  restatement text the gate owner gave back, proving they understood what
  they signed — not just "approved."
- The retro reads this log first when asking "why did we do X?" — treat
  every entry as if someone will read it cold, months later, with no other
  context.

The connector mirrors each `DEC-###` as a comment on the linked PM item —
don't also hand-write a duplicate summary there.

## TOKEN_LOG.csv — columns

One row per session/run, appended from `/cost` (or the agent's cost
equivalent) — never estimated from memory:

```
date,session_or_run,surface,model,phase_or_fid,input_tokens,output_tokens,est_usd,evidence,notes
2026-07-17,EXAMPLE-delete-me,claude-code,sonnet,F-012,180000,42000,1.85,"/cost screenshot in state/","tests-first loop, one escalation to opus logged"
```

- `evidence` must point at something checkable (a screenshot path, a run
  log line) — "checked manually" is not evidence.
- `phase_or_fid` ties spend back to the matrix row it funded — this is what
  lets cost-per-shipped-F-ID roll up later; leaving it blank breaks that
  rollup silently.
- Weekly, these roll up into cost-per-delivered-feature — the number that
  matters over raw token usage graphs.

## Evidence re-verification protocol

Before writing anything in the status report, re-check every claim you're
about to make against disk/CI in the same session — a status doc that
drifts from the filesystem is itself a defect, not a rounding error:

1. **"Tests green"** → re-run them or open the actual CI run, don't trust
   the last remembered output.
2. **"File written"** → read the file back from disk.
3. **"Row updated"** → open the matrix CSV and check the row, don't trust
   the edit you made three tool-calls ago.
4. **"Merged"** → check the PR/branch state, not your memory of clicking
   merge.

This is the same discipline the next session is told to apply to *your*
status file — verify, don't trust blindly, and always re-confirm scope with
the gate owner rather than inferring it from old prompts or status files.

---
Source: kit repo-template/docs/templates/session-status.md,
repo-template/docs/templates/decision-log.md,
repo-template/docs/templates/token-log.csv, repo-template/CLAUDE.md
("v1.1 rules — Evidence-or-it-didn't-happen"), 14-PM-INTEGRATION-AND-SPRINTS.md §8-9.
