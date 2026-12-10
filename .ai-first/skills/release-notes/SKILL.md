---
name: release-notes
description: Use when cutting any release. Notes generate from Traceability Matrix rows - a release without notes is not released; missing data renders [UNVERIFIED].
---
# Release notes

Generated from the matrix, not memory.

## Steps
1. Select matrix rows with `release_ref` = this release (or rows going into it — set the column now, same commit).
2. For each row emit: F-ID · feature · REQ refs · test IDs + CI evidence link · status. Group by epic.
3. Include BUG-### fixed this release (from tracker), DEC-### decisions shipped, and any descoped rows with their CN-# change note.
4. **Any missing datum renders [UNVERIFIED]** — never 0, never a dash, never silently green. An [UNVERIFIED] in the notes is a release-readiness finding, not a formatting issue.
5. Notes go in the repo (`docs/releases/R-x.y.md`) and ship with the release. No notes → not released (kit rule 4).

Read `references/notes-format.md` when drafting or reviewing release notes
— per-row emission format, epic grouping, BUG/DEC/descoped(CN-#) sections,
[UNVERIFIED] rendering rules, file location convention.
