'use strict';
// Team share (#37 Phase 5, decision 9): a whitelisted projection of each finished day's
// rollup, kept in ~/.ai-first/metrics/share/<date>.json and POSTed to the team API.
// The only module with network access. Loaded by the detached catch-up (core/rollup.js)
// and the CLI, never by a hook (enforced by a test).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const metrics = require('./metrics');
const outbox = require('./share-outbox');
const latest = require('./latest');

const SHARE_V = 1;
const KEEP_DAYS = outbox.KEEP_DAYS;
const RETRY_BUDGET_MS = 30 * 60 * 1000;
const BACKOFF_CAP_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10000;
const MAX_ERR = 120;

// ---------------------------------------------------------------- projection (whitelist)
// Spec of what may leave the machine. 'n' number|null, 'b' boolean, 's' short string,
// {…} fixed keys, ['map', keyRe, spec] dynamic keys, ['list', re] string list,
// ['ids', re, max] string list or null (null = not computed, e.g. a daily written by an older plugin).
// Anything else is dropped.
const N = 'n';
const COMMIT_ID = /^[0-9a-f]{12}$/;
const MAX_COMMIT_IDS_REPO = require('./gitstats').MAX_COMMIT_IDS;   // per repo, the rollup's cap
const MAX_COMMIT_IDS_TOTAL = 2000;   // per payload, ~30 KB worst case, far under the receiver's 200 KB
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,79}$/;           // model slugs
const REPO = /^[A-Za-z0-9._-]{1,100}(\/[A-Za-z0-9._-]{1,100})?$/; // org/repo (or a plain dir name)
const RULE = new RegExp(`^(${[...metrics.RULES, 'unknown'].join('|')})$`);
const AGENT = new RegExp(`^(${metrics.AGENTS.join('|')})$`);
const REPO_SPEC = {
  agents: ['map', AGENT, { sessions: N, prompts: N }],
  active_minutes: N,
  models: ['map', SLUG, { input_uncached: N, cache_read: N, cache_write: N, output: N, requests: N, usd: N }],
  tests: { cycles: N, first_pass: N, runs: N },
  commits: N, commit_ids: ['ids', COMMIT_ID, MAX_COMMIT_IDS_REPO], reverts_7d: N, tool_calls: N, tool_failures: N, denials: N, interruptions: N, compactions: N,
  kit: { blocks: ['map', RULE, N], warns: ['map', RULE, N], failopens: N },
  session_close: { ok: N, missed: N },
  gates: { ready: N, signoffs: N, kickbacks: N }
};
const SPEC = {
  v: N, date: /^\d{4}-\d{2}-\d{2}$/, dev: { login: /^[A-Za-z0-9-]{1,39}$/, source: /^(gh|git|os|unknown)$/ },
  machine_id: /^[0-9a-f-]{36}$/, plugin_versions: ['list', /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/], plugin_latest_seen: /^\d+\.\d+\.\d+$/,
  repos: ['map', REPO, REPO_SPEC],
  // this machine's day totals across repos (from the daily's `totals`): active_minutes is the union
  // of the capped activity intervals (parallel repos count once); commits_distinct de-duplicates by commit id
  // agent_minutes adds every session's own minutes (parallel sessions add up); peak_concurrent_sessions
  // is the most sessions active at one moment
  day_totals: { active_minutes: N, commits_distinct: N, agent_minutes: N, peak_concurrent_sessions: N },
  sessions_without_kit: ['map', AGENT, N], usd_complete: 'b', unparsed_files: N, price_table_as_of: /^\d{4}-\d{2}-\d{2}$/
};
function pick(spec, v) {
  if (spec === N) return typeof v === 'number' && Number.isFinite(v) ? v : null;
  if (spec === 'b') return typeof v === 'boolean' ? v : null;
  if (spec instanceof RegExp) return typeof v === 'string' && spec.test(v) ? v : null;
  if (Array.isArray(spec) && spec[0] === 'list') return Array.isArray(v) ? v.filter(x => typeof x === 'string' && spec[1].test(x)) : [];
  if (Array.isArray(spec) && spec[0] === 'ids') return Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && spec[1].test(x)))].sort().slice(0, spec[2]) : null;
  if (Array.isArray(spec)) {
    const out = {};
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (spec[1].test(k)) out[k] = pick(spec[2], x);
    return out;
  }
  const out = {};
  for (const [k, s] of Object.entries(spec)) out[k] = pick(s, v && typeof v === 'object' ? v[k] : undefined);
  return out;
}
// A repo id that is not org/repo-shaped (metrics.repoId falls back to the folder name, e.g.
// "My Project") is kept as local/<slug>-<hash6>, stable per name, instead of being dropped.
function safeRepoKey(id) {
  if (REPO.test(id)) return id;
  const base = String(id).split(/[\\/]/).filter(Boolean).pop() || '';   // never a path, only its last segment
  const slug = base.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const h = crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 6);
  return `local/${slug ? slug + '-' : ''}${h}`;
}
function project(daily, { machineId, latestSeen }) {
  const repos = {};
  for (const [k, v] of Object.entries((daily && daily.repos) || {})) repos[safeRepoKey(k)] = v;
  const t = (daily && daily.totals) || {};
  const p = pick(SPEC, { ...daily, repos, day_totals: { active_minutes: t.active_minutes, commits_distinct: t.commits_distinct, agent_minutes: t.agent_minutes, peak_concurrent_sessions: t.peak_concurrent_sessions }, v: SHARE_V, machine_id: machineId, plugin_latest_seen: latestSeen || null });
  // Payload-wide cap on commit ids, shared fairly: smallest lists first, each repo gets at most an
  // equal share of what is left, so no repo loses its ids because of its name. Each list keeps its
  // hash-sorted prefix, the same prefix on every machine with the same commits. `commits` stays
  // the exact count, so commit_ids.length < commits tells the server the list was cut.
  const keys = Object.keys(p.repos).filter(k => p.repos[k].commit_ids)
    .sort((a, b) => p.repos[a].commit_ids.length - p.repos[b].commit_ids.length || (a < b ? -1 : 1));
  let budget = MAX_COMMIT_IDS_TOTAL;
  keys.forEach((k, i) => {
    const share = Math.floor(budget / (keys.length - i));
    const ids = p.repos[k].commit_ids;
    if (ids.length > share) p.repos[k].commit_ids = ids.slice(0, share);
    budget -= p.repos[k].commit_ids.length;
  });
  return p;
}
// Throws on any key outside the whitelist (run on every payload before it is sent).
function validate(p, spec = SPEC, at = '') {
  if (spec === N || spec === 'b' || spec instanceof RegExp) {
    if (pick(spec, p) !== p) throw new Error(`share field ${at} has a value that is not allowed`);
    return;
  }
  if (Array.isArray(spec) && spec[0] === 'list') { if (!Array.isArray(p)) throw new Error(`share field ${at} not allowed`); p.forEach((x, i) => validate(x, spec[1], `${at}[${i}]`)); return; }
  if (Array.isArray(spec) && spec[0] === 'ids') {
    if (p === null) return;
    if (!Array.isArray(p) || p.length > spec[2]) throw new Error(`share field ${at} not allowed`);
    p.forEach((x, i) => validate(x, spec[1], `${at}[${i}]`));
    return;
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`share field ${at} not allowed`);
  for (const [k, x] of Object.entries(p)) {
    if (Array.isArray(spec)) { if (!spec[1].test(k)) throw new Error(`share key ${at}.${k} not allowed`); validate(x, spec[2], `${at}.${k}`); }
    else { if (!(k in spec)) throw new Error(`share field ${at}.${k} not allowed`); validate(x, spec[k], `${at}.${k}`); }
  }
}

