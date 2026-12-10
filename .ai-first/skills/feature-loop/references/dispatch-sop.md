# Dispatch SOP — Office-dispatched CLI builds (HARD)

Read this when a build is commissioned by a management surface (Cowork, a
Claude Project, any Office thread) rather than typed by a human in the repo.
From kit v2.2 every production code change on a boarded repo — both tracks,
every tier — moves through this loop.

The kit's original model assumed a human carries artifacts between the Office
and Code. Solo-owner and off-hours operation broke that assumption in the
field: the Office ran builds as its own subagents, and surface separation
collapsed. This SOP is the ratified fix. **The Office's "never writes
production code" boundary is absolute and unchanged — this is HOW the Office
gets code written without touching it.**

## The loop (one cycle)

1. **SPEC** — the Office writes the delta spec (16 §1b shape) to
   `docs/specs/YYYY-MM-DD-<cycle>.md` and commits it *before* dispatch.
2. **PROMPT** — the Office writes a prompt **file** pointing at the spec by
   path, naming the branch, the boundaries, and the DO-NOT-TOUCH list. Never
   an improvised instruction.
3. **DISPATCH** — on the build node:
   `claude -p --model sonnet --verbose --output-format stream-json < prompt.txt > run.log`
   STDIN, never argv. Liveness = log growth, not silence. Preflight auth once
   per session before any plan depends on the CLI (pipe "reply READY",
   require READY back). Model per the 02 routing ladder — sonnet default;
   opus only for invariant/schema/auth work, logged as an escalation.
4. **EVIDENCE** — the Office reads results from **disk and CI** — files,
   diffs, test output — never from the run's own claims. The run's report is
   a map, not proof.
5. **GATE** — lint + typecheck + test + build green on the build node. RED →
   back to step 2 with the failure output. Two failures → stop, diagnose in
   plan mode (two-failure rule).
6. **MERGE** — PR only. Merged by the owner in-session, or by the Office ONLY
   on the owner's explicit scoped authorization for that cycle. The Office
   never merges its own un-reviewed idea.

## Hard rules

| # | Rule |
|---|------|
| D1 | The prompt file IS the artifact travel — it cites the spec by path, and the spec is committed before dispatch |
| D2 | Owner-in-session dispatches may ride the subscription; unattended/scheduled dispatches use the API key (robots do not spend human quota) |
| D3 | The Office edits `docs/**`, prompts, and registers itself; it NEVER edits `src/**`, schema, or migrations — not one line, not even a rename |
| D4 | Builder context is always fresh (new CLI run per cycle); the builder may kick back on the spec, and the Office logs the kickback rather than arguing in-band |
| D5 | One dispatch = one branch, declared in SESSION_STATUS; the run's branch is verified before its commits are trusted |
| D6 | Tiering applies to ceremony, never to the SOP: a one-line fix still gets a (three-line) spec, a dispatch, and a gate. What scales down is the spec's length, not the loop |

## What this retires

Office-run build subagents inside the management thread are **retired** for
production code. They stay legitimate for read-only research, recon, and doc
drafting — surfaces where the Office's own hands are allowed anyway.

The builder side of this loop is the normal feature loop: the dispatched run
still writes tests first, proves them failing, builds to green, and opens the
PR citing the F-ID. The SOP governs how the work arrives and how it is
verified, not what discipline the build follows.

---
Source: kit 13-AGENT-ROSTER-AND-PERSONAS.md §5 (Dispatch SOP v2.2, HARD,
DEC-012), 20-ADOPTION-RUNBOOK.md §3b/§3c, 02-MODEL-ROUTING-AND-TOKENS.md
(v2.2 note), prompts/00-cowork-manager-kickoff.md (BOUNDARIES).
