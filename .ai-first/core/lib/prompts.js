'use strict';
// Prompt collection (DEC-007): eligibility, record building, local capture.
// No network. Hooks may require this only through transcripts.js, which must
// never reach prompt-share.js. Fail closed and never throw to the caller.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const metrics = require('./metrics');
const outbox = require('./prompt-outbox');
const redact = require('./redact');
const schema = require('./prompt-schema');

const SCHEMA_V = 1;
const MAX_TEXT = 4000;
const MAX_PER_DAY = 1000;
const AGENTS = new Set(['claude', 'codex', 'grok', 'opencode']);
const KINDS = new Set(['typed', 'slash_command', 'resume_typed']);

// Shipped enabled in 0.16.0. Env AI_FIRST_PROMPTS=0 / prompts off still stops it.
const PROMPTS_ENABLED = true;

const PROMPT_NOTICE = [
  'Prompt collection is off until you accept.',
  '  If you run "ai-first prompts accept", the prompts you type from then on in your team\'s project repos are captured, with the repo name, along with counts of what each prompt led to. Nothing typed before you accept is sent.',
  '  Removed on this machine first: secrets, passwords, detected personal data, absolute paths, and pasted logs, data and code blocks. Never sent: assistant replies, tool output, and commands.',
  '  Only higher management can see raw prompts. They are used to create metrics and scores, and are auto-deleted after 60 days.',
  '  Accepting confirms your GitHub login once: you enter a one-time code on github.com (or use an Ed25519 or RSA SSH key on your GitHub account).',
  '  Skip one prompt: start it with [private]. Stop collection: ai-first prompts off. Drop queued prompts: ai-first prompts forget.',
  '  Delete what was sent: ai-first prompts purge --remote (undo: ai-first prompts undo --remote).',
  '  See what would be sent: ai-first prompts preview --dry-run. Review your own: ai-first prompts me.',
];

function noticeId() {
  return 'p:' + crypto.createHash('sha256').update(PROMPT_NOTICE.join('\n')).digest('hex').slice(0, 12);
}

function salt(env = process.env) {
  const f = path.join(metrics.baseDir(env), 'prompt-salt.json');
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (j && typeof j.salt === 'string' && /^[0-9a-f-]{36}$/.test(j.salt)) return j.salt;
  } catch { /* new */ }
  const s = crypto.randomUUID();
  try {
    fs.mkdirSync(metrics.baseDir(env), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ salt: s, created_at: new Date().toISOString() }) + '\n', { mode: 0o600 });
  } catch { /* best effort; a new salt next time would only change uids of unsent records */ }
  return s;
}

function shortHash(...parts) {
  return crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
}

function detectLang(text) {
  const t = String(text || '');
  const deva = (t.match(/\p{Script=Devanagari}/gu) || []).length;
  const beng = (t.match(/\p{Script=Bengali}/gu) || []).length;
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const n = deva + beng + latin;
  if (!n) return 'other';
  if (deva && beng) return 'mixed';
  if (deva && latin && deva / n > 0.15 && latin / n > 0.15) return 'mixed';
  if (beng && latin && beng / n > 0.15 && latin / n > 0.15) return 'mixed';
  if (deva / (n || 1) > 0.3) return 'hi';
  if (beng / (n || 1) > 0.3) return 'bn';
  if (latin) return 'en';
  return 'other';
}

function emptyOutcome() { return schema.emptyOutcome(); }

function configFromCache(env) {
  return outbox.readJson(outbox.configCacheFile(env));
}

// Capture allowlist: a repo in these GitHub orgs is in scope only when it is also boarded
// (has .ai-first/config.json; DEC-010). Keep this equal to PromptSchema.ALLOWED_ORGS and to
// prompt_config.orgs. Identity and membership checks stay on Nature-Technologies; separate list.
function compiledOrgs() { return schema.ALLOWED_ORGS.slice(); }