// ---------------------------------------------------------------- machine id
const machineFile = (env) => path.join(metrics.baseDir(env), 'machine.json');
function machineId(env = process.env) {
  try { const j = JSON.parse(fs.readFileSync(machineFile(env), 'utf8')); if (/^[0-9a-f-]{36}$/.test(j.machine_id)) return j.machine_id; } catch { /* new */ }
  const id = crypto.randomUUID();
  fs.mkdirSync(metrics.baseDir(env), { recursive: true });
  fs.writeFileSync(machineFile(env), JSON.stringify({ machine_id: id, created_at: new Date().toISOString() }) + '\n');
  return id;
}

// ---------------------------------------------------------------- outbox
const dailyDir = (env) => path.join(metrics.metricsDir(env), 'daily');
const daysAgo = (now, n) => metrics.localDate(new Date(now.getTime() - n * 864e5));
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function readStatus(env) { return readJson(outbox.statusFile(env)) || { sent: {} }; }
function writeStatus(env, s) { fs.mkdirSync(outbox.dir(env), { recursive: true }); fs.writeFileSync(outbox.statusFile(env), JSON.stringify(s, null, 2) + '\n'); }
// Final days (past, no .partial) within 30 days, not yet in the outbox or sent: write their
// share file. Returns the dates added.
function candidates(env, now) {
  return outbox.finalDates(env, now);
}
function build(env, date) {
  const d = readJson(path.join(dailyDir(env), `${date}.json`));
  if (!d || d.final !== true) return null;
  const l = latest.read(env);
  const p = project(d, { machineId: machineId(env), latestSeen: l && l.version });
  validate(p);
  return p;
}
function prepare(env = process.env, now = new Date()) {
  const st = readStatus(env);
  const have = new Set(outbox.entries(env).map(e => e.date));
  const added = [];
  const dates = candidates(env, now);
  for (const date of dates) {
    if (have.has(date) || st.sent[date]) continue;
    const p = build(env, date);
    if (!p) continue;
    fs.mkdirSync(outbox.dir(env), { recursive: true });
    fs.writeFileSync(path.join(outbox.dir(env), `${date}.json`), JSON.stringify(p) + '\n');
    added.push(date);
  }
  return added;
}
function prune(env, now) {
  const cut = daysAgo(now, KEEP_DAYS);
  let files = [];
  try { files = fs.readdirSync(outbox.dir(env)); } catch { return; }
  for (const f of files) { const m = /^(\d{4}-\d{2}-\d{2})\.(json|rejected)$/.exec(f); if (m && m[1] < cut) fs.rmSync(path.join(outbox.dir(env), f), { force: true }); }
  const st = readJson(outbox.statusFile(env));
  if (st && st.sent) { for (const d of Object.keys(st.sent)) if (d < cut) delete st.sent[d]; writeStatus(env, st); }
}

