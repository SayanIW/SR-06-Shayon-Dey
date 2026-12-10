'use strict';

function linesFromApplyPatch(command) {
  if (typeof command !== 'string' || !command) return '';
  // Prefer stripped + hunk body. Never feed - hunk body to secrets.scan
  // (deleting a secret must not deny). Full command is not appended when
  // + lines exist — that would reintroduce removed secrets.
  const lines = command.split(/\r?\n/);
  const added = [];
  const rest = [];
  // '+++ path' / '--- path' are file headers only before a file's first hunk; inside a hunk a
  // line '+++x' is an added line whose text starts with '++' and must be scanned.
  let inHunk = false;
  for (const line of lines) {
    // Codex patches have no ---/+++ headers: everything after *** Add/Update File is content.
    if (/^\*\*\* (?:Add|Update) File: /.test(line)) { inHunk = true; continue; }
    if (/^(?:diff --git |Index: |\*\*\* )/.test(line)) { inHunk = false; rest.push(line); continue; }
    if (line.startsWith('@@')) inHunk = true;
    if (!inHunk && /^(?:\+\+\+|---)(?: |$)/.test(line)) { rest.push(line); continue; }
    if (line.startsWith('+')) { added.push(line.slice(1)); continue; }
    if (!(line.startsWith('-') && (inHunk || !line.startsWith('---')))) rest.push(line);
  }
  if (added.length) return added.join('\n');
  // No + hunk lines: scan remaining non-deleted text (headers / non-diff).
  return rest.join('\n');
}

function extractWritableText(toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return '';
  const parts = [];
  if (typeof toolInput.content === 'string') parts.push(toolInput.content);
  if (typeof toolInput.new_string === 'string') parts.push(toolInput.new_string);
  if (typeof toolInput.command === 'string') parts.push(linesFromApplyPatch(toolInput.command));
  if (Array.isArray(toolInput.edits)) {
    for (const e of toolInput.edits) {
      if (e && typeof e.new_string === 'string') parts.push(e.new_string);
    }
  }
  return parts.filter(Boolean).join('\n');
}

module.exports = { extractWritableText, linesFromApplyPatch };
