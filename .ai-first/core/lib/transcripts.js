'use strict';
// Transcript / rollout parsers for local usage metrics (issue #37, Phase 2).
// Transcripts are the primary source: tokens, models, prompts, tools, denials,
// interrupts, compactions. Only numbers, ids, enums and model slugs leave this
// module; text is looked at in memory (lengths, leading markers) and dropped.
// Incremental: per-file byte offsets + seen ids live in `state` (state.json),
// so re-running never double counts.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const metrics = require('./metrics');
const prices = require('./prices');
const { DEFAULTS } = require('./config');
const { matchAny } = require('./glob');

const STATE_V = 2;  // 2: hashed file keys, unparsed by day, kit sessions
function newState() { return { v: STATE_V, files: {}, sessions: {}, days: {}, unparsed: {}, kit: {} }; }

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v, max = 128) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const inc = (obj, k, by = 1) => { if (k) obj[k] = (obj[k] || 0) + by; };

// ---------------------------------------------------------------- repo resolution
// Walk up from cwd to the git root on disk (no spawn); cache per cwd.
const repoCache = new Map();
function defaultResolveRepo(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return { repo: null, boarded: null };
  if (repoCache.has(cwd)) return repoCache.get(cwd);
  let out = { repo: null, boarded: null };
  try {
    let dir = path.resolve(cwd);
    for (;;) {
      if (fs.existsSync(path.join(dir, '.git'))) {
        let cfg = null;
        try { cfg = JSON.parse(fs.readFileSync(path.join(dir, '.ai-first', 'config.json'), 'utf8')); } catch { /* not boarded */ }
        out = { repo: metrics.repoId(dir), promptRepo: metrics.repoSource(dir), boarded: !!cfg && metrics.configEnabled(cfg) };
        if (cfg && typeof cfg.testCommandPattern === 'string') out.testPattern = cfg.testCommandPattern;
        if (cfg) { out.root = dir; if (Array.isArray(cfg.testGlobs)) out.testGlobs = cfg.testGlobs; }
        break;
      }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  } catch { /* unresolvable: leave null */ }
  repoCache.set(cwd, out);
  return out;
}

// ---------------------------------------------------------------- aggregates
function agentAgg() {
  return { sessions: {}, prompts: 0, prompt_chars: [], task_notifications: 0, interruptions: 0, denials: 0,
    tool_calls: 0, tool_failures: 0, bash_exit_nonzero: 0, compactions: 0, models: {},
    subagent: { input: 0, output: 0, cache_read: 0, cache_write: 0, requests: 0 }, permission_modes: {}, hosts: {},
    tests: { runs: 0, passed: 0, cycles: 0, first_pass: 0 }, active_ms: 0, commit_turns: [] };
}
// Phase 4 fields on aggregates written by an older plugin (state.json survives upgrades).
function p4(agg) {
  agg.tests ||= { runs: 0, passed: 0, cycles: 0, first_pass: 0 };
  agg.active_ms ||= 0;
  agg.commit_turns ||= [];
  return agg;
}

// ---------------------------------------------------------------- effectiveness (Phase 4)
// Commands are matched in memory only: the match result and exit code are kept, never the text.
const ACTIVE_GAP_CAP_MS = 5 * 60 * 1000;
const COMMIT_RE = /(?:^|[\s;&|(])git\s+(?:-\S+\s+(?:\S+\s+)?)*commit\b/;
// Shell commands that modify files (conservative; matched in memory, never stored): in-place
// sed/perl, output redirects to a file (not /dev/null, not fd dups like 2>&1), tee, mv/cp/rm/touch,
// git apply/checkout --/restore/am, patch, PowerShell file cmdlets/[System.IO.File] writes, and
// python/node one-liners that open a file for writing. Quoted strings are blanked first.
const EDIT_RE = new RegExp([
  String.raw`\bsed\s+(?:-[^\s]*\s+)*-[a-zA-Z]*i`, String.raw`\bperl\s+-[a-zA-Z]*i`,
  String.raw`(?:^|[^<>&0-9=-])>{1,2}\s*(?!&|\/dev\/null\b)[^\s&|;<>]`,
  String.raw`(?:^|[\s;&|(])(?:tee|mv|cp|rm|touch)\s`,
  String.raw`(?:^|[\s;&|(])git\s+(?:(?:apply|am|restore)\b|checkout\s+--(?:\s|$))`, String.raw`(?:^|[\s;&|(])patch\s`,
  // PowerShell (Codex on Windows): cmdlets and .NET calls that write, move or delete files
  String.raw`\b(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item)\b`,
  String.raw`\[System\.IO\.File\]::(?:Write|Append|Delete|Move|Copy)`
].join('|'));
// One-liners that write a file: needs the quoted code, so it is matched against the raw text.
const SCRIPT_EDIT_RE = /\b(?:python3?|node)\s+-[ce]\s.*(?:open\([^)]*['"][wa]|writeFile|\.write_text\()/;
// Quoted strings (commit messages, PR bodies, -e code) blanked before the test/commit/edit match.
const unquote = (c) => c.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
const CLAUDE_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CODEX_EDIT_TOOLS = new Set(['apply_patch', 'edit', 'write_file']);
const reCache = new Map();
const DEFAULT_TEST_RE = new RegExp(DEFAULTS.testCommandPattern);
function testRe(pattern) {
  if (typeof pattern !== 'string' || !pattern) return DEFAULT_TEST_RE;
  if (!reCache.has(pattern)) { let re = DEFAULT_TEST_RE; try { re = new RegExp(pattern); } catch { /* bad repo regex: default */ } reCache.set(pattern, re); }
  return reCache.get(pattern);
}
const cmdText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => typeof x === 'string').join(' ') : '');
// What a shell command is, for the metrics: 1 = test run, 2 = git commit, 3 = file edit,
// 4 = test run and commit in one chain (`npm test && git commit ...`), 0 = none.
function classify(command, repoInfo) {
  const c = cmdText(command);
  if (!c) return 0;
  const u = unquote(c);
  const isTest = testRe(repoInfo && repoInfo.testPattern).test(u), isCommit = COMMIT_RE.test(u);
  if (isTest) return isCommit ? 4 : 1;
  if (isCommit) return 2;
  return EDIT_RE.test(u) || SCRIPT_EDIT_RE.test(c) ? 3 : 0;
}
// f.eff: per-file effectiveness cursor (persisted in state.json; numbers and booleans only).
function eff(f) { return f.eff ||= { cycle: true, prompts: 0, committed: false, lastMs: null, pend: {} }; }
function onOutcome(agg, f, kind, first, ok) {
  p4(agg);
  const e = eff(f);
  if (kind === 4) { onOutcome(agg, f, 1, first, ok); onOutcome(agg, f, 2, false, ok); return; }
  if (kind === 1) {
    agg.tests.runs++; if (ok) agg.tests.passed++;
    if (first) { agg.tests.cycles++; if (ok) agg.tests.first_pass++; }
    notePrompt(f, { test_runs: 1, test_pass: ok ? 1 : 0, first_pass: first && ok ? 1 : 0 });
  } else if (kind === 2 && ok && !e.committed && !f.subagent) {
    e.committed = true; agg.commit_turns.push(e.prompts);
    notePrompt(f, { commit: true });
  }
}
function startRun(f, kind) {
  const e = eff(f);
  if (kind !== 1 && kind !== 4) return false;
  // TDD red step: only test files changed since the cycle opened, so a failing run is intended.
  const first = e.cycle && e.testOnly !== true;
  e.cycle = false; delete e.testOnly;
  return first;
}
// An edit opens a cycle. paths: files it touched (matched in memory, never stored); [] = unknown.
// e.testOnly: true while every edit in the open cycle hit a test file (testGlobs).
function onEdit(f, paths, repoInfo) {
  const e = eff(f);
  const allTest = paths.length > 0 && paths.every(p => isTestPath(p, repoInfo));
  e.testOnly = !e.cycle || e.testOnly === undefined ? allTest : e.testOnly && allTest;
  e.cycle = true;
}

function promptLineCounts(input, name) {
  if (!input || typeof input !== 'object') return { lines_added: 0, lines_removed: 0 };
  if (name === 'Write' && typeof input.content === 'string') return { lines_added: input.content.split(/\n/).length, lines_removed: 0 };
  const one = (oldS, newS) => ({
    lines_added: typeof newS === 'string' ? newS.split(/\n/).length : 0,
    lines_removed: typeof oldS === 'string' ? oldS.split(/\n/).length : 0
  });
  if (name === 'Edit' || name === 'NotebookEdit') return one(input.old_string, input.new_string);
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    let a = 0, r = 0;
    for (const e of input.edits || []) { const x = one(e && e.old_string, e && e.new_string); a += x.lines_added; r += x.lines_removed; }
    return { lines_added: a, lines_removed: r };
  }
  return { lines_added: 0, lines_removed: 0 };
}
function notePrompt(f, patch) {
  try { require('./prompts').addOutcome(f, patch); } catch { /* never break ingest */ }
}
// The open prompt turn of this transcript, if any (numbers and ids only; see prompts.openTurn).
function turnOf(f) { return f && !f.subagent && f.promptTurn ? f.promptTurn : null; }
function turnActive(f, ts) { const t = turnOf(f); if (t && ts && !(Date.parse(ts) < Date.parse(t.lastTs || 0))) t.lastTs = ts; }
// An agent reply: its length counts toward the turn; the latest one decides asked_back (DEC-012).
function turnReply(f, text) {
  const t = turnOf(f);
  if (!t || typeof text !== 'string' || !text) return;
  notePrompt(f, { asst_chars: text.length });
  t.lastQ = /\?\s*$/.test(text);
}
function turnModel(f, model, effort) {
  const t = turnOf(f);
  if (!t || !model || model === '<synthetic>') return;
  if (!t.model) { t.model = str(model, 80); t.effort = effort ? str(effort, 16) : null; }
}
// BUG-010: one spelling per host ('T3 Code' and 't3-code' are the same app).
function normHost(s) {
  if (typeof s !== 'string') return null;
  const h = s.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9.-]/g, '').replace(/-+/g, '-').slice(0, 32).replace(/^-|-$/g, '');
  return h || null;
}
// F42 / DEC-011: Codex approval and sandbox settings in Claude's permission-mode words.
// Unknown sandbox kinds keep a native label so nothing is guessed.
function codexPermissionMode(p) {
  if (!p || typeof p !== 'object') return null;
  const sandbox = p.sandbox_policy && typeof p.sandbox_policy === 'object' ? p.sandbox_policy.type : p.sandbox_policy;
  const mode = p.collaboration_mode && typeof p.collaboration_mode === 'object' ? p.collaboration_mode.mode : p.collaboration_mode;
  const ap = p.approval_policy;
  // never asks: 'never', or granular with every approval prompt switched off
  const g = ap && typeof ap === 'object' ? ap.granular : null;
  const neverAsks = ap === 'never' || (!!g && g.sandbox_approval === false && g.request_permissions === false && g.rules === false);
  if (mode === 'plan') return 'plan';
  if (typeof sandbox !== 'string' || !sandbox) return null;
  if (sandbox === 'danger-full-access') return neverAsks ? 'bypassPermissions' : 'default';
  if (sandbox === 'workspace-write') return 'acceptEdits';
  if (sandbox === 'read-only') return neverAsks ? 'plan' : 'default';
  return ('codex:' + sandbox.replace(/[^A-Za-z0-9._-]/g, '')).slice(0, 32);
}
function captureUserPrompt(state, f, opts, info) {
  try {
    const P = require('./prompts');
    const repoInfo = f.repo || { repo: null, boarded: null };
    P.closeTurn(f, opts.env || process.env);
    const rec = P.capture({
      agent: info.agent,
      session_id: info.session_id || f.sid,
      native_id: info.native_id || '',
      ts: info.ts,
      text: info.text,
      repo: repoInfo.promptRepo || repoInfo.repo,
      host: normHost(info.host || f.host),
      model: info.model || f.lastModel || null,
      effort: info.effort || f.lastEffort || null,
      permission_mode: info.permission_mode || null,
      images: info.images || 0,
      file_refs: info.file_refs || 0,
      seq: (f.promptSeq = (f.promptSeq || 0) + 1)
    }, { env: opts.env || process.env, config: opts.config, boarded: repoInfo.boarded === true, pending: true });
    if (rec) P.openTurn(f, rec);
  } catch { /* never break ingest */ }
}
function userMessageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(p => typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

function isTestPath(p, repoInfo) {
  const globs = (repoInfo && repoInfo.testGlobs) || DEFAULTS.testGlobs;
  let f = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
  const root = repoInfo && repoInfo.root ? String(repoInfo.root).replace(/\\/g, '/').replace(/\/$/, '') + '/' : null;
  if (root && f.toLowerCase().startsWith(root.toLowerCase())) f = f.slice(root.length);
  if (!/^(?:\/|[a-zA-Z]:\/)/.test(f)) return matchAny(f, globs);
  // absolute path outside a known root: try each tail (a/b/c, b/c, c)
  const parts = f.split('/');
  for (let i = 1; i < parts.length; i++) if (matchAny(parts.slice(i).join('/'), globs)) return true;
  return false;
}
function patchPaths(text) {
  const out = []; const re = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm; let m;
  while ((m = re.exec(String(text || '')))) out.push(m[1].trim());
  return out;
}
function codexToolPaths(p) {
  let t = p.input;
  if (typeof t !== 'string' && typeof p.arguments === 'string') { try { const a = JSON.parse(p.arguments); t = a.input || a.patch || (Array.isArray(a.command) ? a.command.join('\n') : ''); } catch { t = ''; } }
  return patchPaths(t);
}
function fileChangePaths(item) {
  const c = item.changes;
  if (Array.isArray(c)) return c.map(x => x && x.path).filter(x => typeof x === 'string');
  return c && typeof c === 'object' ? Object.keys(c) : [];
}
// The one interval merge (also used by the rollup): sorted copy, overlapping or touching
// intervals joined, so [0,10] + [10,20] is [0,20].
function mergeIntervals(iv) {
  const out = [];
  for (const x of [...iv].sort((a, b) => a[0] - b[0])) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]); }
  return out;
}
// Active intervals [start, end] ms, merged on write, so parallel sessions count once (wall clock).
// Lines arrive in time order, so the new interval almost always starts at or after the last one:
// extend or append in O(1); anything out of order falls back to a full merge.
function addInterval(iv, s, e) {
  const l = iv[iv.length - 1];
  if (!l || s > l[1]) { iv.push([s, e]); return; }          // after everything (iv is kept merged)
  if (s >= l[0]) { if (e > l[1]) l[1] = e; return; }        // overlaps or touches the last one
  const out = mergeIntervals([...iv, [s, e]]);
  iv.length = 0; iv.push(...out);
}
function activity(agg, f, ms) {
  if (f.subagent) return;                          // subagents run inside the parent's wall-clock time
  const e = eff(f);
  if (e.lastMs !== null && ms > e.lastMs) {
    const gap = Math.min(ms - e.lastMs, ACTIVE_GAP_CAP_MS);
    p4(agg).active_ms += gap;
    addInterval(agg.active_iv ||= [], ms - gap, ms);
    // per session too, for the day's peak concurrent sessions: keyed by session id, or by the
    // transcript's hashed file key when the id is not known yet (never one shared key, never text).
    // session_ms counts what went into session_iv: a bucket whose active_ms is larger also holds
    // time from before per-session intervals existed (an upgrade mid-day), so its peak is unknown.
    addInterval((agg.session_iv ||= {})[f.sid || `f:${f.k || '?'}`] ||= [], ms - gap, ms);
    agg.session_ms = (agg.session_ms || 0) + gap;
  }
  if (e.lastMs === null || ms > e.lastMs) e.lastMs = ms;
}
function modelAgg() {
  return { input: 0, cached_input: 0, input_uncached: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0,
    total: 0, requests: 0, usd: 0, efforts: {} };
}
// Repo unknown on disk (e.g. a removed worktree): bucket by session, so the rollup
// can tie it to a repo through that session's kit events ("?<sid>").
function bucket(state, date, repoInfo, agent, sid) {
  const day = state.days[date] ||= { repos: {}, sessions: { claude: {}, codex: {} } };
  const key = repoInfo.repo || (sid ? `?${sid}` : '(unknown)');
  const r = day.repos[key] ||= { boarded: repoInfo.boarded, agents: {} };
  if (repoInfo.boarded === true || (r.boarded === null && repoInfo.boarded === false)) r.boarded = repoInfo.boarded;
  return r.agents[agent] ||= agentAgg();
}
function touchSession(state, date, agg, agent, sid, host, topLevel) {
  if (!sid) return;
  if (!agg.sessions[sid]) { agg.sessions[sid] = 1; if (host) inc(agg.hosts, host); }
  if (topLevel) (state.days[date].sessions[agent] ||= {})[sid] = 1;
}
function addModel(agg, model, t, usd) {
  const m = agg.models[model] ||= modelAgg();
  for (const k of ['input', 'cached_input', 'input_uncached', 'output', 'cache_read', 'cache_write', 'reasoning', 'total']) m[k] += num(t[k]);
  m.requests += 1;
  m.usd = usd === null || m.usd === null ? null : m.usd + usd;
  return m;
}

