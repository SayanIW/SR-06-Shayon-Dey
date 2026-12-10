'use strict';
// Daily rollup for local usage metrics (issue #37, Phase 2).
// ~/.ai-first/metrics/daily/<local-date>.json, written only for days that have
// kit events; transcripts (incremental, via state.json) supply tokens/models/USD.
// Only repos tied to the kit are included: boarded on disk, or (when the
// transcript's cwd can't be resolved locally) present in that day's kit events.
const fs = require('fs');
const path = require('path');
const metrics = require('./metrics');
const transcripts = require('./transcripts');
const prices = require('./prices');
const gitstats = require('./gitstats');

const EVENTS_KEEP_DAYS = 90;

const DAILY_V = 1;
const LOCK_STALE_MS = 10 * 60 * 1000;
const dir = (env) => path.join(metrics.baseDir(env), 'metrics');
const dailyDir = (env) => path.join(dir(env), 'daily');
const stateFile = (env) => path.join(dir(env), 'state.json');
const lockFile = (env) => path.join(dir(env), 'rollup.lock');

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
function loadState(env) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(env), 'utf8'));
    if (s && s.v === transcripts.STATE_V) return s;
  } catch { /* missing or corrupt: start over (ids dedupe nothing across a reset, so rare double count is accepted) */ }
  return transcripts.newState();
}
const saveState = (env, s) => writeAtomic(stateFile(env), JSON.stringify(s));

function readEvents(env, date) {
  let text = '';
  try { text = fs.readFileSync(path.join(metrics.eventsDir(env), `${date}.jsonl`), 'utf8'); } catch { return null; }
  const out = [];
  for (const l of text.split('\n')) { if (!l) continue; try { const e = JSON.parse(l); if (e && !e.synthetic) out.push(e); } catch { /* skip */ } }
  return out;
}

function identity(env, resolveIdentity) {
  let id = metrics.readIdentity(env);
  if (!id) {
    try { id = (resolveIdentity || metrics.resolveIdentity)(); if (id) metrics.writeIdentity(id, env); } catch { id = null; }
  }
  return id ? { login: id.github_login || null, name: id.name || null, source: id.source || 'unknown' } : { login: null, name: null, source: 'unknown' };
}