// ---------------------------------------------------------------- upload
// 4xx rejections are retried only after the plugin version or the endpoint/token changes.
const fingerprint = (version, s) => crypto.createHash('sha256').update(`${version}|${s.url}|${s.token}`).digest('hex').slice(0, 16);
// One HTTP request, no redirects. token is the share token (Authorization: Bearer) or null.
function request(method, url, token, body, headers = {}, timeoutMs = TIMEOUT_MS, maxText = 2000) {
  return new Promise(resolve => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? require('https') : require('http');
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const h = { ...(body != null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers };
    const req = lib.request(u, { method, headers: h }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', c => { if (text.length < maxText) text += c; });
      res.on('end', () => finish({ status: res.statusCode, text: text.slice(0, maxText), headers: res.headers }));
      res.on('error', () => finish({ error: 'response error' }));
    });
    const timer = setTimeout(() => { req.destroy(); finish({ error: `timeout after ${timeoutMs} ms` }); }, timeoutMs);
    req.on('error', e => finish({ error: (e && e.code) || 'network error' }));
    req.end(body != null ? body : undefined);
  });
}
const post = (url, token, body, headers, timeoutMs) => request('POST', url, token, body, headers, timeoutMs);
const clean = (t) => String(t || '').replace(/[^\x20-\x7e]/g, ' ').replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, MAX_ERR);

