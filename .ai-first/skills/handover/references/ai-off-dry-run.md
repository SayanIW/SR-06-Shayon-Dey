# AI-off dry-run — full protocol

Read this when scheduling, running, or reviewing the HG-4 precondition
drill. It exists because "judging whether what came back is correct"
cannot be offloaded, and judgment is only provable with the AI switched
off — the production twin of the C2 codebase-navigation drill, applied to
a real handover.

## What the named owner must do

1. **A failure is seeded** (or a past incident replayed) — a real,
   concrete scenario, not a rehearsed walkthrough of the happy path.
2. The **named service owner** (the same person on record in
   `docs/ops/SERVICE_OWNERS.csv`, not a stand-in) works it with the
   harness OFF — no AI assistance in the room, logs + runbook only:
   - **Navigate** an unseen or unfamiliar area of the codebase to find the
     failing component.
   - **Reproduce** the failure (or, for a replayed incident, confirm the
     cause).
   - **Fix** it — or make the small change needed to resolve/mitigate.
3. **Witnessed by a TL** — someone else present for the entire drill, not
   told about it after.
4. Written up in `docs/ops/AI_Off_Drill_<date>.md`: scenario,
   time-to-diagnosis, gaps found.

## Pass/fail criteria

There is no partial credit for "found it but couldn't fix it" — the drill
covers the full loop: find → diagnose → fix, with only the runbook, logs,
and the owner's own judgment, harness off.

## Remediation, not waiver

**Gaps found = runbook defects.** The response is to fix the runbook (add
the missing failure mode, correct a wrong health-check value, name an
undocumented dependency) and **re-run enough of the drill to confirm the
fix closes the gap** — not to note the gap and sign anyway. HG-4 does not
sign on a drill that surfaced defects that were never closed; a gap is a
blocker for the pack, not a footnote for the signoff. This mirrors the
Honesty Invariant used everywhere else in the kit: a known hole doesn't get
smoothed over because the deadline is close.

## Relation to teach-back

The AI-off dry-run is what makes the client owner's HG-4 teach-back
honest. The teach-back protocol (kit doc 08) verifies the owner can
*describe* the tradeoff in their own words; the dry-run verifies they can
*act* on it without the harness. A signed teach-back next to a drill that
never ran is a signature that launders AI output with false authority —
the same failure mode the teach-back protocol exists to catch, just moved
from words to action. Both are required; neither substitutes for the
other.

## Relation to licensing drills

The dry-run is the **production twin** of the C2 license's AI-Off
Navigation Drill (04-HUMAN-LICENSING): an unseen codebase, no harness, 60
minutes, witnessed — find the thing, explain the thing, explain why it
broke, explain how you'd roll it back. C2 certifies the *capability* once,
in training conditions; the HG-4 dry-run *exercises* that same capability
against this specific system, on this specific handover, with a witness
recording the result for the gate. An owner who never held an C2 (or
higher) license doing the drill for the first time at HG-4 is a process
gap worth flagging on its own — the capability should already be
demonstrated, not discovered under handover pressure.

## Worked example (ClientPulse)

`AI_Off_Drill_2026-08-12.md`: scenario was a seeded **SMTP credential
rotated without updating the secret manager** (replaying the most likely
real incident). A. Sen (named service owner) diagnosed it — symptom
confirmed via `alert_dispatch` ERROR 535, runbook row 1 matched — using
only `docs/ops/Runbook.md` and structured logs, no AI assistance, then
rotated the credential and restarted the worker to drain the backlog,
witnessed by the TL. The drill **found a real gap**: the runbook had no
entry for the backlog-drain command needed during remediation — added the
same day (also captured in the release notes' "Operability delta" as "+1
failure mode found by the AI-off drill"). Only after that fix was
confirmed did the drill's record support HG-4 signing on 2026-08-28; the
same finding was later filed as kit feedback (KF-001, adopted into the
release-notes template).

---
Source: AI-First-Project-Template-Kit/08-TEACHBACK-PROTOCOL.md,
04-HUMAN-LICENSING.md, 09-OPERABILITY-AND-HANDOVER.md,
sample-clientpulse/08-Operability_Pack_Excerpt.md,
sample-clientpulse/10-Release_Notes_and_Retro.md.
