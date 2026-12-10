# Track A — Greenfield boarding runbook

Read this when boarding a brand-new build (no existing codebase to
reconcile against). Track A **is** the 12-step runbook in
`00-START-HERE §3`; this file condenses the boarding sequence from
`20-ADOPTION-RUNBOOK §1`.

## §0 — Before either track (half a day, once per project)

Do these regardless of Track A or B:

| # | Do | Who | Evidence |
|---|---|---|---|
| 0.1 | Pick the tier (Full/Lite/Maintenance — see `references/tier-decision.md`). When in doubt, one tier up. | GM + Gate Owner | Tier named in Zoho description + CLAUDE.md header |
| 0.2 | Name the humans: Gate Owner (HG signatures) · TL/C3 commander (if any unattended work) · BA operator (C1+) · **QA charter runner — must not be the builder** (Producer Law) · P-13 Librarian duty (a junior; intake is real work, low blast radius) | TL | Names in `docs/stage0/` kickoff note + licensing sheet checked |
| 0.3 | Pin the kit tag (e.g. `plugin-v0.8.1`) — the project runs that version until a deliberate re-pin | TL | Tag recorded in CLAUDE.md header (`gate_lint` checks at HG-2) |
| 0.4 | Client cover (client projects): AI-use disclosure in the SOW; claims traced to `CLAIMS_REGISTER.csv` | Gate Owner + GM | SOW exhibit + proposal footer |
| 0.5 | Accounts & access: Claude Project created · Cowork available · repo created · PM tool project created in the right group | TL | Checklist in kickoff note |

## §1 — The boarding sequence (compressed)

| Day | Step (07's numbering) | Surface | Driver (license) |
|---|---|---|---|
| 1 | 0–2: license check → Project Brain (P-01) → seat the office (P-00) | Claude Projects → Cowork | TL (C2) |
| 1–3 | 3: BA intake (P-02) → Scope_Lock → **🛑 HG-1** | Cowork BA hat | BA operator (C1+), Gate Owner signs w/ teach-back |
| 3–5 | 4–5: Planning (P-03) ∥ Architecture (P-04, Opus) + SME review + Red Team (P-12) ∥ Design (P-05) → **🛑 HG-2** (gate_lint) | Cowork / Code plan mode / Design | TL (C2+) |
| 5+ | 6–7: repo bootstrap (P-06) → feature loops (P-07), sprints | Claude Code | Engineers (C2 on client repos) |
| per drop | 8: QA charters (P-08) — run by someone who didn't build the drop | Cowork QA hat | QA runner (C1+ attended) |
| release | 9–10: release readiness (P-10) → **🛑 HG-3** → handover → **🛑 HG-4** (AI-off dry-run) | Code + Cowork | TL; Gate Owner signs |

**Minimum viable path for a small project** (per `00-START-HERE §3`): steps
1, 2, 4, 7, 8, 11 — never skip HG-1 and the Code kickoff contract, even when
compressing.

## Day-one quick start (15 minutes, per 00-START-HERE §4)

1. Copy `repo-template/` into a new git repo folder; `git init`; first
   commit.
2. Open `repo-template/CLAUDE.md` — fill every `{{SLOT}}` (project name,
   mission, invariants, stack profile). Delete the profile not in use.
3. Create the Claude Project; paste `prompts/01-project-brain.md` output as
   project knowledge.
4. Open Cowork, seat the manager with `prompts/00-cowork-manager-kickoff.md`,
   then run `prompts/02-ba-intake.md` under its BA hat. Everything else
   follows the runbook table; new management sessions re-anchor with the
   P-00 §2 ANCHOR block.

## The artifact spine this sequence produces

```
Scope_Lock.md (HG-1)
  └─ Use cases + Workflows (state machines)
      └─ Traceability_Matrix.csv   F-IDs → use case → screen → test ID
          ├─ Architecture Pack     (ADRs, data model, integration contract, test strategy)
          ├─ Design Bundle         (screens per F-ID, all states)
          └─ Code                  (branches/PRs reference F-IDs)
              └─ Test Evidence     (CI runs, regression report, QA charters)
```

One matrix rules them all: every F-ID maps to a use case, a screen, and test
IDs. A feature without a row doesn't exist; a row without test IDs doesn't
ship.

## Standing rules that apply through the whole sequence

- **PBYC:** any task >2h of build effort gets a written plan first. No plan,
  no code.
- **Ask-don't-guess:** money/scope/security/client-commitment ambiguity gets
  a `[NEEDS-OWNER]` tag and stops (except bounded overnight runs, where it's
  logged instead).
- **Kickback, don't work around:** a defective upstream artifact is never
  silently patched downstream.
- **Tests are the gate, data-truth over green tests.**
- **Git discipline:** feature branches, Conventional Commits referencing
  trace IDs, PRs only, never push to `main`.
- **Model discipline:** Opus-class for the hard ~10% (planning, invariants,
  gates, debugging); Sonnet workhorse; Haiku for reads/bulk.

## Verify enforcement before building

Run the installer's positive control (attempt a main-push and a fake
`sk-…` secret write; both must block). The enforcer is never trusted
untested — this applies to Track A boarding the same as any other install.

## Never

- Board a greenfield project any way other than this table — there is no
  shortcut path that skips HG-1 or the Code kickoff contract.
- Let a fresh Code session resume from a stale status file without
  re-confirming current scope with the human.

---
Source: AI-First-Project-Template-Kit/20-ADOPTION-RUNBOOK.md (Track A, §0,
§1), 00-START-HERE.md (§3, §3b, §4, §5), 01-PLAYBOOK.md §3 (artifact
spine), plugin/installer/install.js and plugin/README.md (installer
positive control).