// Prepare, prune, then one POST per pending day (oldest first). Stops at the first
// 5xx / timeout / offline: those days wait for the next catch-up.
async function flush({ env = process.env, now = new Date(), version, timeoutMs = TIMEOUT_MS, bin } = {}) {
  const out = { sent: [], rejected: [], skipped: null, error: null };
  if (metrics.userOff(env)) { out.skipped = 'metrics off'; return out; }
  let s = outbox.settings(env);
  if (!s.url) { out.skipped = 'no share URL configured'; return out; }
  if (!s.urlOk) { out.skipped = 'share URL is not HTTPS'; return out; }
  if (!s.token && !s.registerOk) { out.skipped = 'no token'; return out; }
  prepare(env, now);
  prune(env, now);
  if (!s.token) {
    // No token (env or share.json): try auto-registration, only when there is something to send.
    if (!outbox.entries(env).some(e => !e.rejected)) { out.skipped = 'no token (nothing pending)'; return out; }
    // only for days with a Nature-Technologies repo (no registration from client or personal work)
    if (!pendingOrgDays(env)) {
      if (outbox.registerDue(env, now.getTime())) setRegister(env, { state: 'no_org_repo', at: now.toISOString(), next_at: new Date(now.getTime() + DAY_MS).toISOString(), login: (metrics.readIdentity(env) || {}).github_login || null });
      out.register = 'no_org_repo'; out.skipped = 'no token (no Nature-Technologies repo pending)'; return out;
    }
    const reg = await register({ env, now, version, timeoutMs, bin });
    out.register = reg.state;
    if (reg.state !== 'registered') { out.skipped = `no token (${reg.state})`; return out; }
    s = outbox.settings(env);
    if (!s.token) { out.skipped = 'no token'; return out; }
  }
  const fp = fingerprint(version, s);
  const st = readStatus(env);
  const pending = outbox.entries(env).filter(e => {
    if (!e.rejected) return true;
    const r = readJson(path.join(outbox.dir(env), `${e.date}.rejected`));
    if (r && r.fp === fp) return false;
    fs.rmSync(path.join(outbox.dir(env), `${e.date}.rejected`), { force: true });   // version/config changed: retry once
    return true;
  });
  if (!pending.length) { out.skipped = 'nothing pending'; return out; }
  for (const { date } of pending) {
    const file = path.join(outbox.dir(env), `${date}.json`);
    const p = readJson(file);
    try { validate(p); } catch (e) { fs.rmSync(file, { force: true }); continue; }   // never send a file that fails the whitelist
    p.dev = currentDev(env, p.dev);   // identity at send time, so a fixed gh login unblocks queued days
    if (!p.dev.login) {
      out.skipped = 'no GitHub login (run gh auth login; the next catch-up picks it up)';
      st.last = { date, at: new Date().toISOString(), status: null, error: out.skipped };
      break;
    }
    const body = JSON.stringify(p);
    const r = await post(s.url, s.token, body, {
      'Idempotency-Key': `${p.dev.login}|${p.machine_id}|${date}`,
      'X-AI-First-Version': String(version), 'X-AI-First-Schema': String(SHARE_V)
    }, timeoutMs);
    const at = new Date().toISOString();
    st.last_attempt_at = at;
    const mismatch = r.status === 403 && machineMismatch(r.text);
    if ((r.status === 401 || mismatch) && s.tokenSource === 'share.json' && autoToken(env)) {
      // the receiver revoked or rotated an auto-registered token (401), or the token is bound to
      // another machine (403 machine_mismatch, e.g. a copied share.json): drop it and register
      // again (at most once a day); the day stays pending and goes out with the new token
      const cur = outbox.readSettings(env); delete cur.token; delete cur.url; delete cur.pending_secret; delete cur.source;   // a new secret is generated
      writeSettings(env, cur);
      const prev = outbox.readRegister(env) || {};
      const next = Math.max(now.getTime(), Date.parse(prev.at || 0) + DAY_MS || 0);
      const state = mismatch ? 'machine_mismatch' : 'token_revoked';
      st.register = { state, at: now.toISOString(), next_at: new Date(next).toISOString(), login: prev.login || null, status: r.status };
      st.last = { date, at, status: r.status, error: mismatch ? 'share token is bound to another machine; registering again' : 'share token revoked; registering again' };
      out.error = mismatch ? 'share token bound to another machine' : 'share token revoked';
      delete st.token_error;
      writeStatus(env, st);
      return out;
    }
    if (mismatch) {
      // a manual or env token bound to another machine: stop, keep the days pending, show it in status
      st.token_error = { error: 'machine_mismatch', at, source: s.tokenSource, machine_id: p.machine_id };
      st.last = { date, at, status: 403, error: 'share token is bound to another machine (machine_mismatch); ask an admin for a token for this machine' };
      out.error = 'share token bound to another machine';
      break;
    }
    if (r.status && ((r.status >= 200 && r.status < 300) || r.status === 409)) {
      fs.rmSync(file, { force: true });
      st.sent[date] = at; st.last = { date, at, status: r.status };
      delete st.token_error;
      out.sent.push(date);
    } else if (r.status && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      fs.writeFileSync(path.join(outbox.dir(env), `${date}.rejected`), JSON.stringify({ status: r.status, at, fp, error: clean(r.text) }) + '\n');
      st.last = { date, at, status: r.status, error: clean(r.text) };
      out.rejected.push(date);
    } else {
      out.error = r.error || `HTTP ${r.status}`;
      out.transient = true;
      out.retryAfterMs = retryAfterMs(r.headers);
      st.last = { date, at, status: r.status || null, error: clean(out.error) };
      break;
    }
  }
  const cur = readStatus(env); if (cur.register) st.register = cur.register;
  writeStatus(env, st);
  return out;
}
function machineMismatch(text) {
  try { const j = JSON.parse(text); return !!j && j.error === 'machine_mismatch'; } catch { return false; }
}