// ---------------------------------------------------------------- file reading
function readNew(f, file, opts) {
  const st = fs.statSync(file);
  if (file.endsWith('.zst')) {
    if (f.size === st.size && f.mtimeMs === st.mtimeMs) return null;
    const zstd = opts.zstd === undefined ? zlib.zstdDecompressSync : opts.zstd;
    f.size = st.size; f.mtimeMs = st.mtimeMs;
    if (typeof zstd !== 'function') return { unparsed: true };
    let buf;
    try { buf = zstd(fs.readFileSync(file)); } catch { return { unparsed: true }; }
    // offsets count decompressed bytes, so a rollout read before compression resumes where it was
    const from = f.offset <= buf.length ? f.offset : 0;
    f.offset = buf.length;
    return { text: buf.subarray(from).toString('utf8') };
  }
  if (st.size < f.offset) f.offset = 0;                       // rewritten/truncated: ids still dedupe tokens
  f.size = st.size; f.mtimeMs = st.mtimeMs;
  if (st.size === f.offset) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(st.size - f.offset);
    fs.readSync(fd, buf, 0, buf.length, f.offset);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return null;                                  // no complete line yet
    f.offset += end + 1;
    return { text: buf.subarray(0, end + 1).toString('utf8') };
  } finally { fs.closeSync(fd); }
}

