'use strict';
// Team share outbox: local files only, no network (#37 Phase 5, decision 9).
// Reachable from the SessionStart hook through rollup.needsCatchUp, so it must stay cheap:
// a few small file reads and one readdir. The upload itself lives in share.js and runs
// only in the detached catch-up process.
const fs = require('fs');
const path = require('path');
const metrics = require('./metrics');
const { SHARE_URL, REGISTER_URL } = require('./config');

const RETRY_MS = 60 * 60 * 1000;   // a failed upload is retried at most hourly from session start
const KEEP_DAYS = 30;
const dir = (env = process.env) => path.join(metrics.metricsDir(env), 'share');
const statusFile = (env = process.env) => path.join(dir(env), 'status.json');
const settingsFile = (env = process.env) => path.join(metrics.baseDir(env), 'share.json');
const dailyDir = (env) => path.join(metrics.metricsDir(env), 'daily');
const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

function asMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  return Date.now();
}
function daysAgo(now, n) { return metrics.localDate(new Date(asMs(now) - n * 864e5)); }
function todayOf(now) { return metrics.localDate(now instanceof Date ? now : new Date(asMs(now))); }

function readSettings(env = process.env) {
  try { const j = JSON.parse(fs.readFileSync(settingsFile(env), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function readStatus(env) {
  try { const j = JSON.parse(fs.readFileSync(statusFile(env), 'utf8')); return j && typeof j === 'object' ? j : { sent: {} }; } catch { return { sent: {} }; }
}
// HTTPS only; plain http only to this machine (tests, a local receiver).
function urlAllowed(u) {
  let x; try { x = new URL(String(u)); } catch { return false; }
  if (x.protocol === 'https:') return true;
  return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
}
const isLocal = (u) => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(String(u)).hostname); } catch { return false; } };
// Endpoint: the kit constant SHARE_URL only (no per-machine override; a "url" in share.json is
// ignored). AI_FIRST_SHARE_URL is for tests and is honoured only for a loopback receiver
// (localhost / 127.0.0.1 / [::1]); no env flag can point uploads or registration at another host,
// because a repo's committed agent settings can set session env vars (PR #45 review).
// Token (one per dev): AI_FIRST_SHARE_TOKEN, else ~/.ai-first/share.json.
function settings(env = process.env) {
  const f = readSettings(env);
  const e = env.AI_FIRST_SHARE_URL;
  const [url, urlSource] = e && isLocal(e) ? [e, 'env (test)'] : SHARE_URL ? [SHARE_URL, 'kit'] : [null, null];
  const [token, tokenSource] = env.AI_FIRST_SHARE_TOKEN ? [env.AI_FIRST_SHARE_TOKEN, 'env'] : f.token ? [f.token, 'share.json'] : [null, null];
  // Register endpoint: AI_FIRST_REGISTER_URL when loopback, else derived from a loopback
  // AI_FIRST_SHARE_URL (last path segment -> "register"), else the kit REGISTER_URL.
  let reg = REGISTER_URL || null;
  if (env.AI_FIRST_REGISTER_URL && isLocal(env.AI_FIRST_REGISTER_URL)) reg = env.AI_FIRST_REGISTER_URL;
  else if (urlSource === 'env (test)') { try { const x = new URL(e); x.pathname = x.pathname.replace(/[^/]*$/, 'register'); reg = x.toString(); } catch { reg = null; } }
  return { url, urlSource, urlOk: !!url && urlAllowed(url), token, tokenSource, registerUrl: reg, registerOk: !!reg && urlAllowed(reg) };
}
// Auto-registration state (status.json "register"): { state, at, next_at, login }.
function readRegister(env = process.env) {
  try { const j = JSON.parse(fs.readFileSync(statusFile(env), 'utf8')); return (j && j.register) || null; } catch { return null; }
}
// No token yet: may a registration be tried now? Needs a gh login (identity.json). A changed gh
// login retries at once; other states (not_org_member and conflict: daily) wait for next_at.
function registerDue(env = process.env, now = Date.now()) {
  let id = null; try { id = JSON.parse(fs.readFileSync(path.join(metrics.baseDir(env), 'identity.json'), 'utf8')); } catch { /* none */ }
  const login = id && id.github_login;
  if (!login) return false;
  const r = readRegister(env);
  if (!r) return true;
  if (r.login && String(r.login).toLowerCase() !== String(login).toLowerCase()) return true;
  if (!r.next_at) return true;
  return asMs(now) >= Date.parse(r.next_at);
}
// Dates in the outbox; rejected ones (4xx) carry a <date>.rejected marker.
function entries(env = process.env) {
  let files = [];
  try { files = fs.readdirSync(dir(env)); } catch { return []; }
  const set = new Set(files);
  return files.map(f => DATE_FILE.exec(f)).filter(Boolean).map(m => ({ date: m[1], rejected: set.has(`${m[1]}.rejected`) })).sort((a, b) => a.date.localeCompare(b.date));
}
// Uploads do not wait for the upload disclosure marker (~/.ai-first/metrics/.disclosed): the
// notice is shown at install, at `metrics on` and once at the next kit session start, but it
// is informational. There is no share start date any more: every final day in the 30-day
// window is a candidate. A share_from left in status.json by older kits is ignored, so days
// held back by the old gate (e.g. after the 0.13.0 text change) are sent. The receiver
// upserts on login|machine|date, so a day sent twice is harmless.
// Final past days in the 30-day window, not already in the outbox (pending
// or rejected) and not in status.sent. Cheap: readdirs + status.json, no JSON parse of dailies.
function calendarMs(today, now) {
  if (typeof today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return asMs(now);
  const [y, m, d] = today.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0).getTime();
}
function unsentFinals(env = process.env, now = Date.now(), today = todayOf(now)) {
  const from = daysAgo(calendarMs(today, now), KEEP_DAYS);
  let files = [];
  try { files = fs.readdirSync(dailyDir(env)); } catch { return []; }
  const set = new Set(files);
  const have = new Set(entries(env).map(e => e.date));
  const sent = readStatus(env).sent || {};
  return files.map(f => DATE_FILE.exec(f)).filter(Boolean).map(m => m[1])
    .filter(d => d < today && d >= from && !set.has(`${d}.partial`) && !have.has(d) && !sent[d])
    .sort();
}
// Final days (past, no .partial) within 30 days: write candidates.
function finalDates(env, now) {
  const today = todayOf(now), from = daysAgo(now, KEEP_DAYS);
  let files = [];
  try { files = fs.readdirSync(dailyDir(env)); } catch { return []; }
  const set = new Set(files);
  return files.map(f => DATE_FILE.exec(f)).filter(Boolean).map(m => m[1])
    .filter(d => d < today && d >= from && !set.has(`${d}.partial`)).sort();
}
// SessionStart: is there an upload worth a catch-up spawn? Never for rejected days (they wait
// for a new version or config, picked up by the next catch-up), never more than hourly.
// Also true when a final daily was rolled up but never made it into the outbox (stranded day).
function wantsUpload(env = process.env, now = Date.now(), today) {
  try {
    const s = settings(env);
    if (!s.urlOk) return false;
    if (!s.token && !(s.registerOk && registerDue(env, now))) return false;
    if (!entries(env).some(e => !e.rejected) && unsentFinals(env, now, today).length === 0) return false;
    try { if (Date.now() - fs.statSync(statusFile(env)).mtimeMs < RETRY_MS) return false; } catch { /* never attempted */ }
    return true;
  } catch { return false; }
}
module.exports = {
  readRegister, registerDue, dir, statusFile, settingsFile, readSettings, settings, urlAllowed,
  entries, wantsUpload, RETRY_MS, KEEP_DAYS, unsentFinals, finalDates, dailyDir, asMs, daysAgo
};