// ---------------------------------------------------------------- auto-registration
// A dev logged into gh who is a Nature-Technologies member gets a share token with no steps:
//  1. org membership is checked LOCALLY with the dev's own gh (`gh api user`, then
//     `gh api user/memberships/orgs/Nature-Technologies` state=active, falling back to
//     `gh api orgs/Nature-Technologies/members/<login>`); only the yes/no is used, the gh token
//     never leaves the machine and is never read by the plugin;
//  2. the plugin generates a random 32-byte secret (hex) and keeps it in ~/.ai-first/share.json (0600);
//  3. POST REGISTER_URL {login, machine_id, plugin_version, secret_hash: sha256(secret)}; the
//     receiver stores the hash (first claim of a login + machine id wins; 409 on a different hash
//     while the old one is active). Uploads then send Bearer <secret>.
// Detached catch-up / CLI only. The secret is never logged or printed.
const DAY_MS = 864e5, HOUR_MS = 36e5;
const ORG = 'Nature-Technologies';
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const VERSION_RE = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/;
const SECRET_RE = /^[0-9a-f]{64}$/;
const sha256 = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
// bin.gh: 'gh', or [cmd, ...prefixArgs] (tests run a node stub). Only `gh api` reads are ever run.
function gh(bin, args, env) {
  const [cmd, ...pre] = Array.isArray(bin.gh) ? bin.gh : [bin.gh];
  const r = require('child_process').spawnSync(cmd, [...pre, 'api', ...args], {
    encoding: 'utf8', timeout: 15000, windowsHide: true, input: '',
    env: env === process.env ? process.env : { ...process.env, ...env }
  });
  const stderr = String(r.stderr || '');
  const http = /\bHTTP (\d{3})\b/.exec(stderr);
  return { status: r.error ? null : r.status, stdout: String(r.stdout || ''), missing: !!(r.error && r.error.code === 'ENOENT'),
    http: http ? Number(http[1]) : null,
    // exit 4 / "gh auth login": gh has no usable login (as opposed to no network)
    noAuth: !r.error && (r.status === 4 || /gh auth login/.test(stderr)) };
}
function ghAsync(bin, args, env) {
  return new Promise(resolve => {
    const [cmd, ...pre] = Array.isArray(bin.gh) ? bin.gh : [bin.gh];
    let child;
    try {
      child = require('child_process').spawn(cmd, [...pre, 'api', ...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env === process.env ? process.env : { ...process.env, ...env }
      });
    } catch (err) {
      return resolve({ status: null, stdout: '', missing: !!(err && err.code === 'ENOENT'), http: null, noAuth: false });
    }
    let stdout = '', stderr = '';
    if (child.stdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', d => { stdout += d; }); }
    if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', d => { stderr += d; }); }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1000);
    }, 15000);
    child.on('error', err => {
      clearTimeout(timer);
      resolve({ status: null, stdout: '', missing: !!(err && err.code === 'ENOENT'), http: null, noAuth: false });
    });
    child.on('close', code => {
      clearTimeout(timer);
      const http = /\bHTTP (\d{3})\b/.exec(stderr);
      resolve({
        status: code,
        stdout,
        missing: false,
        http: http ? Number(http[1]) : null,
        noAuth: code === 4 || /gh auth login/.test(stderr)
      });
    });
  });
}
// A gh failure is an answer only when GitHub answered (HTTP status) or gh says it has no login;
// anything else (offline, captive portal, timeout, DNS) is "no answer": retried hourly.

