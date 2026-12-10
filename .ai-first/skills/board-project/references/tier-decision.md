# Tier decision — full criteria and what each tier switches

Read this when boarding a project and the tier isn't obvious, or when
explaining to a client/owner why enforcement differs by project.

## The intake rule (ask in order — first match wins)

Ratified 2026-07-18, `00-START-HERE §3b`. **When in doubt, one tier up.**

| Question (ask in order) | Answer → tier |
|---|---|
| Steady-state changes to an already-boarded repo (tickets, small features)? | **Maintenance** — mini scope notes, BUG-### flow, `test_bug_###_never_again`, monthly recon delta + telemetry |
| Engagement under ~2 weeks of build effort, or an automation/LCNC system? | **Lite** — FIELD-CARD rules + HG-1 scope note (one page, signed) + tests-first + release notes; HG-3 with runbook + named owner if it runs in production |
| Everything else — multi-week client build, new product, major feature stream, brownfield modernization | **Full** — the 12-step runbook, all four gates, gate_lint |
| Touches money movement, permissions/tenancy, or regulated data — at ANY size? | **Minimum Lite, and HG-3 is never skipped**; invariant tests with positive controls regardless of tier |

The fourth row is a floor, not a fourth tier — it can only push a project
*up* from what the first three rows would otherwise assign, never down.

**What never varies by tier**: tests-first · `[NEEDS-OWNER]` escalation ·
kickback-don't-work-around · evidence-or-it-didn't-happen · licensing for
unattended runs · a defect that isn't a BUG-### does not exist. **Tiers
scale ceremony, never discipline.**

Record the tier decision + rationale as a DEC entry if no decision log
exists yet. Name the tier in the project's Zoho/PM description and the
`CLAUDE.md` header — it must be visible outside this conversation.

## What each tier switches on/off (kit doctrine)

| | Full | Lite | Maintenance |
|---|---|---|---|
| Gates required | HG-1 → HG-4, all four | HG-1 (scope note) + HG-3 if it runs in prod | none — BUG-### flow instead |
| Scope artifact | Full `Scope_Lock.md` | One-page signed scope note | Mini scope note per ticket (3 lines: intent, blast radius, rollback) |
| Trace discipline | Full matrix, F-IDs, T-IDs | Tests-first still required, ceremony reduced | BUG-### driven, `test_bug_###_never_again` mandatory |
| Design bundle / SME / red-team | Required | Not required | Not required |
| gate_lint | Run at every gate | Optional / partial | Not applicable |
| Cadence | Per the 12-step runbook | Compressed (17 §1 pattern) | Monthly recon delta + telemetry row |

Maintenance still requires a pinning regression test on every fix — "fixed
without a test will return" — even though it has no HG gates at all.

## Mapping to plugin enforcement levels (`.ai-first/config.json`)

The plugin's `tier` field drives default enforcement via
`plugin/core/lib/config.js` `TIER_DEFAULTS`:

| Rule | full | lite | maintenance |
|---|---|---|---|
| Push to main/master (any letter case, any refspec form) / force-push | block | block | block |
| Secrets in writes/commits | block | block | block |
| Dangerous bash (`rm -rf`, `curl\|sh`, `.env` read) — when run, not when only quoted as data in `echo`/`printf`/`grep`/`git commit -m`/`gh pr|issue|release … --body` or a heredoc with a plain quoted delimiter (`<<'EOF'`) written by `cat`/`tee`; any doubt blocks | block | block | block |
| Conventional Commit + F/T/BUG-ID (`commitMsg`) | block | warn | block |
| Matrix row exists for cited F-ID (`trace`) | block | warn | off |
| Src change without test change | warn | warn | warn |
| Session ritual freshness | advisory | advisory | advisory |

Only `commitMsg` and `trace` vary by tier — everything else is a floor that
never relaxes, matching the doctrine's "tiers scale ceremony, never
discipline." Maintenance still blocks on commit-message discipline (a
BUG-### citation is mandatory) but turns matrix-row checking off entirely,
since maintenance work is BUG-### driven, not F-ID driven.

Per-project overrides live in `enforcement.trace` / `enforcement.commitMsg`
(`block|warn|off`) in `.ai-first/config.json`. The config is committed —
loosening enforcement is visible in review; log a DEC-### when you change
it. `brownfield: true/false` is a separate, orthogonal flag (see
`references/track-b-brownfield.md`) — a project can be Full-tier and
brownfield at once.

## Installer defaults

`npx ai-first-install --tier full|lite|maintenance [--brownfield]` writes
the tier into `.ai-first/config.json`. Re-running the installer preserves an
existing tier unless `--tier` is passed explicitly — a tier change is a
deliberate re-pin, not a side effect of upgrading the tooling.

---
Source: AI-First-Project-Template-Kit/00-START-HERE.md §3b,
plugin/README.md ("What blocks, what warns"), plugin/core/lib/config.js,
plugin/installer/install.js.
