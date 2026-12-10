---
name: needs-owner
description: Use when stuck on money, scope, security, or client-commitment ambiguity. Write a [NEEDS-OWNER] block, route around it, keep building. Escalating early is promoted behavior.
---
# [NEEDS-OWNER] escalation

Money / scope / security / client-commitment ambiguity is never yours to resolve. Technical ambiguity with a reversible default is NOT this — take the default, log it in BUILD_LOG.md.

## Steps
1. STOP the thread that depends on the answer.
2. In SESSION_STATUS.md write:
   ```
   [NEEDS-OWNER] <one-line question>
   - Options: A … / B … (2-4, each one line)
   - Recommendation: <your pick + one-line why>
   - Blast radius: <what is blocked, what breaks if answered late>
   ```
3. Route around it: keep building everything that doesn't depend on the answer.
4. Add the question as one line to the project's `OPEN_ITEMS.md` (in the orchestrator when the project has one, else at this repo's root), under "Waiting on a decision"; close it there with the answer and evidence when it is answered.
5. Session close: [NEEDS-OWNER] items lead the status update.

Read `references/escalation-format.md` for the full block format, worked
examples (money/scope/security), and how to tell a reversible technical
default from a real owner question.