// Local membership check: true | false | null (gh missing / not logged in / no answer).
function orgMember(bin, env) {
  const u = gh(bin, ['user', '--jq', '.login'], env);
  if (u.missing) return { login: null, member: null, why: 'no_gh' };
  const login = u.status === 0 && LOGIN_RE.test(u.stdout.trim()) ? u.stdout.trim() : null;
  if (!login) return { login: null, member: null, why: (u.status !== 0 && !u.noAuth && u.http !== 401) ? 'pending' : 'no_gh_login' };
  const m = gh(bin, [`user/memberships/orgs/${ORG}`, '--jq', '.state'], env);
  if (m.status === 0) return { login, member: m.stdout.trim() === 'active' };
  if (!m.noAuth && (!m.http || m.http >= 500)) return { login, member: null, why: 'pending' };   // no answer / GitHub 5xx
  // e.g. the token lacks read:org: the members endpoint answers 204 (exit 0) for a member
  const f = gh(bin, ['--silent', `orgs/${ORG}/members/${encodeURIComponent(login)}`], env);
  if (f.status === 0) return { login, member: true };
  if (f.http === 404 || f.noAuth) return { login, member: false };   // only a 404 means "not a member"; 5xx etc. retry hourly
  return { login, member: null, why: 'pending' };
}
async function orgMemberAsync(bin, env) {
  const u = await ghAsync(bin, ['user', '--jq', '.login'], env);
  if (u.missing) return { login: null, member: null, why: 'no_gh' };
  const login = u.status === 0 && LOGIN_RE.test(u.stdout.trim()) ? u.stdout.trim() : null;
  if (!login) return { login: null, member: null, why: (u.status !== 0 && !u.noAuth && u.http !== 401) ? 'pending' : 'no_gh_login' };
  const m = await ghAsync(bin, [`user/memberships/orgs/${ORG}`, '--jq', '.state'], env);
  if (m.status === 0) return { login, member: m.stdout.trim() === 'active' };
  if (!m.noAuth && (!m.http || m.http >= 500)) return { login, member: null, why: 'pending' };
  const f = await ghAsync(bin, ['--silent', `orgs/${ORG}/members/${encodeURIComponent(login)}`], env);
  if (f.status === 0) return { login, member: true };
  if (f.http === 404 || f.noAuth) return { login, member: false };
  return { login, member: null, why: 'pending' };
}
function writeSettings(env, j) {
  const f = outbox.settingsFile(env);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n', { mode: 0o600 });
  try { fs.chmodSync(f, 0o600); } catch { /* Windows: ACLs of the user profile apply */ }
  return f;
}
// The share.json token came from auto-registration. share.json records it itself (source), so
// `metrics purge` (which deletes status.json) does not turn it into a "manual" token; the
// status.json marker is the fallback for share.json files written before `source` existed.
function autoToken(env) {
  const c = outbox.readSettings(env);
  if (c.source) return c.source === 'register';
  return (outbox.readRegister(env) || {}).state === 'registered';
}
function setRegister(env, r) { const st = readStatus(env); st.register = r; writeStatus(env, st); return r; }
const DEFAULT_BIN = { gh: 'gh' };
// Returns { state }: registered | not_org_member | conflict (409) | no_gh | no_gh_login |
// pending (retry hourly) | rejected (4xx, retry daily) | skipped.
async function register({ env = process.env, now = new Date(), version = 'unknown', timeoutMs = TIMEOUT_MS, force = false, bin = DEFAULT_BIN } = {}) {
  bin = { ...DEFAULT_BIN, ...bin };
  const s = outbox.settings(env);
  if (!s.registerOk) return { state: 'skipped', reason: 'no register URL' };
  const at = now.toISOString(), later = (ms) => new Date(now.getTime() + ms).toISOString();
  const id = metrics.readIdentity(env);
  if (!(id && id.github_login)) return setRegister(env, { state: 'no_gh_login', at, next_at: null, login: null });
  if (!force && !outbox.registerDue(env, now.getTime())) { const r = outbox.readRegister(env) || {}; return { ...r, state: r.state || 'pending', backoff: true }; }
  const m = await orgMemberAsync(bin, env);
  if (m.why === 'pending') return setRegister(env, { state: 'pending', at, next_at: later(HOUR_MS), login: m.login || id.github_login, error: 'gh could not reach GitHub' });
  if (!m.login) return setRegister(env, { state: m.why, at, next_at: later(DAY_MS), login: id.github_login });
  if (m.login !== id.github_login || id.source !== 'gh') metrics.writeIdentity({ ...id, github_login: m.login, source: 'gh' }, env);   // uploads carry this login
  if (!m.member) return setRegister(env, { state: 'not_org_member', at, next_at: later(DAY_MS), login: m.login });
  // the secret is made here, once, and reused on retries until the receiver accepts it
  const cur = outbox.readSettings(env);
  let secret = SECRET_RE.test(cur.pending_secret || '') ? cur.pending_secret : null;
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); writeSettings(env, { ...cur, pending_secret: secret }); }
  const v = VERSION_RE.test(String(version)) ? String(version) : 'unknown';
  const r = await post(s.registerUrl, null, JSON.stringify({ login: m.login, machine_id: machineId(env), plugin_version: v, secret_hash: sha256(secret) }), { 'X-AI-First-Version': v }, timeoutMs);
  let j = null; try { j = JSON.parse(r.text || ''); } catch { /* not JSON */ }
  const err = clean(r.error || (j && j.error) || `HTTP ${r.status}`);
  if ((r.status === 200 || r.status === 201) && j && j.ok === true) {
    const c = outbox.readSettings(env); delete c.pending_secret; delete c.url; c.token = secret; c.source = 'register';
    writeSettings(env, c);
    return setRegister(env, { state: 'registered', at, next_at: null, login: m.login });
  }
  if (r.status === 409) return setRegister(env, { state: 'conflict', at, next_at: later(DAY_MS), login: m.login, status: 409, error: err });
  if (r.status === 403) return setRegister(env, { state: 'not_org_member', at, next_at: later(DAY_MS), login: m.login, status: 403 });
  if (r.status && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) return setRegister(env, { state: 'rejected', at, next_at: later(DAY_MS), login: m.login, status: r.status, error: err });
  return setRegister(env, { state: 'pending', at, next_at: later(HOUR_MS), login: m.login, status: r.status || null, error: err });
}
// Pending days that touch a Nature-Technologies repo (registration is only tried for those).
function pendingOrgDays(env) {
  return outbox.entries(env).filter(e => !e.rejected).some(e => {
    const p = readJson(path.join(outbox.dir(env), `${e.date}.json`));
    return p && p.repos && Object.keys(p.repos).some(k => k.toLowerCase().startsWith(ORG.toLowerCase() + '/'));
  });
}

