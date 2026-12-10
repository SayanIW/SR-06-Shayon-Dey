'use strict';
// Grok Build PreToolUse inputs. Grok's shell tools (run_terminal_command, run_terminal_cmd,
// opencode bash, monitor) all send {command, ...}; its edit tools send search_replace
// {file_path, old_string, new_string}, write {file_path, content}, opencode edit
// {filePath, oldString, newString}, hashline_edit {file_path, edits: [{op, content}]} and
// apply_patch {patch}. Grok replaces a tool input whose JSON passes 128 KiB with the string
// "<first 128 KiB of JSON> [truncated]" and sets toolInputTruncated (xai-grok-hooks event.rs).
const { scan } = require('./secrets');
const { linesFromApplyPatch } = require('./patchtext');
const { checkPowerShellCommand } = require('./pwsh');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const toolInput = (input) => input ? (input.tool_input !== undefined ? input.tool_input : input.toolInput) : undefined;
const truncated = (input) => !!input && (input.toolInputTruncated === true || input.tool_input_truncated === true);

// "command":"..." from the readable prefix of a truncated input, decoded; null when cut off.
function commandFromRaw(raw) {
  const m = /"command"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(raw);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

// { ok } or { ok: false, reason } for a Grok shell tool. Fails closed: an input Grok truncated,
// or one without a string command (renamed parameters, unknown shape), is denied.
function checkGrokShell(input) {
  const ti = toolInput(input);
  if (truncated(input) || !isObj(ti) || typeof ti.command !== 'string') {
    const raw = typeof ti === 'string' ? ti : '';
    const cmd = raw ? commandFromRaw(raw) : null;
    if (cmd) { const r = checkPowerShellCommand(cmd); if (!r.ok) return r; }
    return { ok: false, reason: 'Blocked: command input too large or unreadable for the kit check (kit safety rule). Shorten the command and its description.' };
  }
  return checkPowerShellCommand(ti.command);
}

// Text an edit tool would write. Old text and paths are skipped (removing a secret must not
// deny); patch fields (patch, input, command, diff) keep only added lines; every other string
// field is scanned whole, even when it quotes a patch, so renamed
// or new parameters are still covered.
const SKIP = new Set(['old_string', 'oldString', 'old_str', 'file_path', 'filePath', 'path', 'anchor', 'end_anchor', 'op',
  'replace_all', 'replaceAll', 'description', 'notebook_path', 'cell_id', 'cell_type', 'edit_mode']);
const PATCH = new Set(['patch', 'input', 'command', 'diff']);
function writableText(v, key, out, depth = 0) {
  if (depth > 32) return out;
  if (typeof v === 'string') {
    if (!SKIP.has(key)) out.push(PATCH.has(key) ? linesFromApplyPatch(v) : v);   // only patch fields are parsed as patches
  } else if (Array.isArray(v)) {
    for (const x of v) writableText(x, key, out, depth + 1);
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) writableText(x, k, out, depth + 1);
  }
  return out;
}

// JSON string escapes in a truncated prefix, decoded well enough for the secret patterns.
const unescapeJson = (s) => s.replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (m, c) =>
  c[0] === 'u' ? String.fromCharCode(parseInt(c.slice(1), 16)) : ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[c] || c);

// { hits, partial }: hits are secret kinds found; partial means part of the input was not scanned.
function checkGrokWrite(input) {
  const ti = toolInput(input);
  if (typeof ti === 'string') {
    const hits = [...new Set([...scan(ti), ...scan(unescapeJson(ti))])];
    return { hits, partial: truncated(input) };
  }
  if (!isObj(ti)) return { hits: [], partial: truncated(input) };
  return { hits: scan(writableText(ti, '', []).filter(Boolean).join('\n')), partial: truncated(input) };
}

module.exports = { checkGrokShell, checkGrokWrite, writableText, commandFromRaw };