const REPO_PAIR_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;
function looksLikePath(s) {
  const t = String(s || '');
  return /^(?:[A-Za-z]:)?[\\/]/.test(t) || t.includes('..') || /\\/.test(t);
}
// Only github.com remotes (and already-final owner/name labels) are kept.
// Every other host, a local path, an Azure DevOps remote, or a missing remote
// is skipped — nothing is stored, and no local/<hash> fallback is used.
function repoField(raw, _env) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parsed = metrics.parseRemote(s);
  if (parsed && parsed.host && parsed.host !== 'github.com') return null;
  if (parsed && parsed.host === 'github.com' && parsed.owner && parsed.name) {
    const label = `${parsed.owner}/${parsed.name}`;
    return REPO_PAIR_RE.test(label) ? label : null;
  }
  const compact = s.replace(/\\/g, '/').replace(/\/+$/, '');
  if (REPO_PAIR_RE.test(compact) && !looksLikePath(compact)) return compact;
  return null;
}

function orgAllowed(repo, serverOrgs, env) {
  const label = REPO_PAIR_RE.test(String(repo || '')) ? String(repo) : repoField(repo, env);
  if (!label || !schema.validRepoLabel(label)) return false;
  // Same label rule as the server: known-format secrets only. The prompt-text
  // entropy rules flag ordinary names such as MarketPulseBackend or k8s-config.
  if (schema.labelHasKnownSecret(label)) return false;
  // No server list yet: the compiled allowlist applies.
  if (serverOrgs == null) return schema.orgOnList(label.split('/')[0], compiledOrgs());
  // A fetched or cached list is honoured as-is, including when it narrows
  // below the compiled list, is a superset, contains '*', or is empty
  // (fail closed: store nothing). Matching is case-insensitive.
  if (!Array.isArray(serverOrgs)) return false;
  return schema.orgOnList(label.split('/')[0], serverOrgs);
}

function isEligible(opts) {
  const env = opts.env || process.env;
  if (!PROMPTS_ENABLED) return { ok: false, reason: 'compiled_off' };
  // Per-repo metrics:off is already encoded as boarded=false by resolveRepo.
  if (opts.config !== undefined) {
    if (!metrics.enabled(opts.config, env)) return { ok: false, reason: 'metrics_off' };
  } else if (metrics.userOff(env)) {
    return { ok: false, reason: 'metrics_off' };
  }
  if (outbox.userPromptsOff(env)) return { ok: false, reason: 'prompts_off' };
  const acc = outbox.readAccept(env);
  if (!acc) return { ok: false, reason: 'not_accepted' };
  if (acc.notice_id !== noticeId()) return { ok: false, reason: 'notice_mismatch' };
  const cfg = opts.serverConfig || configFromCache(env);
  if (cfg) {
    if (cfg.enabled === false) return { ok: false, reason: 'server_disabled' };
    if (cfg.notice_id && cfg.notice_id !== noticeId()) return { ok: false, reason: 'server_notice_mismatch' };
  }
  const repo = repoField(opts.repo, env);
  if (!repo || !schema.validRepoLabel(repo) || schema.labelHasKnownSecret(repo)) return { ok: false, reason: 'repo' };
  if (!opts.boarded) return { ok: false, reason: 'not_boarded' };
  if (!orgAllowed(repo, cfg && cfg.orgs, env)) return { ok: false, reason: 'org' };
  if (opts.ts && new Date(opts.ts) < new Date(acc.accepted_at)) return { ok: false, reason: 'before_accept' };
  if (opts.agent && !AGENTS.has(opts.agent)) return { ok: false, reason: 'agent' };
  // `owner` comes from this same marker read, so a concurrent account switch cannot relabel the record.
  return { ok: true, accepted_at: acc.accepted_at, owner: typeof acc.login === 'string' && acc.login ? acc.login : null };
}

function isPrivate(text) {
  return /^\s*\[private\]/i.test(String(text || ''));
}

function slashName(text) {
  const m = /<command-name>\s*([^<]+)\s*<\/command-name>/i.exec(text)
    || /^\s*(\/[A-Za-z][\w:-]*)\b/.exec(text);
  return m ? m[1].trim() : null;
}