// Current identity (identity.json) as whitelisted dev fields; falls back to the day's own.
function currentDev(env, fallback) {
  const id = metrics.readIdentity(env);
  const d = id ? { login: id.github_login || null, source: id.source || 'unknown' } : (fallback || { login: null, source: 'unknown' });
  return pick(SPEC.dev, d);
}
// Detached catch-up only (gh is fine here): retry the GitHub login lookup once a day while the
// cached identity is not from gh. A missing/corrupt cache is initialized immediately.
function refreshIdentity(env = process.env, { resolve = () => metrics.resolveIdentity(), now = Date.now() } = {}) {
  try {
    const id = metrics.readIdentity(env);
    if (id && id.source === 'gh' && id.github_login) return false;
    if (id && now - fs.statSync(metrics.identityFile(env)).mtimeMs < 864e5) return false;
    const fresh = resolve();
    if (fresh && fresh.github_login) return metrics.writeIdentity(fresh, env);
    if (!id) metrics.writeIdentity(fresh || { github_login: null, source: 'unknown' }, env);
    fs.utimesSync(metrics.identityFile(env), new Date(now), new Date(now));   // try again tomorrow
  } catch { /* fail silent */ }
  return false;
}


function retryAfterMs(headers) {
  if (!headers) return null;
  const v = headers['retry-after'];
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const at = Date.parse(s);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}
function backoffMs(attempt, retryAfter, random) {
  const exp = Math.min(BACKOFF_CAP_MS, 1000 * 2 ** attempt);
  const jittered = exp * (0.5 + random());
  return Math.max(retryAfter || 0, jittered);
}
// In-process retry of transient upload failures (5xx, 408, 429, timeout, offline)
// for up to ~30 minutes, with jittered exponential backoff and Retry-After.
async function flushWithRetry(opts = {}) {
  const budget = opts.budgetMs != null ? opts.budgetMs : RETRY_BUDGET_MS;
  const sleep = opts.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const clock = opts.clock || (() => Date.now());
  const random = opts.random || Math.random;
  const started = clock();
  let attempt = 0;
  let last;
  while (true) {
    last = await flush(opts);
    if (opts.duringUpload) { try { opts.duringUpload(last); } catch { /* test hook */ } }
    if (!last || !last.transient) return last;
    const remaining = budget - (clock() - started);
    if (remaining <= 0) return last;
    const delay = backoffMs(attempt, last.retryAfterMs, random);
    if (delay > remaining) return last;
    if (opts.heartbeat) { try { opts.heartbeat(); } catch { /* ignore */ } }
    await sleep(delay);
    attempt++;
  }
}

