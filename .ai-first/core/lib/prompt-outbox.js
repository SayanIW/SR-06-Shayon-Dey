'use strict';
// Filesystem-only prompt outbox. No network. Safe to require from rollup.js (needsCatchUp).
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const metrics = require('./metrics');

const KEEP_DAYS = 7;
const MAX_RECORD_RETRIES = 3;
const dir = (env = process.env) => path.join(metrics.metricsDir(env), 'prompts');
const dateFile = (env, date) => path.join(dir(env), `${date}.jsonl`);
const quarantineFile = (env, date) => path.join(dir(env), `${date}.quarantine.jsonl`);
const pendingFile = (env) => path.join(dir(env), 'pending.jsonl');
const statusFile = (env) => path.join(dir(env), 'status.json');
const acceptFile = (env) => path.join(metrics.metricsDir(env), '.prompt-accepted');
const offFile = (env) => path.join(metrics.baseDir(env), 'prompts.off');
const tokenFile = (env) => path.join(metrics.baseDir(env), 'prompt-token.json');
const configCacheFile = (env) => path.join(dir(env), 'config-cache.json');

// F41: cross-process locks for shared prompt state.
//  - 'prompts' guards every commit of the accept marker, token and queue (short synchronous
//    sections, no network I/O).
//  - 'prompts-issue' is held across a server token issuance (accept or unattended refresh),
//    because the receiver keeps one token per login and machine and replaces it on each issue.
// A lock file holds {pid, token}. It is taken over only when its holder process is gone, or it
// is older than the lock's maximum age; it is released only by the holder whose token it holds.
const lockFile = (env, name = 'prompts') => path.join(metrics.metricsDir(env), `${name}.lock`);
const LOCK_INCOMPLETE_MS = 30000; // a lock without readable content (crash right after create)
const LOCK_MAX_AGE = { prompts: 10 * 60e3, 'prompts-issue': 30 * 60e3 };
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}
// One attempt. Returns the owner token, or null when the lock is held (after removing a stale one).
function tryLock(f, maxAgeMs) {
  const token = crypto.randomBytes(12).toString('hex');
  let fd = null;
  try { fd = fs.openSync(f, 'wx', 0o600); } catch (e) { if (!e || e.code !== 'EEXIST') throw e; }
  if (fd !== null) {
    try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() })); } finally { fs.closeSync(fd); }
    return token;
  }
  let st;
  try { st = fs.lstatSync(f); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
  let raw = '';
  try { raw = fs.readFileSync(f, 'utf8'); } catch { /* dangling symlink or unreadable: no content */ }
  let info = null;
  try { info = JSON.parse(raw); } catch { /* incomplete */ }
  const age = Date.now() - st.mtimeMs;
  const stale = info && Number.isInteger(info.pid) ? (!pidAlive(info.pid) || age > maxAgeMs) : age > LOCK_INCOMPLETE_MS;
  if (stale) {
    // Remove only the exact lock judged stale, never a successor created meanwhile.
    let again = null;
    try { again = fs.readFileSync(f, 'utf8'); } catch { again = ''; }
    if (again === raw) { try { fs.rmSync(f, { force: true }); } catch { /* */ } }
  }
  return null;
}
function unlock(f, token) {
  try {
    const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (cur && cur.token === token) fs.rmSync(f, { force: true });
  } catch { /* gone or replaced: not ours to remove */ }
}
function withLock(env, fn, { waitMs = 3000, name = 'prompts' } = {}) {
  const f = lockFile(env, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const deadline = Date.now() + waitMs;
  let token = tryLock(f, LOCK_MAX_AGE[name] || LOCK_MAX_AGE.prompts);
  while (token === null) {
    if (Date.now() > deadline) throw new Error('prompts_lock_busy');
    sleepSync(10);
    token = tryLock(f, LOCK_MAX_AGE[name] || LOCK_MAX_AGE.prompts);
  }
  try { return fn(); } finally { unlock(f, token); }
}
async function withLockAsync(env, fn, { waitMs = 3000, name = 'prompts' } = {}) {
  const f = lockFile(env, name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const deadline = Date.now() + waitMs;
  let token = tryLock(f, LOCK_MAX_AGE[name] || LOCK_MAX_AGE.prompts);
  while (token === null) {
    if (Date.now() > deadline) throw new Error('prompts_lock_busy');
    await new Promise(r => setTimeout(r, 25));
    token = tryLock(f, LOCK_MAX_AGE[name] || LOCK_MAX_AGE.prompts);
  }
  try { return await fn(); } finally { unlock(f, token); }
}

// Hot-path writers (capture, turn close) never touch the queue without the lock. If it stays busy
// they write a spill file of their own, which the next lock holder merges: nothing is lost and no
// rewrite can drop it.
const spillDir = (env) => path.join(dir(env), 'spill');
function writeSpill(env, entry) {
  const d = spillDir(env);
  fs.mkdirSync(d, { recursive: true });
  const name = `${String(Date.now()).padStart(15, '0')}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.json`;
  const tmp = path.join(d, '.' + name + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
  fs.renameSync(tmp, path.join(d, name));
}
// Call only while holding the 'prompts' lock.
function mergeSpill(env) {
  const d = spillDir(env);
  let names = [];
  try { names = fs.readdirSync(d).filter(n => /^\d+-\d+-[0-9a-f]+\.json$/.test(n)).sort(); } catch { return 0; }
  // Appends first, then finalizes: a turn's close never runs before its open, even when both were
  // spilled in the same millisecond.
  const entries = names.map(name => ({ f: path.join(d, name), e: readJson(path.join(d, name)) }));
  for (const { e } of entries) {
    if (e && e.op === 'append' && e.rec) upsertJsonl(e.target === 'pending' ? pendingFile(env) : dateFile(env, e.date), e.rec);
  }
  for (const { e } of entries) {
    if (e && e.op === 'finalize' && e.uid) applyFinalize(env, e.uid, e.outcome, e.defaults, e.fields);
  }
  for (const { f } of entries) fs.rmSync(f, { force: true });
  return entries.length;
}
// `fields`: values only known once the turn is over (the model and effort that answered it).
function applyFinalize(env, uid, outcome, defaults, fields) {
  const pend = readJsonl(pendingFile(env));
  const rec = pend.find(r => r.uid === uid);
  if (!rec) return false;
  rec.outcome = { ...(defaults || {}), ...(rec.outcome || {}), ...(outcome || {}) };
  for (const k of ['model', 'effort']) if (fields && typeof fields[k] === 'string' && fields[k]) rec[k] = fields[k];
  // Date file first: a crash in between leaves the record in both places, and the next finalize or
  // upload keeps one copy per uid (BUG-005), never a loss.
  upsertJsonl(dateFile(env, rec.date), rec);
  writeJsonl(pendingFile(env), pend.filter(r => r.uid !== uid));
  return true;
}
// Append a captured record: under the lock (merging any spill first), else to a spill file.
function queueAppend(env, target, date, rec, { waitMs = 250 } = {}) {
  try {
    return withLock(env, () => {
      mergeSpill(env);
      upsertJsonl(target === 'pending' ? pendingFile(env) : dateFile(env, date), rec);
      return 'queued';
    }, { waitMs });
  } catch (e) {
    if (!e || e.message !== 'prompts_lock_busy') throw e;
    writeSpill(env, { op: 'append', target, date, rec });
    return 'spilled';
  }
}
// Move a pending record to its date file with its outcome: under the lock, else via a spill file.
function queueFinalize(env, uid, outcome, defaults, { waitMs = 250, fields } = {}) {
  try {
    return withLock(env, () => { mergeSpill(env); return applyFinalize(env, uid, outcome, defaults, fields); }, { waitMs });
  } catch (e) {
    if (!e || e.message !== 'prompts_lock_busy') throw e;
    // The open may itself still be in a spill file, so spill the close unconditionally; the merge
    // drops it if no pending record matches.
    writeSpill(env, { op: 'finalize', uid, outcome, defaults, fields });
    return true;
  }
}

// Stage a JSON file next to its target; commit() renames it into place, abort() removes it.
// The accept writes token and marker this way, so a failed write changes nothing.
function stageJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 }); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* */ } throw e; }
  return {
    commit: () => fs.renameSync(tmp, f),
    abort: () => { try { fs.rmSync(tmp, { force: true }); } catch { /* */ } }
  };
}

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
}

