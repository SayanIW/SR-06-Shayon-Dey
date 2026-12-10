# HG-4 Handover — full evidence

Read this when preparing or reviewing an HG-4 package. HG-4 answers "old
system off? client owns it?" — the warranty clock starts when it signs.

## Acceptance + tie-out

- **Acceptance walkthrough** — scripted per F-ID, run with the client,
  dated, pass count recorded (e.g. "6/6").
- **Parallel-run tie-out** — where a prior system/process ran alongside the
  new one, reconcile a real window of both and report matched vs.
  mismatched (e.g. "two weeks of milestone closes, spreadsheet-vs-system:
  41/41 matched, 2 spreadsheet omissions found *by* the new system" — the
  new system finding the old one's gaps is itself acceptance evidence).
- **Ownership transfer checklist** — repo, cloud, domains, secrets; each
  with a named new holder logged, not just "transferred."

## The AI-off dry-run protocol (HG-4 precondition)

Production twin of the C2 AI-Off Navigation Drill. Before HG-4 signs:

1. A failure is **seeded** (or a past incident replayed).
2. The **named service owner** works it with the harness OFF — logs +
   runbook only, nothing else.
3. **Witnessed by a TL.**
4. Written up in `docs/ops/AI_Off_Drill_<date>.md`: scenario,
   time-to-diagnosis, gaps found.
5. **Gaps found = runbook defects** — fix the runbook, then sign.

This exists because "judging whether what came back is correct" cannot be
offloaded, and judgment is only provable with the AI switched off — the
same principle behind the C2 certification drill, applied to production.

## Retro filing (the learning loop is a gate, not a good intention)

Every deviation between what was specified and what was delivered is a kit
finding, filed in `docs/KIT_FEEDBACK.md` **in the session it surfaces** —
never deferred to the retro, because a deferred lesson arrives stripped of
the mechanism that made it actionable. `gate_lint -Gate HG4` **fails on an
empty `KIT_FEEDBACK.md`**: a project that recorded zero deviations either
wasn't looking or isn't being honest.

Retro contents (InWork-internal, feeds `KIT_METRICS.csv`): what worked, what
it cost (cycle time actual vs. estimate, tokens, cost-per-shipped-F-ID,
out-of-bounds incidents, gate_lint blocks — a block is "working as
intended," not a failure), and the KF-### entries themselves (finding +
what was adopted/proposed as a kit change).

## gate_lint HG-4 checks (full list)

`handover-doc` (a `*Handover*` file exists) · `retro-filed` (a `Retro*.md`
exists — "the project is not done until the retro is in the kit") ·
`kit-feedback-filed` (`KIT_FEEDBACK.md` has ≥1 `## KF-###` entry) ·
`ai-off-drill` (`AI_Off_Drill*` file exists under `docs/`).

## Teach-back protocol (applies at every HG signature, sharpest here)

A gate signed by a human who didn't absorb the decision is worse than no
gate — it launders AI output with false authority. The human's response,
minimum 3 lines:

```
DECISION: <approve / reject / option B / amendment>
IN MY OWN WORDS: <one or two sentences restating what this decision
  trades away or risks — not what it gains>
CONSEQUENCE I ACCEPT: <the specific downside or exposure this creates,
  named concretely>
```

"Approved, go ahead" is a bounce, not a signature. The agent checks the
restatement against the actual tradeoff: contradicts it → re-present the
decision differently and keep the gate open; generic boilerplate → one
polite bounce naming that it fits any decision; correct → record verbatim
and the gate is signed. Two bounces → proceed only on an explicit human
override, itself recorded verbatim. At HG-4 specifically, the **client
owner's** teach-back is what's verified — it is the moment they describe in
their own words what they are now responsible for. A second duty at this
point: mine the restatement for nouns not in the signed scope (new actor,
system, deadline) — humans smuggle real requirements into teach-backs, and
that becomes a same-day REQ/CN candidate, not a footnote.

## Signoff record shape

`docs/gates/HG4_SignOff.md`: signed by **both** the delivering owner and the
client owner, dated; evidence line listing acceptance date, tie-out
reconciliation ref, ownership-transfer completion, AI-off dry-run date +
doc, warranty terms acknowledged (days); "warranty clock starts" date; retro
link; the client owner's teach-back block.

## Worked example (ClientPulse)

HG-4 signoff: *"Signed by: R. Dutta (InWork) + M. Torres (Brightline COO) —
2026-08-28. Evidence: acceptance walkthrough passed 2026-08-26 (6/6) ·
parallel-run tie-out 41/41 matched, 2 spreadsheet omissions found by
ClientPulse · AI-off dry-run passed by the named service owner
(2026-08-12) · warranty 30 days acknowledged."* Client teach-back:
*"from today my team's early-warning process depends on this system and the
one named owner path; if we ignore the alerts, the tool proves nothing...
Brightline owns triage discipline; InWork owns defects for 30 days; changes
after that are change notes, not favors."*

Retro filed the same release: KF-001 (release-notes template lacked a place
for drill-found runbook deltas — adopted as "Operability delta" section, kit
v1.10), KF-002 (matrix `pm_ids` convention gap for BUG rows — proposed and
adopted). Cost: cycle HG-1→HG-3 39 days (est. 42), $214 tokens across 6
F-IDs → cost_per_shipped_fid ≈ $36, zero out-of-bounds incidents, gate_lint
blocked 2 premature gate requests.

---
Source: AI-First-Project-Template-Kit/09-OPERABILITY-AND-HANDOVER.md,
08-TEACHBACK-PROTOCOL.md, repo-template/scripts/gate_lint.ps1,
sample-clientpulse/10-Release_Notes_and_Retro.md,
sample-clientpulse/09-Gate_Signoffs_HG3-HG4.md.
