# REQ entry format — full detail

Read this when drafting or reviewing a REQ-### entry, or deciding whether
two RAW rows collapse into one requirement.

## Entry shape

```
### REQ-014 · Lead form must capture service type
- STATEMENT: <one testable sentence>
- SOURCE: RAW-031 (2026-07-14 WhatsApp, Chris Price), RAW-012 (BRD §3.2)
- TYPE: functional | NFR-perf | NFR-security | NFR-UX | constraint
- PRIORITY: M/S/C/W
- STATUS: proposed | approved (HG-1 or CN-#) | descoped (CN-#) | superseded-by REQ-###
- ACCEPTANCE SKETCH: <2-3 bullets that will become T-IDs>
- CONFLICTS: <REQ-### it contradicts + one line, or "none known">
```

Lives in `docs/requirements/REQUIREMENTS.md`, grouped under `E-##` epics
once approved. Only REQ-### entries here are actionable — raw client
inputs stay evidence, never scope, until they're normalized to this shape.

## Testable statement rules

One sentence. Testable and unambiguous — it must be possible to write a
pass/fail test straight from it. "Manage users" is not a requirement;
"An admin can deactivate a user, and a deactivated user cannot log in" is.
Nothing vague survives normalization: vague verbs (manage, handle, support)
get replaced with concrete verbs and a stated outcome before the REQ is
draftable.

## Priority scheme

MoSCoW: `M` Must / `S` Should / `C` Could / `W` Won't (this round). Priority
is set at drafting and can move only through the same approval path as the
REQ itself — it is not a field an agent silently upgrades to get a feature
into a sprint.

## RAW linkage

Every REQ cites at least one `RAW-###`, with date, channel, and person —
"raw is testimony; the register is the law," and the SOURCE line is the
chain of custody from client utterance to requirement. Consuming a RAW row
into a REQ flips that row's status to `normalized → REQ-###` (never edits
the RAW row's content). A REQ with no RAW source is not a normalization —
it's an invention, and doesn't belong in the register.

## Approval record

The STATUS field carries the approval evidence: `approved (HG-1)` for
requirements approved as part of the initial Scope Lock signature, or
`approved (CN-#)` for ones approved later via a signed change note. Drafting
a REQ never sets STATUS to `approved` — see `references/approval-gate.md`
for who does and what that state authorizes downstream.

## Duplicate / overlap merging guidance

Before drafting, group the `unprocessed` RAW rows: do they all point at one
requirement, or several? When new feedback arrives against an
already-registered REQ, decide which of three things it is:

- **Modifies** an existing REQ → new version of that REQ, `CN-#` if the
  project is already past HG-1.
- **Adds** a new requirement → draft a new `proposed` REQ.
- **Contradicts** an existing REQ → do not silently reconcile. Write a
  `CONFLICTS` line naming the REQ-### and tag `[NEEDS-OWNER]` back to
  whoever can resolve the contradiction (usually the client conversation
  it came from).

Never merge two REQs by picking one silently — if they overlap enough to
collapse, one becomes `superseded-by REQ-###` and the SOURCE lines combine
onto the surviving REQ so the RAW chain of custody isn't lost.

---
Source: AI-First-Project-Template-Kit/15-REQUIREMENT-REPOSITORY.md,
AI-First-Project-Template-Kit/repo-template/docs/requirements/REQUIREMENTS.md,
AI-First-Project-Template-Kit/prompts/02-ba-intake.md.
