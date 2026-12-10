---
name: kickback
description: Use when an upstream artifact (spec, design, test plan, requirement) is defective. File KB-###, route the defect up - never silently patch it downstream.
---
# Kickback

Defects travel up, never sideways. Silently compensating downstream hides the defect and ships the drift.

## Steps
1. Stop work that depends on the defective artifact. Keep building what doesn't.
2. Append to `docs/KICKBACK.md`: `KB-### · date · severity (blocker/major/minor) · artifact + location · what is wrong (evidence) · proposed fix · blast radius (what breaks if unfixed / what re-locks if fixed)`.
3. Notify the artifact's owner. The fix happens upstream and the artifact is re-locked (re-approved) before dependent work resumes.
4. Log the decision as DEC-### once resolved.
5. Record it for local metrics, from the repo root: `node .ai-first/core/metrics-log.js gate kickback` (add `--gate HG-n` when it bounces a gate package). Only the event kind is stored, never the KB text; a no-op outside kit repos. If `.ai-first/core/metrics-log.js` does not exist (repo runtime older than 0.7.0), skip this step: it is not a failure and blocks nothing; mention once that `ai-first update` (then commit `.ai-first/`) turns it on.

Read `references/kb-template.md` when actually filing an entry — the full
field-by-field template and severity definitions.
Read `references/routing.md` when deciding who owns the artifact, how the
re-lock works, or whether this is a kickback vs. a change-request (CN-#).

## Never
- Patch the symptom downstream "to keep moving".
- Fix upstream artifacts yourself without the owner's re-lock — that's drift, not a fix.