function userPromptsOff(env = process.env) {
  if (env && env.AI_FIRST_PROMPTS !== undefined && /^(0|off|false|no)$/i.test(String(env.AI_FIRST_PROMPTS).trim())) return true;
  try { return fs.existsSync(offFile(env)); } catch { return false; }
}
function setUserSwitch(on, env = process.env) {
  if (on) { fs.rmSync(offFile(env), { force: true }); return; }
  fs.mkdirSync(metrics.baseDir(env), { recursive: true });
  fs.writeFileSync(offFile(env), 'prompts off (ai-first prompts on to resume; metrics stay on)\n');
}

// Fail-closed: any read/parse/schema error means not accepted.
function readAccept(env = process.env) {
  try {
    const raw = fs.readFileSync(acceptFile(env), 'utf8');
    const j = JSON.parse(raw);
    if (!j || typeof j !== 'object') return null;
    if (typeof j.notice_id !== 'string' || typeof j.accepted_at !== 'string') return null;
    if (j.surface !== 'cli-tty') return null;
    if (j.verified !== true) return null;
    if (Number.isNaN(Date.parse(j.accepted_at))) return null;
    return j;
  } catch { return null; }
}

function writeAccept(record, env = process.env) {
  fs.mkdirSync(metrics.metricsDir(env), { recursive: true });
  fs.writeFileSync(acceptFile(env), JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
}

function clearAccept(env = process.env) {
  try { fs.rmSync(acceptFile(env), { force: true }); } catch { /* */ }
}

function appendJsonl(file, rec) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* */ }
}