function buildRecord(fields, red, env) {
  const agent = fields.agent;
  const sid = fields.session_id || '';
  const native = fields.native_id || '';
  const uid = 'p_' + shortHash(salt(env), agent, sid, native);
  const session = 's_' + shortHash(salt(env), 'sess', agent, sid);
  return {
    pv: SCHEMA_V,
    uid, session,
    seq: fields.seq || 1,
    ts: fields.ts,
    date: fields.date || metrics.localDate(new Date(fields.ts)),
    agent,
    host: fields.host || null,
    repo: fields.repo,
    model: fields.model || null,
    effort: fields.effort || null,
    permission_mode: fields.permission_mode || null,
    kind: fields.kind && KINDS.has(fields.kind) ? fields.kind : 'typed',
    text: red.text,
    chars_orig: red.chars_orig,
    chars_kept: red.chars_kept,
    redactions: red.redactions || {},
    pastes: red.pastes || [],
    images: fields.images || 0,
    file_refs: fields.file_refs || 0,
    ide_selection: !!red.ide_selection,
    lang: detectLang(red.text),
    outcome: fields.outcome || emptyOutcome(),
    plugin_version: fields.plugin_version || null,
    rules_v: red.rules_v
  };
}

const SPEC_KEYS = new Set(['pv','uid','session','seq','ts','date','agent','host','repo','model','effort',
  'permission_mode','kind','text','chars_orig','chars_kept','redactions','pastes','images','file_refs',
  'ide_selection','lang','outcome','plugin_version','rules_v']);

function validate(rec) {
  if (!rec || typeof rec !== 'object' || rec.pv !== SCHEMA_V) throw new Error('prompt field .pv not allowed');
  for (const k of Object.keys(rec)) if (!SPEC_KEYS.has(k)) throw new Error(`prompt field .${k} not allowed`);
  if (typeof rec.uid !== 'string' || !/^p_[0-9a-f]{16}$/.test(rec.uid)) throw new Error('prompt field .uid not allowed');
  if (typeof rec.text !== 'string' || rec.text.length > MAX_TEXT + 80) throw new Error('prompt field .text not allowed');
  if (rec.agent && !AGENTS.has(rec.agent)) throw new Error('prompt field .agent not allowed');
  return rec;
}

// Process-wide counters. Never store objects on process.env: Node stringifies them.
function emptyStats() {
  return { withheld: { private: 0, forget: 0, redactor_error: 0, withheld_risk: 0, rejected: 0, sampled: 0 }, skipped: 0, captured: 0 };
}
let STATS = emptyStats();
function stats() { return STATS; }
function resetStats() { STATS = emptyStats(); return STATS; }

function bump(key, sub) {
  const s = stats();
  if (sub) { s[key][sub] = (s[key][sub] || 0) + 1; }
  else s[key] = (s[key] || 0) + 1;
}

function countToday(env, date) {
  return outbox.readJsonl(outbox.dateFile(env, date)).length;
}

function capture(fields, opts = {}) {
  try {
    const env = opts.env || process.env;
    const repo = repoField(fields.repo, env);
    const el = isEligible({ ...opts, env, repo, boarded: opts.boarded, ts: fields.ts, agent: fields.agent, config: opts.config });
    if (!el.ok) { bump('skipped'); return null; }
    if (!el.owner) { bump('skipped'); return null; } // ownership cannot be established: never capture
    const raw = fields.text;
    if (raw == null || typeof raw !== 'string') { bump('skipped'); return null; }
    if (isPrivate(raw)) { bump('withheld', 'private'); return null; }
    const date = fields.date || metrics.localDate(new Date(fields.ts));
    if (countToday(env, date) >= MAX_PER_DAY) { bump('withheld', 'sampled'); return null; }
    const identity = metrics.readIdentity(env) || {};
    const red = redact.redact(raw, { ownEmails: [identity.git_email].filter(Boolean) });
    if (!red.ok) { bump('withheld', red.reason === 'withheld_risk' ? 'withheld_risk' : 'redactor_error'); return null; }
    let kind = fields.kind || 'typed';
    const cmd = slashName(raw);
    if (cmd) kind = 'slash_command';
    const rec = buildRecord({ ...fields, repo, kind, date, plugin_version: fields.plugin_version || pluginVersion() }, red, env);
    validate(rec);
    // F41: stamp the accepting account on the local copy only (`_owner` is stripped before upload).
    // Upload sends a record only when its owner is the currently accepted login.
    const stored = { ...rec, _owner: el.owner };
    // open turns go to pending; closed records with outcome go to the date file
    outbox.queueAppend(env, opts.pending ? 'pending' : 'date', date, stored);
    bump('captured');
    return rec;
  } catch {
    try { bump('withheld', 'redactor_error'); } catch { /* */ }
    return null;
  }
}

