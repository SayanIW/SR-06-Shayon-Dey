# Handover protocol — full HG-4 mechanics

Read this when preparing or reviewing the Handover Pack. HG-4 answers "old
system off? client owns it?" — the warranty clock starts the moment it
signs. (For the AI-off dry-run itself, see `references/ai-off-dry-run.md`.)

## Acceptance vs Scope_Lock + change notes

Acceptance is judged against **the signed Scope_Lock as amended by its
change-notes table** — not against what was actually built if the two
diverge without a CN-#. Build `Client_Acceptance_Checklist.md`: a demo
script per major F-ID, walked live with the client, dated, with a pass
count recorded (e.g. "6/6"). Any deviation between spec and delivery is
**listed in the handover doc, not discovered later** — every CN-# that
touched scope after HG-1 gets its own line so the client signs against the
actual final scope, not the original one.

## Tie-out reconciliation mechanics

Where a prior system/process ran alongside the new one (parallel-run),
reconcile a real window of both and report **matched vs. mismatched**, not
just "looks fine":

- Pick a concrete window (e.g. "two weeks of milestone closes").
- Compare old vs. new record-by-record: `matched / total` and a named count
  of mismatches.
- A mismatch is itself useful evidence when the **new** system is what
  caught it — e.g. "41/41 matched, 2 spreadsheet omissions found *by* the
  new system" is acceptance evidence, not a defect against the new system.
- Every F-ID row gets reconciled to one of the kit's two states — **shipped
  / descoped(CN-#)** — each with an evidence link. **No orphan rows**: a
  row sitting outside those two states is what the tie-out exists to catch
  before signoff, not after.

## Ops transfer checklist

- **Runbook walkthrough** — done live with the client's operating team, not
  just handed over as a file; the walkthrough is what turns a document into
  demonstrated capability.
- **Access revocation and credential handling per runbook/contract** —
  repo, cloud, domains, secrets: our access is revoked (or, where ongoing
  support requires standing access, that access is itself recorded as a
  `DEC-###` naming scope and duration — never left implicit). Rotating
  shared credentials before handover, where the contract calls for it, is
  a plugin recommendation, not a kit-mandated step.
- **Ownership transfer checklist** — repo, cloud, domains, secrets, each
  with a **named new holder logged**, not just "transferred."
- **Support terms as DEC** — post-warranty support (monitoring + owner-on-
  record + response targets) is a sellable SKU, not an unpriced favor;
  its terms (what's covered, response times, price) are recorded as a
  `DEC-###`, same as any other business decision, not left as an assumed
  courtesy.

## Gate signoff record

`docs/gates/HG4_SignOff.md`, signed by **both** the delivering owner and
the client owner, dated. Evidence line lists: acceptance walkthrough date +
pass count, tie-out reconciliation ref (matched/total + mismatch findings),
ownership-transfer completion, AI-off dry-run date + doc (see
`ai-off-dry-run.md`), warranty terms acknowledged (days). Plus:

- **"Warranty clock starts" date** — explicit, not inferred from the
  signature date.
- **Retro link** — the project is not done until the retro is filed back
  into the kit (see below).
- **The client owner's teach-back block** — `DECISION` / `IN MY OWN WORDS`
  / `CONSEQUENCE I ACCEPT`, verified by the agent before the signoff is
  treated as filed (kit doc 08). At HG-4 specifically this is the client
  owner's teach-back, not the delivery team's — it is the moment they
  describe in their own words what they are now responsible for. Mine the
  restatement for nouns outside the signed scope (new actor, system,
  deadline) — a same-day REQ/CN candidate, not a footnote.

## Retro filing (the learning loop is a gate, not a good intention)

Every deviation between spec and delivery is a kit finding, filed in
`docs/KIT_FEEDBACK.md` **in the session it surfaces** — never deferred to
the retro, because a deferred lesson arrives stripped of the mechanism that
made it actionable. `gate_lint -Gate HG4` **fails on an empty
`KIT_FEEDBACK.md`**: a project that recorded zero deviations either wasn't
looking or isn't being honest. Retro also carries cost actuals (cycle time
vs. estimate, tokens, cost-per-shipped-F-ID, out-of-bounds incidents) into
`KIT_METRICS.csv`.

## Worked example (ClientPulse)

HG-4 evidence: "acceptance walkthrough passed 2026-08-26 (6/6) ·
parallel-run tie-out — two weeks of milestone closes, spreadsheet-vs-system:
41/41 matched, 2 spreadsheet omissions found by ClientPulse · ownership
transfer checklist complete (repo, cloud, domain, secret manager — named
holders logged) · AI-off dry-run passed by the named service owner
(2026-08-12) · warranty 30 days acknowledged." Signed by R. Dutta (InWork)
+ M. Torres (Brightline COO), 2026-08-28. Client teach-back: "Brightline
owns triage discipline; InWork owns defects for 30 days; changes after that
are change notes, not favors" — support terms recorded as their own DEC.
Retro filed same release: KF-001 and KF-002, both adopted into the kit.

---
Source: AI-First-Project-Template-Kit/09-OPERABILITY-AND-HANDOVER.md,
sample-clientpulse/09-Gate_Signoffs_HG3-HG4.md,
repo-template/docs/templates/gate-signoffs.md,
prompts/10-release-delivery.md §3 (Client_Acceptance_Checklist.md, Retro.md),
01-PLAYBOOK.md ("the learning loop is a gate, not a good intention"),
08-TEACHBACK-PROTOCOL.md (teach-back mining for same-day REQ/CN candidates).