function* lines(text) {
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { yield JSON.parse(l); } catch { /* partial or foreign line */ }
  }
}

// ---------------------------------------------------------------- Claude
const CLAUDE_TYPES = new Set(['assistant', 'user', 'system', 'cost-state']);
const NOT_PROMPT = /^\s*(<local-command-stdout>|<local-command-caveat>|<system-reminder>)/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  // text blocks joined; images and other block types ignored; none => not text
  const texts = content.filter(b => b && b.type === 'text' && typeof b.text === 'string');
  return texts.length ? texts.map(b => b.text).join('') : null;
}

function claudeLine(state, f, o, opts) {
  if (!o || !CLAUDE_TYPES.has(o.type)) return;
  const sid = str(o.sessionId) || f.sid;
  if (sid) f.sid = sid;
  const sess = state.sessions[sid || '?'] ||= { agent: 'claude', repo: null, firstMs: null, lastDate: null, models: {}, cost: null, side: null };
  if (o.type === 'cost-state') {
    if (!f.subagent && o.modelUsage && typeof o.startTime === 'number') sess.cost = { startTime: o.startTime, modelUsage: costUsage(o.modelUsage) };
    return;
  }
  const ts = str(o.timestamp, 40);
  if (!ts || Number.isNaN(Date.parse(ts))) return;
  const date = opts.dateOf(ts);
  if (typeof o.cwd === 'string') f.repo = opts.resolveRepo(o.cwd);
  const repoInfo = f.repo || { repo: null, boarded: null };
  const agg = bucket(state, date, repoInfo, 'claude', sid);
  activity(agg, f, Date.parse(ts));
  if (!f.subagent) {
    const ms = Date.parse(ts);
    if (sess.firstMs === null || ms < sess.firstMs) sess.firstMs = ms;
  }
  sess.lastDate = date; sess.repo = repoInfo.repo;
  touchSession(state, date, agg, 'claude', sid, str(o.entrypoint, 40), !f.subagent);

  const msg = o.message || {};
  if (o.type === 'assistant') {
    turnActive(f, ts);
    if (msg.model && msg.model !== '<synthetic>') {
      f.lastModel = str(msg.model, 80);
      if (typeof o.effort === 'string') f.lastEffort = str(o.effort, 16);
      turnModel(f, msg.model, typeof o.effort === 'string' ? o.effort : null);
    }
    for (const b of Array.isArray(msg.content) ? msg.content : []) {
      if (b && b.type === 'text' && typeof b.text === 'string') turnReply(f, b.text);
      if (b && b.type === 'tool_use' && b.name === 'AskUserQuestion') notePrompt(f, { asked_back: true });
      if (b && b.type === 'tool_use' && b.id && !f.seen.tool[b.id]) {
        f.seen.tool[b.id] = 1; agg.tool_calls++;
        const lc = promptLineCounts(b.input, b.name);
        notePrompt(f, {
          tool_calls: 1,
          lines_added: lc.lines_added,
          lines_removed: lc.lines_removed,
          files_touched: CLAUDE_EDIT_TOOLS.has(b.name) ? 1 : 0,
          plan_exit: b.name === 'ExitPlanMode',
          subagents: /^(Task|Agent|TaskCreate)$/.test(b.name || '') ? 1 : 0
        });
        if (CLAUDE_EDIT_TOOLS.has(b.name)) onEdit(f, [b.input && (b.input.file_path || b.input.notebook_path)].filter(x => typeof x === 'string'), repoInfo);
        else if (b.name === 'Bash' && b.input) {
          const kind = classify(b.input.command, repoInfo);
          if (kind === 3) onEdit(f, [], repoInfo);      // shell edit: like Edit/Write (paths unknown)
          else if (kind) eff(f).pend[b.id] = [kind, startRun(f, kind) ? 1 : 0];
        }
      }
    }
    const u = msg.usage;
    if (!u || !msg.id || msg.model === '<synthetic>' || f.seen.msg[msg.id]) return;
    f.seen.msg[msg.id] = 1;
    const model = str(msg.model, 80) || 'unknown';
    const cw = num(u.cache_creation_input_tokens);
    const t = { input: num(u.input_tokens), input_uncached: num(u.input_tokens), output: num(u.output_tokens),
      cache_read: num(u.cache_read_input_tokens), cache_write: cw,
      reasoning: num((u.output_tokens_details || {}).thinking_tokens) };
    t.total = t.input + t.output + t.cache_read + t.cache_write;
    const w1h = num((u.cache_creation || {}).ephemeral_1h_input_tokens);
    const usd = prices.cost(opts.prices, model, { ...t, cache_write_1h: w1h, speed: u.speed });
    const m = addModel(agg, model, t, usd);
    notePrompt(f, { tok_in: t.input + t.cache_read + t.cache_write, tok_out: t.output, usd });
    if (typeof o.effort === 'string') inc(m.efforts, str(o.effort, 16));
    if (f.subagent) { for (const k of ['input', 'output', 'cache_read', 'cache_write']) agg.subagent[k] += t[k]; agg.subagent.requests++; }
    const sm = sess.models[model] ||= { input: 0, output: 0, cache_read: 0, cache_write: 0, usd: 0 };
    for (const k of ['input', 'output', 'cache_read', 'cache_write']) sm[k] += t[k];
    sm.usd = usd === null || sm.usd === null ? null : sm.usd + usd;
    return;
  }
  if (o.type === 'system') {
    if (o.subtype === 'compact_boundary') { agg.compactions++; notePrompt(f, { compacted: true }); }
    // The agent finished the turn (Stop hooks ran): finalize it now with its whole outcome.
    else if (o.subtype === 'stop_hook_summary' && turnOf(f)) { try { require('./prompts').closeTurn(f, opts.env || process.env); } catch { /* */ } }
    return;
  }
  // user lines
  const content = msg.content;
  const results = Array.isArray(content) ? content.filter(b => b && b.type === 'tool_result') : [];
  if (results.length) {
    turnActive(f, ts);
    if (o.toolDenialKind || (o.permissionDecision && o.permissionDecision.decision === 'reject')) { agg.denials++; notePrompt(f, { denials: 1 }); }
    for (const b of results) {
      if (b.is_error === true) { agg.tool_failures++; notePrompt(f, { tool_failures: 1 }); }
      const txt = typeof b.content === 'string' ? b.content : (textOf(b.content) || '');
      const m = /^Exit code (\d+)/.exec(txt);
      if (m && Number(m[1]) > 0) agg.bash_exit_nonzero++;
      const pend = f.eff && b.tool_use_id && f.eff.pend[b.tool_use_id];
      if (pend) {
        delete f.eff.pend[b.tool_use_id];
        const interrupted = o.toolUseResult && o.toolUseResult.interrupted === true;
        onOutcome(agg, f, pend[0], pend[1] === 1, b.is_error !== true && !(m && Number(m[1]) > 0) && !interrupted);
      }
    }
    return;
  }
  if (f.subagent || o.isSidechain) return;
  const text = textOf(content);
  if (text === null) return;
  if (/^\s*\[Request interrupted/.test(text)) { agg.interruptions++; notePrompt(f, { interrupted: true }); return; }
  if (/^\s*<task-notification>/.test(text)) { agg.task_notifications++; return; }
  if (o.isMeta || o.isCompactSummary || o.promptSource === 'system' || NOT_PROMPT.test(text)) return;
  agg.prompts++;
  eff(f).prompts++;
  agg.prompt_chars.push(text.length);
  if (typeof o.permissionMode === 'string') inc(agg.permission_modes, str(o.permissionMode, 32));
  const images = Array.isArray(content) ? content.filter(b => b && (b.type === 'image' || b.type === 'image_url')).length : 0;
  captureUserPrompt(state, f, opts, {
    agent: 'claude', session_id: sid, native_id: str(o.uuid) || str(msg.id) || `${sid}:${ts}`,
    ts, text, permission_mode: typeof o.permissionMode === 'string' ? o.permissionMode : null,
    host: str(o.entrypoint, 40) || f.host, model: f.lastModel, effort: f.lastEffort, images
  });
}

function costUsage(mu) {
  const out = {};
  for (const [m, u] of Object.entries(mu || {})) {
    if (!u || typeof u !== 'object') continue;
    out[String(m).slice(0, 80)] = { input: num(u.inputTokens), output: num(u.outputTokens), cache_read: num(u.cacheReadInputTokens),
      cache_write: num(u.cacheCreationInputTokens), usd: num(u.costUSD) };
  }
  return out;
}

// Decision 6: side calls (classifier, titles, compaction) = cost-state minus transcript,
// only when one process wrote the whole session (cost-state covers the last process only).
function sideEstimate(sess) {
  if (!sess.cost || sess.firstMs === null || sess.cost.startTime > sess.firstMs) return null;
  let tokens = 0, usd = 0;
  for (const [m, c] of Object.entries(sess.cost.modelUsage)) {
    const t = sess.models[m] || { input: 0, output: 0, cache_read: 0, cache_write: 0, usd: 0 };
    for (const k of ['input', 'output', 'cache_read', 'cache_write']) tokens += Math.max(0, c[k] - t[k]);
    usd += Math.max(0, c.usd - (t.usd || 0));
  }
  return { date: sess.lastDate, repo: sess.repo, tokens, usd };
}

// ---------------------------------------------------------------- Codex
function codexLine(state, f, o, opts) {
  if (!o || typeof o.type !== 'string') return;
  const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
  if (o.type === 'session_meta') {
    f.sid = str(p.session_id) || str(p.id) || f.sid;
    f.host = str(p.originator, 40);
    const local = opts.resolveRepo(typeof p.cwd === 'string' ? p.cwd : null);
    const urlRaw = p.git && typeof p.git.repository_url === 'string' ? p.git.repository_url : null;
    const url = urlRaw ? metrics.normalizeRemote(urlRaw) : null;
    const urlPrompt = urlRaw ? metrics.repoSourceFromUrl(urlRaw) : null;
    // the URL wins; the on-disk boarded flag only counts when it is the same repo
    f.repo = {
      repo: url || local.repo,
      promptRepo: urlPrompt || local.promptRepo || local.repo,
      boarded: !url || url === local.repo ? local.boarded : null
    };
    return;
  }
  if (o.type === 'turn_context') {
    const model = str(p.model, 80);
    const effort = str(p.effort, 16);
    if (p.turn_id) f.turns[p.turn_id] = { model, effort };
    if (model) f.lastModel = model;
    f.lastEffort = effort;
    f.lastPerm = codexPermissionMode(p);
  }
  const ts = str(o.timestamp, 40);
  if (!ts || Number.isNaN(Date.parse(ts))) return;
  const date = opts.dateOf(ts);
  const repoInfo = f.repo || { repo: null, boarded: null };
  const agg = bucket(state, date, repoInfo, 'codex', f.sid);
  touchSession(state, date, agg, 'codex', f.sid, f.host, true);
  activity(agg, f, Date.parse(ts));
  // The next prompt's lines are the user's time, not the open turn's (its duration stops earlier).
  const userLine = o.type === 'event_msg' && (p.type === 'user_message' || (p.type === 'item_completed' && p.item && p.item.type === 'UserMessage'));
  if (o.type !== 'turn_context' && !userLine) turnActive(f, ts);

  if (o.type === 'turn_context') {
    if (p.effort && f.lastModel) inc((agg.models[f.lastModel] ||= { ...modelAgg(), requests: 0 }).efforts, str(p.effort, 16));
    return;
  }
  if (o.type === 'compacted') { agg.compactions++; notePrompt(f, { compacted: true }); return; }
  if (o.type === 'token_usage_record') {
    f.hasRecords = true;
    const rid = str(p.response_id);
    if (rid && f.seen.msg[rid]) return;
    if (rid) f.seen.msg[rid] = 1;
    const turn = (p.turn_id && f.turns[p.turn_id]) || {};
    const model = turn.model || f.lastModel || 'unknown';
    const c = countCodexUsage(agg, model, p.usage || {}, opts);
    // cached_input is a subset of input; reasoning is inside output (OpenAI usage)
    notePrompt(f, { tok_in: c.t.input, tok_out: c.t.output, usd: c.usd });
    turnModel(f, turn.model || f.lastModel, turn.effort || f.lastEffort);
    return;
  }
  if (o.type === 'response_item') {
    if (p.type === 'custom_tool_call' || p.type === 'function_call') {
      agg.tool_calls++;
      notePrompt(f, { tool_calls: 1, files_touched: CODEX_EDIT_TOOLS.has(p.name) ? 1 : 0, asked_back: p.name === 'request_user_input' });
      if (CODEX_EDIT_TOOLS.has(p.name)) onEdit(f, codexToolPaths(p), repoInfo);
    }
    return;
  }
  if (o.type === 'event_msg') {
    if (p.type === 'token_count' && !f.hasRecords) {
      const tot = p.info && p.info.total_token_usage;
      if (tot) {
        const last = f.tcLast || {};
        const d = {};
        for (const k of ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']) d[k] = Math.max(0, num(tot[k]) - num(last[k]));
        f.tcLast = { ...tot };
        f.tcPending.push({ date, repo: repoInfo, model: f.lastModel || 'unknown', usage: d });
      }
      return;
    }
    if ((p.type === 'task_complete' || p.type === 'turn_aborted') && turnOf(f)) {
      const t = turnOf(f);
      if (p.type === 'task_complete' && typeof p.last_agent_message === 'string' && p.last_agent_message) t.lastQ = /\?\s*$/.test(p.last_agent_message);
      if (typeof p.duration_ms === 'number' && p.duration_ms >= 0) t.durS = Math.round(p.duration_ms / 1000);
      try { require('./prompts').closeTurn(f, opts.env || process.env, p.type === 'turn_aborted' ? { interrupted: true } : null); } catch { /* */ }
      return;
    }
    if (p.type !== 'item_completed' || !p.item) return;
    if (p.item.type === 'UserMessage') {
      agg.prompts++;
      eff(f).prompts++;
      const ctext = userMessageText(p.item.content);
      if (ctext) agg.prompt_chars.push(ctext.length);
      if (ctext) captureUserPrompt(state, f, opts, {
        agent: 'codex', session_id: f.sid, native_id: str(p.item.id) || str(p.item.item_id) || `${f.sid}:${ts}`,
        ts, text: ctext, host: f.host, model: f.lastModel || p.item.model, effort: f.lastEffort, permission_mode: f.lastPerm || null
      });
    } else if (p.item.type === 'AgentMessage') {
      turnReply(f, userMessageText(p.item.content));
    } else if (p.item.type === 'CommandExecution' && typeof p.item.exit_code === 'number') {
      if (p.item.exit_code !== 0) { agg.tool_failures++; notePrompt(f, { tool_failures: 1 }); }
      const kind = classify(p.item.command, repoInfo);
      if (kind === 3) onEdit(f, [], repoInfo);        // shell edit: like apply_patch (paths unknown)
      else if (kind) onOutcome(agg, f, kind, startRun(f, kind), p.item.exit_code === 0);
    } else if (p.item.type === 'FileChange') {
      onEdit(f, fileChangePaths(p.item), repoInfo);
    }
  }
}

function countCodexUsage(agg, model, u, opts) {
  const t = { input: num(u.input_tokens), cached_input: num(u.cached_input_tokens), cache_write: num(u.cache_write_input_tokens),
    output: num(u.output_tokens), reasoning: num(u.reasoning_output_tokens), total: num(u.total_tokens) };
  t.input_uncached = t.input - t.cached_input;     // cached_input is a subset of input
  t.cache_read = t.cached_input;
  const usd = prices.cost(opts.prices, model, t);
  addModel(agg, model, t, usd);
  return { t, usd };
}

// ---------------------------------------------------------------- Grok Build
// Source: the documented `grok usage <session-id>` JSON (Grok's sessions guide says to use it
// instead of reading session files). Discovery lists <GROK_HOME>/sessions/<encoded-cwd>/<id>/
// and stats usage.json; it never opens a transcript. The working directory comes from the
// URL-encoded group folder name (or its `.cwd` marker when the name was too long).
// State per session: numbers only (per-turn, per-model token vectors), keyed by a hash.
const GROK_TIMEOUT_MS = 15000;      // one `grok usage` call
const GROK_BUDGET_MS = 60000;       // the whole Grok pass of one rollup
const GROK_MAX_PER_RUN = 40;
const GROK_KEEP_TURNS = 5;          // recent turns kept in state; Grok can fold a late interjection into one
const GROK_FP_DAYS = 40;            // fork dedupe: a fingerprint lives while its session exists, then this long
const GROK_FP_MAX = 100000;         // hard cap on stored fingerprints (oldest turns dropped first)
const GROK_MIN_CALL_MS = 3000;      // below this much budget, the next call waits for the next rollup
const GROK_RETRY_MS = 3600e3;       // first retry after a failed report; doubles up to a day
const GROK_FIELDS = ['inputTokens', 'cachedReadTokens', 'cacheCreationTokens', 'outputTokens', 'reasoningTokens', 'modelCalls'];

function grokHome(env = process.env) {
  return (env && env.GROK_HOME) || path.join(require('os').homedir(), '.grok');
}
function grokCwd(groupDir, name) {
  try {
    const marker = fs.readFileSync(path.join(groupDir, '.cwd'), 'utf8').split(/\r?\n/)[0].trim();
    if (marker && path.isAbsolute(marker)) return marker.slice(0, 4096);
  } catch { /* no marker: the folder name is the encoded path */ }
  try { const cwd = decodeURIComponent(name); return path.isAbsolute(cwd) ? cwd : null; } catch { return null; }
}
const SID_RE = /^[A-Za-z0-9._-]{1,128}$/;
// [{ sid, cwd, usageFile, size, mtimeMs }] for sessions with a usage.json, newest first. Ids only,
// no content. Subagent sessions are left out: Grok names each one after its subagent id, lists
// it as <parent session>/subagents/<id>/, and already adds its spend to the parent's turns.
function grokSessions(env = process.env) {
  const root = path.join(grokHome(env), 'sessions');
  const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const out = [];
  const children = new Set();
  for (const g of ls(root)) {
    if (!g.isDirectory()) continue;
    const gdir = path.join(root, g.name);
    let cwd;
    for (const s of ls(gdir)) {
      if (!s.isDirectory() || !SID_RE.test(s.name)) continue;
      const sdir = path.join(gdir, s.name);
      for (const c of ls(path.join(sdir, 'subagents'))) if (c.isDirectory()) children.add(c.name);
      const usageFile = path.join(sdir, 'usage.json');
      let st;
      try { st = fs.statSync(usageFile); } catch { continue; }
      if (!st.isFile()) continue;
      if (cwd === undefined) cwd = grokCwd(gdir, g.name);
      out.push({ sid: s.name, cwd, usageFile, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  return out.filter(s => !children.has(s.sid)).sort((a, b) => b.mtimeMs - a.mtimeMs);
}
function grokBin(env, opts) {
  if (opts.grokBin) return opts.grokBin;
  if (env && env.AI_FIRST_GROK_BIN) return env.AI_FIRST_GROK_BIN;
  return 'grok';
}
function defaultGrokRun(sid, env, opts, timeout = GROK_TIMEOUT_MS) {
  const run = (bin) => require('child_process').spawnSync(bin, ['usage', sid],
    { encoding: 'utf8', timeout, windowsHide: true, env, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  let r = run(grokBin(env, opts));
  if (r.error && r.error.code === 'ENOENT' && !opts.grokBin && !(env && env.AI_FIRST_GROK_BIN)) {
    // cron / Task Scheduler PATHs often lack the installer's default bin dir
    const fallback = path.join(require('os').homedir(), '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
    if (fs.existsSync(fallback)) r = run(fallback);
  }
  if (r.error) return { status: null, missing: r.error.code === 'ENOENT', timedOut: r.error.code === 'ETIMEDOUT', stdout: '' };
  return { status: r.status, stdout: r.stdout || '' };
}
function grokVector(u) { return GROK_FIELDS.map(k => num(u && u[k])); }
function grokRows(turn) {
  const mu = turn && turn.modelUsage && typeof turn.modelUsage === 'object' ? Object.entries(turn.modelUsage) : [];
  const rows = mu.filter(([m, u]) => m && u && typeof u === 'object').map(([m, u]) => [String(m).slice(0, 80), u]);
  return rows.length ? rows : [[str(turn.primaryModelId, 80) || 'unknown', turn]];
}
// Grok flags a summary whose cost covers only some calls (costIsPartial) or whose usage was
// cut short (usageIsIncomplete). Its USD is then unknown: counted as null, never estimated.
const grokPartial = (...xs) => xs.some(x => x && (x.costIsPartial === true || x.usageIsIncomplete === true));
function countGrokUsage(agg, model, d, ticks, opts, partial) {
  const [input, cached, cacheWrite, output, reasoning, calls] = d;
  const t = { input, cached_input: cached, input_uncached: Math.max(0, input - cached), cache_read: cached,
    cache_write: cacheWrite, output, reasoning, total: input + output };
  let usd;
  if (partial) usd = null;
  else if (ticks !== null) usd = ticks / 1e10;                  // Grok's own cost (1e10 ticks per USD)
  else {
    // price-table fallback: long-context tiers apply per request, so price the mean request
    const k = calls > 0 ? calls : 1;
    const per = prices.cost(opts.prices, model, { input: input / k, cached_input: cached / k, cache_write: 0, output: output / k });
    usd = per === null ? null : per * k;
  }
  const m = addModel(agg, model, t, usd);
  m.requests += Math.max(0, calls - 1);                         // addModel counted one
}
const grokKey = (sid) => crypto.createHash('sha256').update(`grok:${sid}`).digest('hex').slice(0, 24);
// A fork copies its parent's usage.json verbatim (same turn numbers and endedAt), and Grok's
// totals include inherited history. A content-free fingerprint per turn lets the first session
// that reports a turn own it; the same turn in another session is not counted again.
const grokTurnFp = (n, endedAt, cur) => crypto.createHash('sha256').update(`grok-turn:${n}|${endedAt}|${JSON.stringify(cur)}`).digest('hex').slice(0, 24);
function ingestGrokSession(state, s, out, opts) {
  const key = grokKey(s.sid);
  const f = state.files[key] ||= { agent: 'grok', size: 0, mtimeMs: 0, sid: s.sid, turns: {}, maxTurn: 0 };
  f.turns ||= {}; f.maxTurn ||= 0;
  const fps = state.grok.turns;
  const repoInfo = opts.resolveRepo(s.cwd) || { repo: null, boarded: null };
  const turns = Array.isArray(out.turns) ? out.turns : [];
  for (const turn of turns) {
    const n = num(turn && turn.turnNumber);
    if (!n || (n <= f.maxTurn - GROK_KEEP_TURNS && !f.turns[n])) continue;  // old and already counted
    const ended = str(turn.endedAt, 40);
    const ts = ended || str(out.updatedAt, 40);
    const date = ts && !Number.isNaN(Date.parse(ts)) ? opts.dateOf(ts) : metrics.localDate(new Date(s.mtimeMs));
    const isNew = !f.turns[n];
    const cur = {};
    for (const [model, u] of grokRows(turn)) {
      const v = grokVector(u);
      const ticks = typeof u.costUsdTicks === 'number' && Number.isFinite(u.costUsdTicks) ? u.costUsdTicks : null;
      v.push(ticks === null ? -1 : ticks);
      cur[model] = v;
    }
    const fp = ended ? grokTurnFp(n, ended, cur) : null;      // turn number, end time and numbers only
    const owner = fp && fps[fp];
    if (isNew && owner && owner.k !== key) {                    // inherited from a parent (fork): already counted there
      f.turns[n] = cur;
      if (n > f.maxTurn) f.maxTurn = n;
      continue;
    }
    if (fp && !owner) fps[fp] = { k: key, d: date, s: opts.grokToday };
    const agg = bucket(state, date, repoInfo, 'grok', s.sid);
    touchSession(state, date, agg, 'grok', s.sid, null, true);
    const prev = f.turns[n] || {};
    for (const [model, u] of grokRows(turn)) {
      const v = cur[model];
      const p = prev[model] || [];
      const d = v.slice(0, GROK_FIELDS.length).map((x, i) => Math.max(0, x - num(p[i])));
      if (!d.some(x => x > 0)) continue;
      // Grok's tick total only replaces the price table when every earlier part of this turn
      // was counted from ticks too; otherwise the earlier part would be counted twice.
      const ticks = v[GROK_FIELDS.length] >= 0 ? v[GROK_FIELDS.length] : null;
      const pt = p.length ? p[GROK_FIELDS.length] : 0;
      const useTicks = ticks !== null && typeof pt === 'number' && pt >= 0;
      countGrokUsage(agg, model, d, useTicks ? Math.max(0, ticks - pt) : null, opts, grokPartial(u, turn));
    }
    if (isNew) { agg.prompts++; }
    f.turns[n] = cur;
    if (n > f.maxTurn) f.maxTurn = n;
  }
  for (const k of Object.keys(f.turns)) if (Number(k) <= f.maxTurn - GROK_KEEP_TURNS) delete f.turns[k];
  f.size = s.size; f.mtimeMs = s.mtimeMs;
}
// One pass over changed sessions, newest first, within a call cap and a total time budget.
// A session whose report fails is retried only after its usage.json changes or a backoff
// (1 h, doubling to 24 h) passes, so failing sessions cannot starve healthy ones.
function ingestGrok(state, opts, live) {
  const env = opts.env || process.env;
  const clock = opts.grokClock || Date.now;
  const runUsage = opts.grokRun || ((sid, timeout) => defaultGrokRun(sid, env, opts, timeout));
  const max = opts.grokMax || GROK_MAX_PER_RUN;
  const budget = opts.grokBudgetMs || GROK_BUDGET_MS;
  const g = state.grok ||= {};
  g.turns ||= {}; g.failed ||= {};
  const start = clock();
  const today = metrics.localDate(new Date(start));
  opts = { ...opts, grokToday: today };
  let calls = 0;
  const sessions = grokSessions(env);
  for (const s of sessions) live.add(grokKey(s.sid));        // before any early exit: kept state is never re-counted
  try {
    for (const s of sessions) {
      const key = grokKey(s.sid);
      const f = state.files[key];
      if (f && f.size === s.size && f.mtimeMs === s.mtimeMs) continue;
      const bad = g.failed[key];
      if (bad && bad.size === s.size && bad.mtimeMs === s.mtimeMs
        && clock() - bad.at < Math.min(864e5, GROK_RETRY_MS * 2 ** Math.min(5, bad.n - 1))) continue;
      const left = budget - (clock() - start);
      if (calls >= max || left < GROK_MIN_CALL_MS) break;         // the rest waits for the next rollup
      calls++;
      let ok = false;
      try {
        const timeout = Math.min(GROK_TIMEOUT_MS, left);
        const r = runUsage(s.sid, timeout);
        if (r && r.missing) return;                               // no grok binary: nothing more to try
        if (r && r.timedOut && timeout < GROK_TIMEOUT_MS) continue; // cut short by the budget: not the session's fault
        if (r && r.status === 0) {
          const out = JSON.parse(String(r.stdout || '').trim());
          if (out && typeof out === 'object') { ingestGrokSession(state, s, out, opts); ok = true; }
        }
      } catch { /* one bad report never fails the rollup */ }
      if (ok) delete g.failed[key];
      else g.failed[key] = { size: s.size, mtimeMs: s.mtimeMs, at: clock(), n: (bad ? bad.n : 0) + 1 };
    }
  } finally {
    for (const k of Object.keys(g.failed)) if (!live.has(k)) delete g.failed[k];
    // A fingerprint is kept while the session that owns it exists, since any later fork of that
    // session copies its turns; after the session is gone it is kept GROK_FP_DAYS more.
    const cutoff = metrics.localDate(new Date(clock() - GROK_FP_DAYS * 864e5));
    for (const [fp, o] of Object.entries(g.turns)) {
      if (!o) { delete g.turns[fp]; continue; }
      if (live.has(o.k)) o.s = today;
      else if (!(o.s >= cutoff)) delete g.turns[fp];
    }
    const all = Object.entries(g.turns);
    if (all.length > GROK_FP_MAX) for (const [fp] of all.sort((a, b) => (a[1].d < b[1].d ? -1 : 1)).slice(0, all.length - GROK_FP_MAX)) delete g.turns[fp];
  }
}

// ---------------------------------------------------------------- driver
// State key per transcript: a hash, never a path (privacy). Codex rollouts keep their
// file name when archived (sessions/ -> archived_sessions/) or compressed (.zst), so
// their key is the name: a moved rollout continues from its offset and seen ids.
function fileKey(file, agent) {
  const id = agent === 'codex' ? `codex:${path.basename(file).replace(/\.zst$/, '')}` : `${agent}:${path.resolve(file)}`;
  return crypto.createHash('sha256').update(id).digest('hex').slice(0, 24);
}
// Local day a skipped file belongs to: the sessions/YYYY/MM/DD folder, else its mtime.
function fileDate(file, mtimeMs) {
  const m = /[\\/](\d{4})[\\/](\d{2})[\\/](\d{2})[\\/][^\\/]+$/.exec(file);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : metrics.localDate(new Date(mtimeMs));
}

const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
function ingestFile(state, file, agent, opts = {}) {
  const o = { dateOf: (ts) => metrics.localDate(new Date(ts)), resolveRepo: defaultResolveRepo, prices: prices.load() };
  for (const [k, v] of Object.entries(opts)) if (v !== undefined) o[k] = v;
  const key = fileKey(file, agent);
  const f = state.files[key] ||= { agent, offset: 0, size: 0, mtimeMs: 0, subagent: !!opts.subagent, sid: null, repo: null,
    seen: { msg: {}, tool: {} }, turns: {}, lastModel: null, lastEffort: null, hasRecords: false, tcLast: null, host: null };
  f.tcPending = [];
  f.k = key;   // hashed file key: names a session whose id is not known yet (peak concurrency)
  let chunk;
  try { chunk = readNew(f, file, o); } catch { return false; }
  if (!chunk) return false;
  if (chunk.unparsed) { state.unparsed[key] = fileDate(file, f.mtimeMs); return false; }
  delete state.unparsed[key];
  for (const line of lines(chunk.text)) {
    try { (agent === 'codex' ? codexLine : claudeLine)(state, f, line, o); } catch { /* skip odd line */ }
  }
  if (agent === 'codex' && !f.hasRecords) {
    for (const x of f.tcPending) countCodexUsage(bucket(state, x.date, x.repo, 'codex', f.sid), x.model, x.usage, o);
  }
  delete f.tcPending;
  if (agent === 'claude' && f.sid && state.sessions[f.sid]) state.sessions[f.sid].side = sideEstimate(state.sessions[f.sid]);
  // An open turn stays open (BUG-006): its later tools, tokens and replies arrive in a later pass.
  return true;
}

// Session files to look at. Claude: <projects>/<slug>/<session>.jsonl and
// <session>/subagents/agent-*.jsonl. Codex: sessions/**/rollout-*.jsonl[.zst] + archived_sessions.
function listFiles(env = process.env) {
  const home = require('os').homedir();
  const claudeRoot = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  const codexRoot = env.CODEX_HOME || path.join(home, '.codex');
  const out = [];
  const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const proj of ls(claudeRoot)) {
    if (!proj.isDirectory()) continue;
    const pdir = path.join(claudeRoot, proj.name);
    for (const e of ls(pdir)) {
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push({ file: path.join(pdir, e.name), agent: 'claude', subagent: false });
      else if (e.isDirectory()) {
        const sdir = path.join(pdir, e.name, 'subagents');
        for (const s of ls(sdir)) if (s.isFile() && s.name.endsWith('.jsonl')) out.push({ file: path.join(sdir, s.name), agent: 'claude', subagent: true });
      }
    }
  }
  const walk = (d) => {
    for (const e of ls(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^rollout-.*\.jsonl(\.zst)?$/.test(e.name)) out.push({ file: p, agent: 'codex', subagent: false });
    }
  };
  walk(path.join(codexRoot, 'sessions'));
  walk(path.join(codexRoot, 'archived_sessions'));
  // main transcripts before their subagent files, so the side-call estimate sees both
  return out.sort((a, b) => Number(a.subagent) - Number(b.subagent));
}

function ingestAll(state, opts = {}) {
  opts = { dateOf: (ts) => metrics.localDate(new Date(ts)), resolveRepo: defaultResolveRepo, prices: prices.load(), ...defined(opts) };
  const live = new Set();
  let lastSave = 0;
  for (const { file, agent, subagent } of listFiles(opts.env || process.env)) {
    const key = fileKey(file, agent);
    live.add(key);
    try {
      const f = state.files[key];
      if (f) { const st = fs.statSync(file); if (st.size === f.size && st.mtimeMs === f.mtimeMs) continue; }
      // BUG-005: save progress after each changed file, so a killed run re-reads at most one file.
      // At most one save per saveEveryMs (state.json can be several MB); a re-read is deduplicated.
      if (ingestFile(state, file, agent, { ...opts, subagent }) && opts.onFile) {
        const every = opts.saveEveryMs != null ? opts.saveEveryMs : 2000;
        if (!lastSave || Date.now() - lastSave >= every) { opts.onFile(); lastSave = Date.now(); }
      }
    } catch { /* never fail the rollup on one file */ }
  }
  closeIdleTurns(state, opts.env || process.env, opts.nowMs || Date.now());
  try { ingestGrok(state, opts, live); } catch { /* Grok usage is best effort */ }
  // transcripts deleted by the agent's cleanup: drop their offsets and seen ids
  for (const k of Object.keys(state.files)) if (!live.has(k)) delete state.files[k];
  for (const k of Object.keys(state.unparsed)) if (!live.has(k)) delete state.unparsed[k];
  return state;
}

// A turn the agent never closed (no Stop summary, session killed) is finalized once it has been
// idle for TURN_IDLE_MS, so its prompt still uploads with the outcome seen so far.
const TURN_IDLE_MS = 30 * 60 * 1000;
function closeIdleTurns(state, env = process.env, nowMs = Date.now()) {
  let n = 0;
  for (const f of Object.values(state.files || {})) {
    const t = f && f.promptTurn;
    if (!t) continue;
    const last = Date.parse(t.lastTs || t.started);
    if (Number.isFinite(last) && nowMs - last < TURN_IDLE_MS) continue;
    try { require('./prompts').closeTurn(f, env); n++; } catch { /* */ }
  }
  return n;
}

module.exports = { normHost, codexPermissionMode, closeIdleTurns, TURN_IDLE_MS, mergeIntervals, addInterval, classify, ACTIVE_GAP_CAP_MS, fileKey, newState, ingestFile, ingestAll, listFiles, defaultResolveRepo, sideEstimate, STATE_V,
  grokSessions, grokHome, ingestGrok };