function finalizePending(uid, outcome, env = process.env, fields) {
  try {
    return outbox.queueFinalize(env, uid, outcome, emptyOutcome(), { fields });
  } catch { return false; }
}

// BUG-008: the version that captured the record (the upload's version can be a later one).
let VERSION;
function pluginVersion() {
  if (VERSION !== undefined) return VERSION;
  VERSION = null;
  for (const f of [path.join(__dirname, '..', 'version.json'), path.join(__dirname, '..', '..', 'package.json')]) {
    try { const v = JSON.parse(fs.readFileSync(f, 'utf8')).version; if (typeof v === 'string' && v) { VERSION = v; break; } } catch { /* next */ }
  }
  return VERSION;
}

function forgetLocked({ last, session, today, env = process.env } = {}) {
  const todayStr = metrics.localDate();
  const drop = (recs) => {
    let n = 0;
    const keep = [];
    for (const r of recs) {
      if (session && r.session === session) { n++; continue; }
      if (today && r.date === todayStr) { n++; continue; }
      keep.push(r);
    }
    return { keep, n };
  };
  let n = 0;
  const dates = new Set();
  try { for (const f of fs.readdirSync(outbox.dir(env))) { const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f); if (m) dates.add(m[1]); } } catch { /* */ }
  if (last) {
    // Exactly one record: the newest by ts across pending and every unsent day file.
    const files = [outbox.pendingFile(env), ...[...dates].map(d => outbox.dateFile(env, d))];
    let best = null;
    for (const file of files) {
      const recs = outbox.readJsonl(file);
      recs.forEach((r, i) => {
        const t = Date.parse(r && r.ts) || 0;
        if (!best || t >= best.t) best = { file, recs, i, t };
      });
    }
    if (!best) return 0;
    best.recs.splice(best.i, 1);
    outbox.writeJsonl(best.file, best.recs);
    bump('withheld', 'forget');
    return 1;
  }
  const pend = outbox.readJsonl(outbox.pendingFile(env));
  const p = drop(pend); outbox.writeJsonl(outbox.pendingFile(env), p.keep); n += p.n;
  if (today) dates.add(todayStr);
  for (const d of dates) {
    const recs = outbox.readJsonl(outbox.dateFile(env, d));
    const r = drop(recs);
    if (r.n) { outbox.writeJsonl(outbox.dateFile(env, d), r.keep); n += r.n; }
  }
  if (n) bump('withheld', 'forget');
  return n;
}

// F41: forget rewrites the queue, so it runs under the prompts lock (spilled records merged first).
function forget(opts = {}) {
  const env = opts.env || process.env;
  return outbox.withLock(env, () => { outbox.mergeSpill(env); return forgetLocked(opts); }, { waitMs: 5000 });
}

function dryRun(env = process.env, date) {
  const dates = date ? [date] : outbox.pendingDates(env).concat([metrics.localDate()]).filter((v, i, a) => a.indexOf(v) === i).sort();
  const records = [];
  for (const d of dates) records.push(...outbox.readJsonl(outbox.dateFile(env, d)));
  records.push(...outbox.readJsonl(outbox.pendingFile(env)));
  // Show what would be sent: only the accepted account's records, without the local owner tag.
  const me = String((outbox.readAccept(env) || {}).login || '').toLowerCase();
  for (let i = records.length - 1; i >= 0; i--) {
    if (!me || String(records[i]._owner || '').toLowerCase() !== me) { records.splice(i, 1); continue; }
    const { _owner, ...sendable } = records[i]; records[i] = sendable;
  }
  return { dates, records, bytes: Buffer.byteLength(JSON.stringify(records)), accept: outbox.readAccept(env), off: outbox.userPromptsOff(env), stats: stats() };
}

function statusView(env = process.env) {
  const acc = outbox.readAccept(env);
  const st = outbox.readJson(outbox.statusFile(env)) || {};
  const cfg = configFromCache(env);
  return {
    accepted: !!acc,
    accepted_at: acc && acc.accepted_at,
    notice_id: noticeId(),
    accepted_notice_id: acc && acc.notice_id,
    notice_mismatch: !!(acc && acc.notice_id !== noticeId()),
    off: outbox.userPromptsOff(env),
    metrics_off: metrics.userOff(env),
    pending_dates: outbox.pendingDates(env),
    last: st.last || null,
    failed: st.failed || {},
    server: cfg ? { enabled: cfg.enabled, fetched_at: cfg.fetched_at, judge_enabled: cfg.judge_enabled } : null,
    token: !!outbox.readJson(outbox.tokenFile(env)),
    stats: stats()
  };
}