const inc = (o, k, by = 1) => { if (k) o[k] = (o[k] || 0) + by; };
const r9 = (n) => (n === null ? null : Math.round(n * 1e9) / 1e9);
function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function emptyRepo() {
  return { agents: {}, hosts: {}, permission_modes: {}, models: {}, tokens_total: 0, usd_total: 0, prompts: 0, prompt_chars_median: null,
    tool_calls: 0, tool_failures: 0, bash_exit_nonzero: 0, denials: 0, interruptions: 0, compactions: 0, task_notifications: 0,
    kit: { blocks: {}, warns: {}, failopens: 0 },
    tests: { runs: 0, passed: 0, cycles: 0, first_pass: 0, first_pass_rate: null }, commit_turns: [], turns_before_commit_median: null,
    active_minutes: 0, active_ms: 0, session_close: { ok: 0, missed: 0 }, session_close_ok_rate: null,
    gates: { ready: 0, signoffs: 0, kickbacks: 0 }, rituals: 0 };
}
function unionMs(iv) { return transcripts.mergeIntervals(iv).reduce((ms, [s, e]) => ms + (e - s), 0); }
const r3 = (n) => Math.round(n * 1000) / 1000;
// Most intervals open at one instant (a session that ends as another starts is not concurrent).
function peakConcurrent(lists) {
  const ev = [];
  for (const iv of lists) for (const [s, e] of iv) if (e > s) ev.push([s, 1], [e, -1]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, peak = 0;
  for (const [, d] of ev) { cur += d; if (cur > peak) peak = cur; }
  return peak;
}

function build(state, date, events, env, opts) {
  const kitRepos = new Set(events.map(e => e.repo).filter(Boolean));
  // Sessions the kit saw: any event with their id today, or one on an earlier day
  // (sessions left open across midnight). state.kit remembers earlier days.
  state.kit ||= {};
  const sidRepo = {};
  for (const e of events) if (e.session_id && e.repo) sidRepo[e.session_id] = e.repo;
  const kitSeen = (sid) => events.some(e => e.session_id === sid) || (state.kit[sid] && state.kit[sid].first < date);
  const repoOf = (sid) => sidRepo[sid] || (state.kit[sid] && state.kit[sid].repo) || null;
  const day = state.days[date] || { repos: {}, sessions: { claude: {}, codex: {} } };
  const repos = {};
  const chars = {};
  // A session that moves between repos (or has an unresolved-cwd bucket) is one session:
  // distinct ids per repo, and distinct ids in the totals.
  const sids = {};
  const allSids = new Set();
  let usdKnown = true;
  const allIv = []; let legacyMs = 0;
  // agent_minutes: every session's own capped minutes, added up (not unioned).
  // peak: per session (agent:sid) intervals, merged across repos; unknown when a bucket predates them.
  let agentMs = 0, peakKnown = true;
  const sessIv = {};
  for (const [rawKey, r] of Object.entries(day.repos)) {
    let key = rawKey;
    if (rawKey.startsWith('?')) {                 // repo not resolvable on disk: tie it through kit events
      key = repoOf(rawKey.slice(1));
      if (!key) continue;
    } else if (!(r.boarded === true || (r.boarded === null && kitRepos.has(key)))) continue;
    const out = repos[key] ||= emptyRepo();
    chars[key] ||= [];
    for (const [agent, a] of Object.entries(r.agents)) {
      const ag = out.agents[agent] ||= { sessions: 0, prompts: 0, tokens: 0, usd: 0, models: [] };
      const seen = (sids[key] ||= {})[agent] ||= new Set();
      for (const sid of Object.keys(a.sessions)) { seen.add(sid); allSids.add(`${agent}:${sid}`); }
      ag.sessions = seen.size; ag.prompts += a.prompts;
      for (const [k, v] of Object.entries(a.hosts)) inc(out.hosts, k, v);
      for (const [k, v] of Object.entries(a.permission_modes)) inc(out.permission_modes, k, v);
      for (const k of ['prompts', 'tool_calls', 'tool_failures', 'bash_exit_nonzero', 'denials', 'interruptions', 'compactions', 'task_notifications']) out[k] += a[k];
      chars[key].push(...a.prompt_chars);
      if (a.tests) for (const k of ['runs', 'passed', 'cycles', 'first_pass']) out.tests[k] += a.tests[k] || 0;
      // wall clock: union of the capped intervals; aggregates from before intervals were kept add their sum
      if (Array.isArray(a.active_iv)) { (out._iv ||= []).push(...a.active_iv); allIv.push(...a.active_iv); }
      else { out.active_ms += a.active_ms || 0; legacyMs += a.active_ms || 0; }
      agentMs += a.active_ms || 0;
      if (a.session_iv && typeof a.session_iv === 'object') {
        for (const [sid, iv] of Object.entries(a.session_iv)) if (Array.isArray(iv)) (sessIv[`${agent}:${sid}`] ||= []).push(...iv);
      }
      // time without per-session intervals (no session_iv, or recorded before an upgrade that day)
      if ((a.active_ms || 0) !== (a.session_iv ? a.session_ms || 0 : 0)) peakKnown = false;
      out.commit_turns.push(...(a.commit_turns || []));
      for (const [m, t] of Object.entries(a.models)) {
        const o = out.models[m] ||= { input_uncached: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, total: 0, usd: 0, requests: 0, efforts: {} };
        const openaiStyle = agent === 'codex' || agent === 'grok';  // cached input is inside input
        o.input_uncached += openaiStyle ? t.input - t.cached_input : t.input;
        o.cache_read += openaiStyle ? t.cached_input : t.cache_read;
        for (const k of ['output', 'cache_write', 'reasoning', 'total', 'requests']) o[k] += t[k];
        o.usd = o.usd === null || t.usd === null ? null : o.usd + t.usd;
        for (const [e, n] of Object.entries(t.efforts)) inc(o.efforts, e, n);
        out.tokens_total += t.total;
        ag.tokens += t.total;
        ag.usd = ag.usd === null || t.usd === null ? null : r9(ag.usd + t.usd);
        if (!ag.models.includes(m)) ag.models.push(m);
        if (t.usd === null) usdKnown = false; else out.usd_total += t.usd;
      }
      if (agent === 'claude') {
        const s = a.subagent;
        ag.subagent_tokens = (ag.subagent_tokens || 0) + s.input + s.output + s.cache_read + s.cache_write;
        ag.side_calls_est ||= { tokens: 0, usd: 0 };
      }
    }
  }
  // Claude side calls (decision 6): shown separately, never inside tokens_total.
  for (const [sid, sess] of Object.entries(state.sessions)) {
    const s = sess.side;
    const repo = s && (s.repo || repoOf(sid));
    if (!s || s.date !== date || !repos[repo] || !repos[repo].agents.claude) continue;
    const est = repos[repo].agents.claude.side_calls_est;
    est.tokens += s.tokens; est.usd += s.usd;
  }
  // Kit outcomes and Codex/Grok interrupts come from the event log.
  const versions = new Set();
  for (const e of events) {
    if (e.plugin_version) versions.add(e.plugin_version);
    if (!e.repo) continue;
    if (e.event === 'kit_check') {
      const out = repos[e.repo] ||= emptyRepo();
      if (e.outcome === 'block') inc(out.kit.blocks, e.rule || 'unknown');
      else if (e.outcome === 'warn') inc(out.kit.warns, e.rule || 'unknown');
      else if (e.outcome === 'failopen') out.kit.failopens += 1;
    } else if (e.event === 'interrupt' && (e.agent === 'codex' || e.agent === 'grok')) {
      (repos[e.repo] ||= emptyRepo()).interruptions += 1;
    } else if (e.event === 'gate') {
      const g = (repos[e.repo] ||= emptyRepo()).gates;
      if (e.reason === 'ready') g.ready++; else if (e.reason === 'signoff') g.signoffs++; else if (e.reason === 'kickback') g.kickbacks++;
    } else if (e.event === 'ritual') {
      (repos[e.repo] ||= emptyRepo()).rituals += 1;
    }
  }
  // Session-close compliance: per session, the last ritual check of the day decides
  // (the Stop hook runs after every turn, so a warn early in a session is normal).
  const closeBySession = {};
  events.forEach((e, i) => {
    if (e.event !== 'kit_check' || e.rule !== 'session_close' || !e.repo || !['allow', 'warn'].includes(e.outcome)) return;
    closeBySession[`${e.repo}\u0000${e.session_id || `#${i}`}`] = e.outcome;
  });
  for (const [k, outcome] of Object.entries(closeBySession)) {
    const sc = (repos[k.split('\u0000')[0]] ||= emptyRepo()).session_close;
    if (outcome === 'allow') sc.ok++; else sc.missed++;
  }
  const git = gitstats.gitCounts(Object.keys(repos), date, { roots: opts.roots, identity: metrics.readIdentity(env), git: opts.git });
  for (const [key, out] of Object.entries(repos)) Object.assign(out, git[key]);
  const totals = { tokens: 0, usd: 0, sessions: allSids.size, prompts: 0, commits: null, reverts_7d: null, side_calls_est: { tokens: 0, usd: 0 } };
  for (const [key, out] of Object.entries(repos)) {
    out.prompt_chars_median = median(chars[key] || []);
    out.tests.first_pass_rate = out.tests.cycles ? r3(out.tests.first_pass / out.tests.cycles) : null;
    out.turns_before_commit_median = median(out.commit_turns);
    out.active_minutes = Math.round((out.active_ms + unionMs(out._iv || [])) / 60000);
    delete out.active_ms; delete out._iv;
    const sc = out.session_close.ok + out.session_close.missed;
    out.session_close_ok_rate = sc ? r3(out.session_close.ok / sc) : null;
    out.usd_total = r9(out.usd_total);
    for (const m of Object.values(out.models)) m.usd = r9(m.usd);
    totals.tokens += out.tokens_total; totals.usd += out.usd_total; totals.prompts += out.prompts;
    if (out.commits !== null) { totals.commits = (totals.commits || 0) + out.commits; totals.reverts_7d = (totals.reverts_7d || 0) + out.reverts_7d; }
    const est = out.agents.claude && out.agents.claude.side_calls_est;
    if (est) { est.usd = r9(est.usd); totals.side_calls_est.tokens += est.tokens; totals.side_calls_est.usd += est.usd; }
  }
  totals.active_minutes = Math.round((legacyMs + unionMs(allIv)) / 60000);
  totals.agent_minutes = Math.round(agentMs / 60000);
  totals.peak_concurrent_sessions = peakKnown ? peakConcurrent(Object.values(sessIv).map(transcripts.mergeIntervals)) : null;
  // Distinct commits on this machine: the union of the repos' full id sets (gitstats returns every
  // id; its dedup key is the id, so commits === ids per repo), so a fork and its upstream checked
  // out side by side count a commit once, also past the cap. The daily keeps at most
  // MAX_COMMIT_IDS per repo. null when no repo had a git count. Across machines only the server
  // can de-duplicate (commit_ids).
  const ids = new Set(); let counted = false;
  for (const out of Object.values(repos)) {
    if (out.commits === null || out.commits === undefined) continue;
    counted = true;
    const list = Array.isArray(out.commit_ids) ? out.commit_ids : [];
    list.forEach(x => ids.add(x));
    if (list.length > gitstats.MAX_COMMIT_IDS) out.commit_ids = list.slice(0, gitstats.MAX_COMMIT_IDS);
  }
  totals.commits_distinct = counted ? ids.size : null;
  totals.usd = r9(totals.usd); totals.side_calls_est.usd = r9(totals.side_calls_est.usd);
  const without = {};
  for (const agent of ['claude', 'codex', ...(day.sessions.grok ? ['grok'] : [])]) without[agent] = Object.keys(day.sessions[agent] || {}).filter(s => !kitSeen(s)).length;
  for (const e of events) {
    if (!e.session_id) continue;
    const k = state.kit[e.session_id] ||= { first: date, repo: null };
    if (date < k.first) k.first = date;
    if (e.repo) k.repo = e.repo;
  }
  const now = opts.now || new Date();
  return {
    v: DAILY_V, date, generated_at: now.toISOString(),
    // final once generated after the day ended; a partial day is redone by the next catch-up
    final: date < metrics.localDate(now),
    dev: identity(env, opts.resolveIdentity),
    plugin_versions: [...versions].sort(),
    repos, totals, usd_complete: usdKnown,
    sessions_without_kit: without,
    unparsed_files: Object.values(state.unparsed || {}).filter(d => d === date).length,
    price_table_as_of: (opts.prices || prices.load()).as_of || null
  };
}

// Parse new transcript bytes. Also learns repo id -> git root (in memory only) for
// the git log counts; findRoots adds roots of sessions whose lines were read earlier.
function ingest(state, opts, sinceDate) {
  const seen = new Map();
  const resolve = opts.resolveRepo || ((cwd) => {
    const r = transcripts.defaultResolveRepo(cwd);
    if (r.repo && !seen.has(r.repo)) { const root = gitstats.gitRoot(cwd); if (root) seen.set(r.repo, root); }
    return r;
  });
  transcripts.ingestAll(state, { env: opts.env, dateOf: opts.dateOf, resolveRepo: resolve, prices: opts.prices, zstd: opts.zstd, onFile: opts.onFile });
  if (!opts.roots) {
    const [from] = gitstats.dayBounds(sinceDate);
    opts.roots = gitstats.findRoots(opts.env, (from - 86400) * 1000, seen);
  }
}
// Raw events are kept 90 days; daily rollups are kept.
function prune(env, now = new Date()) {
  const cutoff = metrics.localDate(new Date(now.getTime() - EVENTS_KEEP_DAYS * 864e5));
  const removed = [];
  let files = [];
  try { files = fs.readdirSync(metrics.eventsDir(env)); } catch { return removed; }
  for (const f of files) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
    if (m && m[1] < cutoff) { try { fs.unlinkSync(path.join(metrics.eventsDir(env), f)); removed.push(m[1]); } catch { /* busy */ } }
  }
  return removed;
}
function writeDaily(state, date, opts) {
  const events = readEvents(opts.env, date);
  if (!events || !events.length) return false;
  const daily = build(state, date, events, opts.env, opts);
  writeAtomic(path.join(dailyDir(opts.env), `${date}.json`), JSON.stringify(daily, null, 2) + '\n');
  // marker next to a partial daily, so needsCatchUp spots it with the same readdir
  const marker = path.join(dailyDir(opts.env), `${date}.partial`);
  if (daily.final) { try { fs.unlinkSync(marker); } catch { /* none */ } } else fs.writeFileSync(marker, '');
  return true;
}

// One date on demand (today included). Returns true when a daily file was written.
function rollup(date, opts = {}) {
  const o = { env: process.env, ...opts };
  if (metrics.userOff(o.env)) return false;
  if (isFinal(o.env, date, o.now)) return false;   // past days are dropped from state: never overwrite a final daily
  // BUG-005: ingesting captures prompts and moves offsets, so only the lock holder ingests. While a
  // catch-up runs, roll up from the saved state without ingesting or saving.
  const locked = takeLock(o.env);
  // A past day's daily counts as final: never write one from a state the running catch-up has not
  // finished (no repo roots, transcripts not yet read). The catch-up writes it.
  if (!locked && date < metrics.localDate(o.now || new Date())) return false;
  try {
    const state = loadState(o.env);
    o.onFile = () => saveState(o.env, state);   // on `o`: ingest() records the repo roots there
    if (locked) ingest(state, o, date);
    const wrote = writeDaily(state, date, o);
    if (locked) saveState(o.env, state);
    prune(o.env, o.now);   // after the daily, so nothing unrolled is dropped
    return wrote;
  } finally {
    if (locked) releaseLock(o.env);
  }
}

function pendingDates(env, today) {
  let ev = [], done;
  try { ev = fs.readdirSync(metrics.eventsDir(env)); } catch { return []; }
  try { done = new Set(fs.readdirSync(dailyDir(env))); } catch { done = new Set(); }
  const out = [];
  for (const f of ev) {
    if (!f.endsWith('.jsonl')) continue;
    const d = f.slice(0, -6);
    if (d < today && (!done.has(`${d}.json`) || done.has(`${d}.partial`))) out.push(d);
  }
  return out.sort();
}
// A past day whose daily exists without a .partial marker is final.
function isFinal(env, date, now = new Date()) {
  if (!(date < metrics.localDate(now))) return false;
  const d = dailyDir(env);
  return fs.existsSync(path.join(d, `${date}.json`)) && !fs.existsSync(path.join(d, `${date}.partial`));
}
// Cheap (a few readdirs / small reads): safe to call from the session-start hook. Also true
// when a team-share upload is pending (share-outbox: local files only, no network here).
function needsCatchUp(env = process.env, today = metrics.localDate()) {
  return pendingDates(env, today).length > 0
    || require('./share-outbox').wantsUpload(env, Date.now(), today)
    || require('./prompt-outbox').wantsUpload(env, Date.now(), today);
}

function takeLock(env) {
  const f = lockFile(env);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try { fs.writeFileSync(f, String(Date.now()), { flag: 'wx' }); return true; } catch { /* held */ }
  try {
    const at = Number(fs.readFileSync(f, 'utf8')) || fs.statSync(f).mtimeMs;
    if (Date.now() - at > LOCK_STALE_MS) { fs.writeFileSync(f, String(Date.now())); return true; }
  } catch { /* raced */ }
  return false;
}
function isLocked(env) {
  try { const at = Number(fs.readFileSync(lockFile(env), 'utf8')); return Date.now() - at <= LOCK_STALE_MS; } catch { return false; }
}

// Roll up every past day that has events but no daily file, then drop past days
// from state (they are final). Assumes the caller holds the lock.
function catchUpBody(o) {
  const today = metrics.localDate(o.now || new Date());
  const state = loadState(o.env);
  const pending = pendingDates(o.env, today);
  // BUG-005: prompt capture writes the queue while ingesting, so progress is saved after each file.
  // ingest() records the repo roots on the options it gets, and writeDaily reads them from `o`.
  o.onFile = () => saveState(o.env, state);
  const onFile = o.onFile;
  if (pending.length) ingest(state, o, pending[0]);
  else ingest(state, { ...o, roots: new Map(), onFile }, today);
  const written = pending.filter(d => writeDaily(state, d, o));
  for (const d of Object.keys(state.days)) if (d < today) delete state.days[d];
  for (const [sid, s] of Object.entries(state.sessions)) if (!s.lastDate || s.lastDate < today) delete state.sessions[sid];
  const cutoff = metrics.localDate(new Date((o.now || new Date()).getTime() - 30 * 864e5));
  for (const [sid, k] of Object.entries(state.kit || {})) if (k.first < cutoff) delete state.kit[sid];
  saveState(o.env, state);
  prune(o.env, o.now);   // after the dailies are written: old unrolled events get rolled up first
  return written;
}

function catchUp(opts = {}) {
  const o = { env: process.env, ...opts };
  if (metrics.userOff(o.env)) return null;
  if (!takeLock(o.env)) return null;
  try { return catchUpBody(o); }
  finally { try { fs.unlinkSync(lockFile(o.env)); } catch { /* gone */ } }
}

function touchLock(env = process.env) {
  try {
    fs.mkdirSync(path.dirname(lockFile(env)), { recursive: true });
    fs.writeFileSync(lockFile(env), String(Date.now()));
  } catch { /* ignore */ }
}

function releaseLock(env = process.env) {
  try { fs.unlinkSync(lockFile(env)); } catch { /* gone */ }
}

module.exports = { peakConcurrent, prune, EVENTS_KEEP_DAYS, LOCK_STALE_MS, isFinal, rollup, catchUp, catchUpBody, takeLock, releaseLock, touchLock, needsCatchUp, pendingDates, isLocked, lockFile, stateFile, dailyDir, build, DAILY_V };