// After the catch-up rollup (core/rollup.js, scheduled `metrics rollup --catch-up`).
async function afterCatchUp(opts = {}) {
  let version = opts.version;
  // same lookup as check.js: repo runtime copy (core/version.json), else the plugin root package.json
  for (const f of [path.join(__dirname, '..', 'version.json'), path.join(__dirname, '..', '..', 'package.json')]) {
    if (version) break;
    try { version = JSON.parse(fs.readFileSync(f, 'utf8')).version; } catch { /* next */ }
  }
  if (!metrics.userOff(opts.env || process.env)) refreshIdentity(opts.env || process.env, { resolve: opts.resolveIdentity });
  const shareResult = await flushWithRetry({ ...opts, version: version || 'unknown' });
  // Prompt upload is best-effort and never fails the metrics share. Late require so hook
  // entry points that cannot reach this module still cannot reach prompt-share.js.
  let prompts = null;
  try { prompts = await require('./prompt-share').afterCatchUp(opts); } catch { prompts = { error: true }; }
  return shareResult && typeof shareResult === 'object' ? { ...shareResult, prompts } : { share: shareResult, prompts };
}

// ---------------------------------------------------------------- CLI views
function status(env = process.env) {
  const s = outbox.settings(env);
  const st = readStatus(env);
  const rejected = outbox.entries(env).filter(e => e.rejected).map(e => {
    const r = readJson(path.join(outbox.dir(env), `${e.date}.rejected`)) || {};
    return { date: e.date, status: r.status || null, error: r.error || '' };
  });
  return {
    url: s.url, url_source: s.urlSource, url_ok: s.urlOk, token: s.token ? s.tokenSource : null,
    register_url: s.registerUrl, register: registerView(env, s),
    disclosed: metrics.isDisclosed(env), metrics_off: metrics.userOff(env),
    pending: outbox.entries(env).filter(e => !e.rejected).map(e => e.date), rejected,
    last: st.last || null, sent_30d: Object.keys(st.sent || {}).length
  };
}
function registerView(env, s) {
  if (s.token) {
    const v = { state: s.tokenSource === 'env' ? 'env token' : autoToken(env) ? 'registered' : 'manual token' };
    const te = readStatus(env).token_error;
    if (te && te.error === 'machine_mismatch' && te.source === s.tokenSource) return { ...v, state: 'machine_mismatch', token: v.state, at: te.at, status: 403 };
    return v;
  }
  const id = metrics.readIdentity(env);
  const r = outbox.readRegister(env);
  if (!id && !r) return { state: 'identity_uninitialized' };
  if (id && !id.github_login && !r) return { state: 'no_gh_login' };
  if (!r) return { state: 'pending', next_at: null };
  return { state: r.state === 'registered' ? 'pending' : r.state, at: r.at, next_at: r.next_at || null, status: r.status || null };
}
// What would be sent: the outbox plus finished days not prepared yet (no writes except machine.json).
function dryRun(env = process.env, now = new Date()) {
  const st = readStatus(env);
  const dates = new Set(outbox.entries(env).map(e => e.date));
  for (const d of candidates(env, now)) if (!st.sent[d]) dates.add(d);
  return [...dates].sort().map(date => {
    const f = readJson(path.join(outbox.dir(env), `${date}.json`));
    const payload = f || build(env, date);
    if (payload) payload.dev = currentDev(env, payload.dev);
    return payload && { date, bytes: Buffer.byteLength(JSON.stringify(payload)), payload };
  }).filter(Boolean);
}
// Saves this dev's own token (one per dev). The endpoint is not configurable per machine.
function setup(env = process.env, { token } = {}) {
  const cur = outbox.readSettings(env);
  delete cur.url;
  cur.token = token;
  cur.source = 'manual';
  return writeSettings(env, cur);
}


// Hold the rollup lock through the upload (and in-process retries) so only one uploader runs.
// Lives here (not in rollup.js) so hook entry points cannot reach this network module.
async function runCatchUp(opts = {}) {
  const rollup = require('./rollup');
  const o = { env: process.env, ...opts };
  if (metrics.userOff(o.env)) return null;
  if (!rollup.takeLock(o.env)) return null;
  try {
    const dates = rollup.catchUpBody(o);
    let upload = null;
    if (o.upload) {
      if (o.duringUpload) { try { o.duringUpload(); } catch { /* test hook */ } }
      upload = await afterCatchUp({
        ...o,
        heartbeat: () => rollup.touchLock(o.env)
      });
    }
    return { dates, upload };
  } finally {
    rollup.releaseLock(o.env);
  }
}

module.exports = { MAX_COMMIT_IDS_REPO, MAX_COMMIT_IDS_TOTAL, register, orgMember, refreshIdentity, safeRepoKey, SHARE_V, KEEP_DAYS, RETRY_BUDGET_MS, project, validate, machineId, prepare, flush, flushWithRetry, afterCatchUp, runCatchUp, status, dryRun, setup, post, retryAfterMs };