// Turn tracking used by transcripts.js. Lives on the parser's per-file object `f`, which is saved
// in state.json, so it holds numbers and ids only, never the record or its text (BUG-006). A turn
// stays open across catch-up passes until the agent ends it, the next prompt arrives, or it idles.
// lastTs: the turn's last agent activity; lastQ: its latest reply ended in a question (DEC-012);
// model/effort: what answered the turn (BUG-007); durS: a duration the agent reported itself.
function openTurn(f, rec) {
  f.promptTurn = { uid: rec && rec.uid, started: rec && rec.ts, lastTs: rec && rec.ts, outcome: emptyOutcome(),
    model: null, effort: null, lastQ: false, durS: null };
}
function addOutcome(f, patch) {
  if (!f || !f.promptTurn) return;
  const o = f.promptTurn.outcome;
  // A reply from an unpriced model makes the turn's cost unknown: null, never a partial sum.
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'usd') && patch.usd === null) f.promptTurn.usdUnknown = true;
  for (const [k, v] of Object.entries(patch || {})) {
    if (typeof v === 'boolean') o[k] = o[k] || v;
    else if (typeof v === 'number') o[k] = (o[k] || 0) + v;
    else if (v != null) o[k] = v;
  }
}
function closeTurn(f, env, extra) {
  if (!f || !f.promptTurn) return;
  const t = f.promptTurn;
  if (extra) addOutcome(f, extra);
  const o = t.outcome;
  const span = Date.parse(t.lastTs) - Date.parse(t.started);
  if (typeof t.durS === 'number') o.dur_s = t.durS;
  else if (Number.isFinite(span) && span > 0) o.dur_s = Math.round(span / 1000);
  if (t.lastQ) o.asked_back = true;
  if (t.usdUnknown) o.usd = null;
  // Finalize writes these onto a record that was validated at capture: keep them valid too.
  const model = typeof t.model === 'string' && t.model ? t.model.slice(0, 80) : null;
  const effort = typeof t.effort === 'string' && schema.validateEffort(t.effort) === null ? t.effort : null;
  if (t.uid) finalizePending(t.uid, o, env, { model, effort });
  f.promptTurn = null;
}

function canWriteAcceptMarker(opts = {}) {
  // Only the CLI `prompts accept` command, and only on a real or injected TTY.
  // Tests inject opts.tty=true. No environment variable can bypass this.
  if (opts.from !== 'cli-accept') return false;
  if (typeof opts.tty === 'boolean') return opts.tty;
  return isInteractive();
}

function isInteractive() {
  if (process.stdin.isTTY && process.stdout.isTTY) return true;
  // Git Bash / mintty: stdin is often a pipe, but a controlling terminal exists.
  const dev = process.platform === 'win32' ? 'CONIN$' : '/dev/tty';
  try { const fd = require('fs').openSync(dev, 'r'); require('fs').closeSync(fd); return true; } catch { return false; }
}

// The accept marker for the current notice. The CLI stages it with the token (see prompts accept).
function acceptRecord({ login, now = new Date() } = {}) {
  return { notice_id: noticeId(), accepted_at: now.toISOString(), surface: 'cli-tty', login: login || null, verified: true };
}

function recordAccept({ login, env = process.env, now = new Date(), tty, from } = {}) {
  if (!canWriteAcceptMarker({ from, env, tty })) return { ok: false, reason: 'not_tty' };
  const rec = acceptRecord({ login, now });
  outbox.writeAccept(rec, env);
  return { ok: true, record: rec };
}

module.exports = {
  PROMPTS_ENABLED, PROMPT_NOTICE, SCHEMA_V, MAX_TEXT, MAX_PER_DAY,
  noticeId, salt, shortHash, detectLang, emptyOutcome, isEligible, isPrivate,
  buildRecord, validate, capture, finalizePending, forget, dryRun, statusView,
  openTurn, addOutcome, closeTurn, recordAccept, acceptRecord, canWriteAcceptMarker, isInteractive,
  compiledOrgs, orgAllowed, repoField, stats, resetStats, bump, configFromCache
};