// BUG-005: a transcript re-read after a killed catch-up captures the same prompt again (same uid).
// Every queue write replaces a record with the same uid instead of appending a copy; latest wins.
function upsertJsonl(file, rec) {
  const cur = readJsonl(file);
  if (!rec || !rec.uid || !cur.some(r => r.uid === rec.uid)) return appendJsonl(file, rec);
  writeJsonl(file, cur.filter(r => r.uid !== rec.uid).concat([rec]));
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// Rewrites go to a temp file renamed into place, so a crash mid-write keeps the previous file.
function writeJsonl(file, recs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, recs.map(r => JSON.stringify(r)).join('\n') + (recs.length ? '\n' : ''), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* */ }
    throw e;
  }
}

function prune(env = process.env, now = new Date()) {
  const cut = metrics.localDate(new Date(now.getTime() - KEEP_DAYS * 864e5));
  let files = [];
  try { files = fs.readdirSync(dir(env)); } catch { return; }
  for (const f of files) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:\.quarantine)?\.jsonl$/.exec(f);
    if (m && m[1] < cut) fs.rmSync(path.join(dir(env), f), { force: true });
    // Temp files a crash left mid-rewrite hold prompt text: drop them once clearly abandoned.
    if (/\.\d+\.[0-9a-f]+\.tmp$/.test(f)) {
      try {
        const p = path.join(dir(env), f);
        if (Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.rmSync(p, { force: true });
      } catch { /* */ }
    }
  }
  // pending records older than KEEP_DAYS
  const pend = readJsonl(pendingFile(env)).filter(r => r.ts && metrics.localDate(new Date(r.ts)) >= cut);
  writeJsonl(pendingFile(env), pend);
}

function pendingDates(env = process.env, today = metrics.localDate(), now = Date.now()) {
  const st = readJson(statusFile(env)) || { sent: {} };
  let files = [];
  try { files = fs.readdirSync(dir(env)); } catch { return []; }
  const out = [];
  for (const f of files) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
    if (!m || m[1] >= today) continue;
    // A sent day's file is emptied on success, so a non-empty file means late records
    // (for example a turn that closed after the upload). Offer it again.
    if (st.sent && st.sent[m[1]]) {
      let size = 0;
      try { size = fs.statSync(path.join(dir(env), f)).size; } catch { /* */ }
      if (!size) continue;
    }
    const fail = st.failed && st.failed[m[1]];
    if (fail && fail.next_try && Date.parse(fail.next_try) > now) continue;
    out.push(m[1]);
  }
  return out.sort();
}

function wantsUpload(env = process.env, now = Date.now(), today = metrics.localDate()) {
  if (metrics.userOff(env) || userPromptsOff(env)) return false;
  if (!readAccept(env)) return false;
  return pendingDates(env, today, now).length > 0;
}

function markSent(env, date, extra = {}) {
  const st = readJson(statusFile(env)) || { sent: {} };
  st.sent = st.sent || {};
  st.sent[date] = { at: new Date().toISOString(), ...extra };
  if (st.failed) delete st.failed[date];
  st.last = { date, at: st.sent[date].at, ...extra };
  writeJson(statusFile(env), st);
}

function markFailed(env, date, extra = {}) {
  const st = readJson(statusFile(env)) || { sent: {} };
  st.failed = st.failed || {};
  const prev = st.failed[date] || {};
  const tries = (prev.tries || 0) + 1;
  const delayMin = Math.min(24 * 60, 15 * Math.pow(2, Math.min(tries - 1, 7))); // 15m .. 24h
  const next = new Date(Date.now() + delayMin * 60 * 1000).toISOString();
  st.failed[date] = { at: new Date().toISOString(), tries, next_try: next, ...extra };
  writeJson(statusFile(env), st);
  return st.failed[date];
}

function purgeLocal(env = process.env) {
  const gone = [];
  const d = dir(env);
  if (fs.existsSync(d)) { fs.rmSync(d, { recursive: true, force: true }); gone.push(d); }
  return gone;
}

function appendQuarantine(env, date, rec, reason) {
  const row = { ...rec, _quarantine_reason: reason || 'retry_cap', _quarantined_at: new Date().toISOString() };
  appendJsonl(quarantineFile(env, date), row);
  return row;
}

module.exports = {
  KEEP_DAYS, MAX_RECORD_RETRIES,
  dir, dateFile, quarantineFile, pendingFile, statusFile, acceptFile, offFile, tokenFile, configCacheFile,
  readJson, writeJson, readJsonl, writeJsonl, appendJsonl, upsertJsonl, appendQuarantine,
  userPromptsOff, setUserSwitch, readAccept, writeAccept, clearAccept,
  prune, pendingDates, wantsUpload, markSent, markFailed, purgeLocal,
  lockFile, withLock, withLockAsync, mergeSpill, queueAppend, queueFinalize, stageJson
};
