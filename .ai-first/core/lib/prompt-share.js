'use strict';
// Prompt upload and identity verification. Network module.
// Loaded only by the detached catch-up (via share.afterCatchUp) and the CLI. Never by a hook.
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');
const metrics = require('./metrics');
const config = require('./config');
const outbox = require('./prompt-outbox');
const prompts = require('./prompts');
const share = require('./share'); // machineId, request helpers? avoid circular - share will require us late.

const TIMEOUT_MS = 15000;
const CACHE_MS = 6 * 3600 * 1000;
const CHUNK_RECORDS = 200;
const CHUNK_BYTES = 150 * 1024;
const SSH_NS = config.SSH_NAMESPACE;

function promptsUrl(env = process.env) {
  const override = env && env.AI_FIRST_PROMPTS_URL;
  if (override) {
    try {
      const u = new URL(override);
      const loop = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]';
      if (loop) return override.replace(/\/$/, '');
    } catch { /* ignore */ }
  }
  return (config.PROMPTS_URL || '').replace(/\/$/, '') || null;
}
function anonKey(env = process.env) {
  return (env && env.AI_FIRST_PROMPTS_ANON) || config.PROMPTS_ANON_KEY || '';
}

function request(method, url, headers, body, timeoutMs = TIMEOUT_MS) {
  return new Promise(resolve => {
    let done = false;
    let timer = null;
    const finish = (r) => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve(r); } };
    try {
      const u = new URL(url);
      const lib = u.protocol === 'https:' ? require('https') : require('http');
      const buf = body != null ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) : null;
      const h = { Accept: 'application/json', ...(headers || {}) };
      if (buf) { if (!h['Content-Type']) h['Content-Type'] = 'application/json'; h['Content-Length'] = buf.length; }
      const req = lib.request(u, { method, headers: h }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', c => { if (text.length < 8000) text += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(text); } catch { /* */ }
          finish({ status: res.statusCode, text, json, headers: res.headers });
        });
        res.on('error', () => finish({ error: 'response error' }));
      });
      timer = setTimeout(() => { req.destroy(); finish({ error: `timeout after ${timeoutMs} ms` }); }, timeoutMs);
      req.on('error', e => finish({ error: (e && e.code) || 'network error' }));
      req.end(buf);
    } catch (e) { finish({ error: (e && e.message) || 'request error' }); }
  });
}

function authHeaders(env, token) {
  const h = { apikey: anonKey(env) };
  if (token) h.Authorization = `Bearer ${token}`;
  else h.Authorization = `Bearer ${anonKey(env)}`;
  return h;
}

async function fetchConfig(env = process.env, { force } = {}) {
  const url = promptsUrl(env);
  if (!url) return { ok: false, reason: 'no_url' };
  const cache = outbox.readJson(outbox.configCacheFile(env));
  if (!force && cache && cache.fetched_at && Date.now() - Date.parse(cache.fetched_at) < CACHE_MS) return { ok: true, config: cache, cached: true };
  const r = await request('GET', `${url}/config`, authHeaders(env));
  if (r.error || !(r.status >= 200 && r.status < 300) || !r.json) {
    if (cache) return { ok: true, config: cache, stale: true };
    return { ok: false, reason: r.error || `http ${r.status}` };
  }
  const cfg = { ...r.json, fetched_at: new Date().toISOString() };
  // notice_id can only close the gate. orgs is recorded as the server sent it
  // ('*' means any repo; an empty or missing list is fail-closed). A list
  // without '*' narrows below the compiled default and is honoured as-is.
  if (!Array.isArray(cfg.orgs)) cfg.orgs = [];
  outbox.writeJson(outbox.configCacheFile(env), cfg);
  if (cfg.purge_local) outbox.purgeLocal(env);
  return { ok: true, config: cfg };
}

function savedToken(env) {
  const j = outbox.readJson(outbox.tokenFile(env));
  return j && typeof j.token === 'string' ? j.token : null;
}

function listLocalPubKeys() {
  const home = os.homedir();
  const dir = path.join(home, '.ssh');
  const out = [];
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.pub')) continue;
      try { out.push({ file: path.join(dir, f.replace(/\.pub$/, '')), pub: fs.readFileSync(path.join(dir, f), 'utf8').trim(), pubFile: path.join(dir, f) }); } catch { /* */ }
    }
  } catch { /* */ }
  try {
    const r = cp.spawnSync('ssh-add', ['-L'], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status === 0) for (const line of String(r.stdout || '').split(/\n/)) if (line.startsWith('ssh-') || line.startsWith('ecdsa-')) out.push({ file: null, pub: line.trim(), agent: true });
  } catch { /* */ }
  return out;
}

function pickKey(githubLines, local) {
  const allowed = new Set(githubLines.map(l => l.trim().split(/\s+/).slice(0, 2).join(' ')));
  for (const k of local) {
    const norm = (k.pub || '').trim().split(/\s+/).slice(0, 2).join(' ');
    if (allowed.has(norm)) return k;
  }
  return null;
}

function supportsYSign(bin) {
  try {
    const r = cp.spawnSync(bin, ['-Y'], {
      encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    if (r.error && r.error.code === 'ENOENT') return false;
    const err = String(r.stderr || '') + String(r.stdout || '');
    if (/unknown option|illegal option|invalid option/i.test(err)) return false;
    return true;
  } catch { return false; }
}

function sshKeygenCandidates() {
  const cand = [];
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    cand.push(
      path.join(root, 'System32', 'OpenSSH', 'ssh-keygen.exe'),
      path.join(pf, 'Git', 'usr', 'bin', 'ssh-keygen.exe'),
      path.join(pfx86, 'Git', 'usr', 'bin', 'ssh-keygen.exe'),
      path.join(pf, 'OpenSSH', 'ssh-keygen.exe')
    );
  }
  cand.push('ssh-keygen');
  return cand;
}

let cachedSshKeygen = undefined; // undefined = not probed; null = missing
function sshKeygenBin() {
  if (cachedSshKeygen !== undefined) return cachedSshKeygen;
  for (const c of sshKeygenCandidates()) {
    if (supportsYSign(c)) {
      cachedSshKeygen = c;
      return cachedSshKeygen;
    }
  }
  cachedSshKeygen = null;
  return null;
}
function resetSshKeygenCache() { cachedSshKeygen = undefined; }

function bindPayload({ login, machine_id, challenge_id, nonce, expires_at }) {
  return `ai-first-prompts/v1\n${login}\n${machine_id}\n${challenge_id}\n${nonce}\n${expires_at}`;
}

function signChallenge(payload, key, { interactive = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aifirst-ssh-'));
  const msg = path.join(tmp, 'challenge');
  fs.writeFileSync(msg, payload); // ssh-keygen -Y sign signs the file bytes
  const bin = sshKeygenBin();
  if (!bin) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return { ok: false, reason: 'sign_failed', hint: 'OpenSSH ssh-keygen with -Y sign was not found. On Windows, install Git for Windows or OpenSSH 8.1+, and run accept from PowerShell or Windows Terminal (ECDSA and FIDO/sk- keys are not supported).' };
  }
  // Prefer the private key file when it exists (more reliable on OpenSSH 8.1/8.6 without an agent).
  let keyArg = (key.file && fs.existsSync(key.file)) ? key.file : (key.pubFile || key.file);
  if (!keyArg && key.pub) {
    keyArg = path.join(tmp, 'key.pub');
    fs.writeFileSync(keyArg, key.pub.endsWith('\n') ? key.pub : key.pub + '\n');
  }
  if (!keyArg) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return { ok: false, reason: 'no_key_file' };
  }
  const r = cp.spawnSync(bin, ['-Y', 'sign', '-f', keyArg, '-n', SSH_NS, msg], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
    stdio: [interactive ? 'inherit' : 'ignore', 'pipe', 'pipe']
  });
  const sigPath = msg + '.sig';
  let sig = null;
  try { sig = fs.readFileSync(sigPath, 'utf8'); } catch { /* */ }
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!sig || r.status !== 0) return { ok: false, reason: 'sign_failed', stderr: String(r.stderr || '').slice(0, 400) };
  return { ok: true, signature: sig, public_key: key.pub };
}

async function fetchGithubKeys(login, env = process.env) {
  const url = `${githubUrl(env)}/${encodeURIComponent(login)}.keys`;
  const r = await request('GET', url, { 'User-Agent': 'ai-first-kit' }, null, 10000);
  if (r.error || r.status !== 200) return { ok: false, reason: r.error || `http ${r.status}` };
  const lines = String(r.text || '').split(/\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  return { ok: true, lines };
}

function genericVerifyError(raw, status) {
  const s = String(raw || '');
  if (s === 'org_token_required' || status === 503) return { reason: 'org_token_required', hint: 'The server needs a GitHub org token (GITHUB_ORG_TOKEN) to check private membership. Ask the project owner to set that Edge Function secret.' };
  return { reason: 'verify_failed', detail: undefined };
}

async function acceptFlow({ login, machineId, env = process.env, keyFile, interactive = false, write = true } = {}) {
  const url = promptsUrl(env);
  if (!url) return { ok: false, reason: 'no_url' };
  const start = await request('POST', `${url}/verify/start`, {
    ...authHeaders(env),
    'X-AI-First-Version': require('../../package.json').version
  }, {
    login, machine_id: machineId, plugin_version: require('../../package.json').version
  });
  if (start.error || start.status !== 200 || !start.json || !start.json.nonce) {
    const err = (start.json && start.json.error) || start.error;
    if (err === 'org_token_required' || start.status === 503) return genericVerifyError(err, start.status);
    return { ok: false, reason: 'verify_failed' };
  }
  const { nonce, challenge_id, expires_at } = start.json;
  const keys = await fetchGithubKeys(login, env);
  if (!keys.ok) return { ok: false, reason: 'verify_failed' };
  const local = listLocalPubKeys();
  let key = keyFile ? { file: keyFile, pubFile: fs.existsSync(keyFile + '.pub') ? keyFile + '.pub' : keyFile, pub: fs.existsSync(keyFile + '.pub') ? fs.readFileSync(keyFile + '.pub', 'utf8') : '' } : pickKey(keys.lines, local);
  if (!key) return { ok: false, reason: 'no_matching_key', hint: 'No SSH key on this machine matches your GitHub account. Run ai-first prompts accept without --ssh or --key to confirm with a one-time code in the browser, or add an Ed25519 or RSA SSH key from this machine to github.com/settings/keys and retry. ECDSA and hardware/FIDO (sk-) keys are not supported yet. On Windows use PowerShell or Windows Terminal if Git Bash cannot see a TTY.' };
  const payload = bindPayload({ login, machine_id: machineId, challenge_id, nonce, expires_at });
  const signed = signChallenge(payload, key, { interactive });
  if (!signed.ok) return signed;
  const fin = await request('POST', `${url}/verify/ssh`, {
    ...authHeaders(env),
    'X-AI-First-Version': require('../../package.json').version
  }, {
    login, machine_id: machineId, challenge_id, signature: signed.signature, public_key: signed.public_key
  });
  if (fin.error || fin.status !== 200 || !fin.json || !fin.json.token) {
    const err = (fin.json && fin.json.error) || fin.error;
    if (err === 'org_token_required' || fin.status === 503) return genericVerifyError(err, fin.status);
    return { ok: false, reason: 'verify_failed' };
  }
  const credential = {
    token: fin.json.token, login, machine_id: machineId,
    verified_at: new Date().toISOString(), method: 'ssh',
    expires_at: fin.json.expires_at || null
  };
  // write:false hands the credential back so the caller can commit it under the prompts lock.
  if (write) outbox.withLock(env, () => outbox.writeJson(outbox.tokenFile(env), credential));
  return { ok: true, login, expires_at: fin.json.expires_at, credential };
}

// ---- F41: GitHub device-flow identity (interactive accept only) ----
// The OAuth App asks for no scope, so its token can only read the public profile.
// The token goes to the prompts receiver's verify/oauth and nowhere else, and is never written to disk.

function githubUrl(env = process.env) {
  const override = env && env.AI_FIRST_GITHUB_URL;
  if (override) {
    try {
      const u = new URL(override);
      if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]') return override.replace(/\/$/, '');
    } catch { /* ignore */ }
  }
  return 'https://github.com';
}

const DEVICE_HINTS = {
  device_denied: 'The GitHub authorization was cancelled in the browser. Run ai-first prompts accept again to retry.',
  device_expired: 'The one-time code expired before it was authorized. Run ai-first prompts accept again for a new code.',
  device_start: 'Could not get a one-time code from GitHub. Check the network and retry, or use ai-first prompts accept --ssh.',
  device_poll: 'Lost contact with GitHub while waiting for authorization. Retry, or use ai-first prompts accept --ssh.'
};
const deviceFail = (reason, detail) => ({ ok: false, reason, hint: DEVICE_HINTS[reason], ...(detail ? { detail } : {}) });

async function deviceFlow({ env = process.env, clientId, onCode = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const gh = githubUrl(env);
  // GitHub documents these endpoints with form parameters; ask for a JSON answer.
  const hdr = { 'User-Agent': 'ai-first-kit', 'Content-Type': 'application/x-www-form-urlencoded' };
  const form = (o) => new URLSearchParams(o).toString();
  const start = await request('POST', `${gh}/login/device/code`, hdr, form({ client_id: clientId, scope: '' }));
  const s = start.json || {};
  if (start.error || start.status !== 200 || !s.device_code || !s.user_code) return deviceFail('device_start', start.error || (s.error ? String(s.error) : `http ${start.status}`));
  onCode({ user_code: s.user_code, verification_uri: s.verification_uri || 'https://github.com/login/device', expires_in: s.expires_in });
  let interval = Math.max(1, Number(s.interval) || 5);
  // Honour the advertised lifetime as-is (RFC 8628 §3.2); 900 s only when GitHub sends none.
  const life = Number(s.expires_in) > 0 ? Number(s.expires_in) : 900;
  const deadline = now() + life * 1000;
  let transient = 0;
  let backoff = 0; // extra seconds after connection failures (RFC 8628 §3.5: back off)
  while (now() < deadline) {
    // Never sleep past the code's expiry, and never poll after it.
    await sleep(Math.min((interval + backoff) * 1000, Math.max(0, deadline - now())));
    const left = deadline - now();
    if (left <= 0) break;
    const r = await request('POST', `${gh}/login/oauth/access_token`, hdr, form({
      client_id: clientId, device_code: s.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    }), Math.min(TIMEOUT_MS, left));
    const j = r.json || {};
    if (r.error || r.status >= 500 || !r.json) {
      if (++transient >= 3) return deviceFail('device_poll', r.error || `http ${r.status}`);
      backoff = backoff ? Math.min(backoff * 2, 60) : interval;
      continue;
    }
    backoff = 0;
    transient = 0;
    if (j.access_token) return { ok: true, access_token: String(j.access_token) };
    if (j.error === 'authorization_pending') continue;
    if (j.error === 'slow_down') { interval = Math.max(interval + 5, Number(j.interval) || 0); continue; }
    if (j.error === 'access_denied') return deviceFail('device_denied');
    if (j.error === 'expired_token') return deviceFail('device_expired');
    return deviceFail('device_poll', String(j.error || `http ${r.status}`));
  }
  return deviceFail('device_expired');
}

async function oauthVerify({ env, machineId, accessToken, login, write = true }) {
  const url = promptsUrl(env);
  if (!url) return { ok: false, reason: 'no_url' };
  const fin = await request('POST', `${url}/verify/oauth`, {
    ...authHeaders(env),
    'X-AI-First-Version': require('../../package.json').version
  }, { machine_id: machineId, access_token: accessToken, ...(login ? { login } : {}) });
  const j = fin.json || {};
  if (fin.error || fin.status !== 200 || !j.token || !j.login) {
    const err = j.error || fin.error;
    if (err === 'org_token_required' || fin.status === 503) return genericVerifyError(err, fin.status);
    if (err === 'not_org_member') return { ok: false, reason: 'not_org_member', hint: 'Your GitHub login is not a Nature-Technologies member. Ask an org owner to add you, then retry.' };
    if (err === 'login_mismatch') return { ok: false, reason: 'login_mismatch', hint: `You authorized a different GitHub account than --login ${login}. Retry signed in to GitHub as ${login}, or run accept without --login.` };
    if (err === 'revoke_failed') return { ok: false, reason: 'revoke_failed', hint: 'GitHub did not confirm the one-time sign-in was closed, so nothing was issued. Run ai-first prompts accept again.' };
    if (err === 'oauth_disabled') return { ok: false, reason: 'oauth_disabled', hint: 'Browser sign-in is not enabled on the server yet. Use ai-first prompts accept --ssh.' };
    return { ok: false, reason: 'verify_failed', ...(err ? { detail: String(err) } : {}) };
  }
  const credential = {
    token: j.token, login: j.login, machine_id: machineId,
    verified_at: new Date().toISOString(), method: 'oauth',
    expires_at: j.expires_at || null
  };
  if (write) outbox.withLock(env, () => outbox.writeJson(outbox.tokenFile(env), credential));
  return { ok: true, login: j.login, method: 'oauth', expires_at: j.expires_at, credential };
}

// The one entry point for `ai-first prompts accept`. Device flow when the server advertises a
// client id and SSH is not forced; otherwise the SSH signature flow (which needs a login).
// `login` is an explicit claim (--login) and is the only login sent with the device-flow token.
// `sshLogin` (e.g. the cached metrics identity) is used only for the SSH fallback, so a stale
// cache can never cause a login_mismatch on browser sign-in.
async function acceptInteractive({ login = null, sshLogin = null, machineId, env = process.env, keyFile = null, ssh = false, onCode, sleep, sshFlow = acceptFlow } = {}) {
  const forceSsh = !!(ssh || keyFile);
  let browser = 'skipped';   // why SSH is used: skipped (--ssh/--key) | not_offered | config_unavailable
  if (!forceSsh) {
    const cfg = await fetchConfig(env, { force: true });
    // Only a fresh answer from the receiver may turn on browser sign-in; a cached or stale
    // config (fetch failed) could name an OAuth App the server has since disabled.
    const fresh = cfg.ok && !cfg.cached && !cfg.stale && cfg.config;
    // Not fresh: /config failed (error status, bad body or a blip) and at most a cached copy exists.
    browser = fresh ? 'not_offered' : 'config_unavailable';
    const clientId = fresh && typeof cfg.config.github_client_id === 'string' ? cfg.config.github_client_id : '';
    if (clientId) {
      const dev = await deviceFlow({ env, clientId, onCode, sleep });
      if (!dev.ok) return dev;
      // The caller commits the credential with the accept marker under the lock.
      return oauthVerify({ env, machineId, accessToken: dev.access_token, login, write: false });
    }
  }
  const who = login || sshLogin;
  if (!who) {
    const why = WHY_SSH[browser] ? WHY_SSH[browser] + ', which needs your GitHub login. ' : '';
    return { ok: false, reason: 'no_login', hint: why + 'Could not determine your GitHub login; pass --login <github-username>.' };
  }
  const r = await sshFlow({ login: who, machineId, env, keyFile, interactive: true, write: false });
  if (r && r.ok) return { ...r, method: 'ssh' };
  // BUG-004: the SSH hint suggests "run without --ssh or --key", which is only useful when the dev
  // forced SSH. Otherwise say why browser sign-in was not used.
  if (r && r.reason === 'no_matching_key' && NO_KEY_HINT[browser]) return { ...r, hint: NO_KEY_HINT[browser] };
  return r;
}

const ADD_KEY = 'add an Ed25519 or RSA SSH key from this machine to github.com/settings/keys and retry. ECDSA and hardware/FIDO (sk-) keys are not supported yet. On Windows use PowerShell or Windows Terminal if Git Bash cannot see a TTY.';
const WHY_SSH = {
  not_offered: 'Browser sign-in is not set up on your team\'s prompts server yet, so SSH was tried',
  config_unavailable: 'Could not get the prompts server\'s settings, so browser sign-in could not be checked and SSH was tried'
};
const NO_KEY_HINT = {
  not_offered: WHY_SSH.not_offered + ', and no SSH key on this machine matches your GitHub account. Ask whoever runs the server to set up browser sign-in, or ' + ADD_KEY,
  config_unavailable: WHY_SSH.config_unavailable + ', and no SSH key on this machine matches your GitHub account. Retry in a moment, or ' + ADD_KEY
};

function clientHeaders(env, token) {
  return {
    ...authHeaders(env, token),
    'X-AI-First-Version': require('../../package.json').version,
    'X-AI-First-Rules': require('./redact').RULES_V
  };
}

async function uploadDay(env, date, token, snap) {
  // `snap` is the consent snapshot (login + notice + accepted_at: one specific acceptance) the
  // caller bound this token to. A bare bearer token is never enough: without it, nothing is sent.
  const str = (v) => typeof v === 'string' && !!v;
  if (!snap || !str(snap.login) || !str(snap.notice_id) || !str(snap.accepted_at) || !str(token)) {
    return { ok: false, error: 'unbound' };
  }
  // The binding holds while the marker is still that same acceptance (a switch away and back is a
  // new one) and the saved token is this bearer, issued to the same login.
  const bound = () => {
    const a = outbox.readAccept(env);
    if (!a || !sameLogin(a.login, snap.login) || a.notice_id !== snap.notice_id || a.accepted_at !== snap.accepted_at) return false;
    const t = outbox.readJson(outbox.tokenFile(env));
    return !!t && t.token === token && sameLogin(t.login, snap.login);
  };
  // F41: send only records owned by the accepted login. Records of another or unknown owner are
  // moved to local quarantine (never sent, pruned with the rest); `_owner` itself is never sent.
  const me = snap.login.toLowerCase();
  const mine = (r) => String(r._owner || '').toLowerCase() === me;
  // Every change to the queue happens under the prompts lock, after re-checking the snapshot, so a
  // completed account switch (purge + new marker) is never undone by this run.
  const all = outbox.withLock(env, () => {
    if (!bound()) return null;
    const cur = outbox.readJsonl(outbox.dateFile(env, date));
    const foreign = cur.filter(r => !mine(r));
    if (foreign.length) {
      for (const r of foreign) outbox.appendQuarantine(env, date, r, 'owner_mismatch');
      outbox.writeJsonl(outbox.dateFile(env, date), cur.filter(mine));
    }
    return cur;
  });
  if (!all) return { ok: false, status: 0, error: 'account_changed' };
  // BUG-005: one copy per uid, the most recent (a re-read turn's copy saw more of the turn).
  const byUid = new Map();
  for (const r of all.filter(mine)) { byUid.delete(r.uid); byUid.set(r.uid, r); }
  const recs = [...byUid.values()].map(({ _owner, ...sendable }) => sendable);
  if (!recs.length) {
    outbox.withLock(env, () => { if (bound()) outbox.markSent(env, date, { empty: true }); });
    return { ok: true, empty: true };
  }
  const url = promptsUrl(env);
  const machine_id = share.machineId(env);
  const identity = metrics.readIdentity(env) || {};
  const chunks = [];
  let cur = [], bytes = 2;
  for (const rec of recs) {
    const sz = Buffer.byteLength(JSON.stringify(rec)) + 1;
    if (cur.length && (cur.length >= CHUNK_RECORDS || bytes + sz > CHUNK_BYTES)) {
      chunks.push(cur); cur = []; bytes = 2;
    }
    cur.push(rec); bytes += sz;
  }
  if (cur.length) chunks.push(cur);

  const st0 = outbox.readJson(outbox.statusFile(env)) || { sent: {} };
  const rejectState = { ...((st0.rejects && st0.rejects[date]) || {}) };
  const quarantineRows = []; // appended at commit time, under the lock

  const acceptedUids = new Set();
  const quarantined = [];
  const rejectedAcc = [];
  let inserted = 0;
  let transient = null;
  let partsAttempted = 0;

  for (let i = 0; i < chunks.length; i++) {
    // Consent must still be the snapshot's before every chunk: a switch or a new notice stops the
    // upload and keeps the rest of the records.
    if (!bound()) {
      transient = { status: 0, error: 'account_changed' };
      break;
    }
    const body = {
      pv: 1, date, part: i + 1, parts: chunks.length,
      // F41: the notice this dev accepted; the receiver refuses a missing or mismatched id.
      notice_id: snap.notice_id || null,
      records: chunks[i]
    };
    const r = await request('POST', `${url}/upload`, {
      ...clientHeaders(env, token),
      'Idempotency-Key': `${identity.github_login || ''}|${machine_id}|${date}|${i + 1}/${chunks.length}`,
      'X-AI-First-Prompt-Schema': '1'
    }, body);
    if (r.status === 413 && chunks[i].length > 1) {
      const mid = Math.ceil(chunks[i].length / 2);
      chunks.splice(i, 1, chunks[i].slice(0, mid), chunks[i].slice(mid));
      i--;
      continue;
    }
    // A notice mismatch is never success, whatever the status: keep the records for a later try.
    const refused = r.json && r.json.error === 'notice_mismatch';
    if (r.error || refused || (!(r.status >= 200 && r.status < 300) && r.status !== 409)) {
      transient = { status: r.status, error: r.error || (r.json && r.json.error) || `http ${r.status}` };
      break;
    }
    partsAttempted++;
    const rejectedN = Number(r.json && r.json.rejected) || 0;
    const rejectedRecords = (r.json && Array.isArray(r.json.rejected_records)) ? r.json.rejected_records : [];
    const rejectedUids = new Set();
    const reasonByUid = {};
    if (rejectedRecords.length) {
      if (rejectedN) {
        for (let k = 0; k < rejectedN; k++) prompts.bump('withheld', 'rejected');
      }
      for (const row of rejectedRecords) {
        const uid = row && row.uid;
        if (!uid) continue;
        rejectedUids.add(uid);
        reasonByUid[uid] = row.reason || 'rejected';
      }
    } else if (rejectedN > 0) {
      // A reject count with no per-uid list is an old or partial server shape.
      // Retry the part later; do not increment per-uid tries or quarantine.
      transient = { status: r.status || 200, error: 'rejected_unspecified' };
      break;
    }
    for (const rec of chunks[i]) {
      if (rejectedUids.has(rec.uid)) {
        const reason = reasonByUid[rec.uid] || (r.json && r.json.reasons && Object.keys(r.json.reasons)[0]) || 'rejected';
        const prev = rejectState[rec.uid] || { tries: 0 };
        const tries = (prev.tries || 0) + 1;
        rejectState[rec.uid] = { reason, tries, at: new Date().toISOString() };
        rejectedAcc.push({ uid: rec.uid, reason, tries });
        if (tries >= outbox.MAX_RECORD_RETRIES) {
          quarantineRows.push({ rec, reason });
          quarantined.push(rec.uid);
          delete rejectState[rec.uid];
        }
      } else {
        acceptedUids.add(rec.uid);
        if (rejectState[rec.uid]) delete rejectState[rec.uid];
      }
    }
    // A numeric answer is the truth, 0 included (all already stored); older servers send none.
    inserted += r.json && typeof r.json.inserted === 'number' ? r.json.inserted : [...chunks[i]].filter((rec) => acceptedUids.has(rec.uid)).length;
  }

  const remaining = recs.filter((rec) => !acceptedUids.has(rec.uid) && !quarantined.includes(rec.uid));
  // Commit under the lock against the current queue: remove only what was accepted or quarantined
  // (records captured during the upload stay), and write nothing if consent moved meanwhile.
  const drop = new Set([...acceptedUids, ...quarantined]);
  const committed = outbox.withLock(env, () => {
    if (!bound()) return false;
    for (const q of quarantineRows) outbox.appendQuarantine(env, date, q.rec, q.reason);
    const cur = outbox.readJsonl(outbox.dateFile(env, date));
    outbox.writeJsonl(outbox.dateFile(env, date), cur.filter(r => !drop.has(r.uid)));
    const st = outbox.readJson(outbox.statusFile(env)) || { sent: {} };
    st.rejects = st.rejects || {};
    st.rejects[date] = rejectState;
    outbox.writeJson(outbox.statusFile(env), st);
    if (transient) outbox.markFailed(env, date, { status: transient.status, error: transient.error, rejected_records: rejectedAcc, quarantined });
    else if (remaining.length) outbox.markFailed(env, date, { status: 200, error: 'records_rejected', rejected_records: rejectedAcc, quarantined, inserted });
    else outbox.markSent(env, date, { parts: chunks.length, records: recs.length, inserted, rejected: rejectedAcc.length, quarantined: quarantined.length });
    return true;
  });
  if (!committed && !transient) transient = { status: 0, error: 'account_changed' };

  if (transient) {
    return { ok: false, status: transient.status, error: transient.error, inserted, rejected: rejectedAcc.length, rejected_records: rejectedAcc, quarantined, remaining: remaining.length, records: recs.length, parts: chunks.length };
  }

  if (remaining.length) {
    // Retry leftovers later; accepted records are already gone so this day cannot stall other records.
    return {
      ok: true,
      retry_later: true,
      error: 'records_rejected',
      rejected: rejectedAcc.length,
      rejected_records: rejectedAcc,
      quarantined,
      inserted,
      remaining: remaining.length,
      records: recs.length,
      parts: chunks.length,
    };
  }

  return { ok: true, records: recs.length, parts: chunks.length, inserted, rejected: rejectedAcc.length, rejected_records: rejectedAcc, quarantined };
}

function refreshBackedOff(env, now = Date.now()) {
  const j = outbox.readJson(outbox.tokenFile(env)) || {};
  if (!j.last_refresh_try) return false;
  const t = Date.parse(j.last_refresh_try);
  return Number.isFinite(t) && now - t < 864e5;
}

function markRefreshTry(env, now = Date.now()) {
  const f = outbox.tokenFile(env);
  outbox.withLock(env, () => {
    const j = outbox.readJson(f) || {};
    j.last_refresh_try = new Date(now).toISOString();
    outbox.writeJson(f, j);
  });
}

function tokenNeedsRefresh(env, withinMs = 7 * 864e5, rec) {
  // `rec` lets a caller check the same token record it will send (one read, no split).
  const j = rec !== undefined ? rec : outbox.readJson(outbox.tokenFile(env));
  if (!j || !j.token) return 'missing';
  if (!j.expires_at) return 'expired';
  const exp = Date.parse(j.expires_at);
  if (Number.isNaN(exp)) return 'missing';
  if (exp <= Date.now()) return 'expired';
  if (exp <= Date.now() + withinMs) return 'soon';
  return false;
}

const sameLogin = (a, b) => typeof a === 'string' && typeof b === 'string' && !!a && a.toLowerCase() === b.toLowerCase();

// The unattended refresh signs as the account that accepted, never a stale token or cached identity.
function acceptedLogin(acc) {
  return acc && typeof acc.login === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(acc.login) ? acc.login : null;
}

async function afterCatchUpLocked(opts = {}) {
  const env = opts.env || process.env;
  // Prune first so stale files go even when collection is off or the token is unusable. Both prune
  // and the spill merge rewrite queue files, so they run under the prompts lock.
  outbox.withLock(env, () => { outbox.mergeSpill(env); outbox.prune(env, opts.now || new Date()); });
  if (metrics.userOff(env) || outbox.userPromptsOff(env)) return { skipped: 'off' };
  const acc = outbox.readAccept(env);
  if (!acc) return { skipped: 'not_accepted' };
  // Consent is per notice: a marker from an older notice never refreshes a token or uploads,
  // including prompts queued before the notice changed. The dev runs `prompts accept` again.
  if (acc.notice_id !== prompts.noticeId()) return { skipped: 'accept_notice_mismatch', reason: 'run ai-first prompts accept' };
  const cfg = await fetchConfig(env);
  if (!cfg.ok) return { skipped: 'config', reason: cfg.reason };
  if (cfg.config.enabled === false) return { skipped: 'server_disabled' };
  if (cfg.config.notice_id && cfg.config.notice_id !== prompts.noticeId()) return { skipped: 'notice_mismatch' };
  // F41: read the token record once and use its token and login together (no split read).
  const readTok = () => { const j = outbox.readJson(outbox.tokenFile(env)); return j && typeof j === 'object' ? j : {}; };
  let tokRec = readTok();
  let token = typeof tokRec.token === 'string' && tokRec.token ? tokRec.token : null;
  const need = tokenNeedsRefresh(env, undefined, tokRec);
  const nowMs = opts.now ? new Date(opts.now).getTime() : Date.now();
  // Refresh at most once a day. Never proactive-refresh a still-valid ('soon') token
  // on every catch-up, and never refresh after a kill-switch 403.
  // The unattended refresh signs without writing; its credential is published under the lock only
  // if the marker is still this run's (login + notice + accepted_at) and the token file still holds
  // the token this run started from. A completed accept for another account is never overwritten.
  const refresh = opts.refresh || ((login) => acceptFlow({ login, machineId: share.machineId(env), env, interactive: false, write: false }));
  const unchanged = (fromToken) => {
    const a = outbox.readAccept(env);
    if (!a || !sameLogin(a.login, acc.login) || a.notice_id !== acc.notice_id || a.accepted_at !== acc.accepted_at) return false;
    const cur = readTok();
    return (typeof cur.token === 'string' && cur.token ? cur.token : null) === fromToken;
  };
  const publish = (cred, fromToken) => outbox.withLock(env, () => {
    if (!unchanged(fromToken)) return false;
    if (!cred || typeof cred.token !== 'string' || !cred.token || !sameLogin(cred.login, acc.login)) return false;
    outbox.writeJson(outbox.tokenFile(env), cred);
    return true;
  });
  // The receiver keeps one token per login and machine and replaces it on every issue, so the
  // refresh asks for one only while holding the issue lock (never while an accept is issuing) and
  // only if nothing changed since this run started. Busy: skip this run (afterCatchUp -> 'busy').
  const issueRefresh = (login, fromToken) => outbox.withLockAsync(env, async () => {
    if (!unchanged(fromToken)) return { ok: false, changed: true };
    const r = await refresh(login);
    if (!r || !r.ok) return r || { ok: false };
    return publish(r.credential, fromToken) ? r : { ok: false, changed: true };
  }, { name: 'prompts-issue', waitMs: 0 });
  if (!token || need === 'missing' || need === 'expired') {
    if (refreshBackedOff(env, nowMs)) {
      return { skipped: token && need === 'expired' ? 'token_expired' : 'no_token', reason: 'run ai-first prompts accept' };
    }
    const login = acceptedLogin(acc);
    if (login) {
      markRefreshTry(env, nowMs);
      const refreshed = await issueRefresh(login, token);
      if (refreshed && refreshed.changed) return { skipped: 'account_changed', reason: 'the accepted account changed during refresh' };
      if (refreshed && refreshed.ok) {
        tokRec = refreshed.credential; token = tokRec.token;
      } else if (!token || need === 'expired' || need === 'missing') {
        return { skipped: 'token_expired', reason: 'run ai-first prompts accept' };
      }
    } else if (!token) return { skipped: 'no_token' };
  }
  if (!token) return { skipped: 'no_token' };
  // The token must belong to the accepted account. A mismatch means an account switch did not
  // finish (token written, marker not yet): upload nothing until `prompts accept` completes.
  if (!sameLogin(tokRec.login, acc.login)) {
    return { skipped: 'account_mismatch', reason: 'run ai-first prompts accept' };
  }
  // One consent snapshot for the whole run; uploadDay re-checks it under the lock before every
  // chunk and before every commit.
  const snap = { login: acc.login, notice_id: acc.notice_id, accepted_at: acc.accepted_at };
  const now = nowMs;
  const dates = outbox.pendingDates(env, metrics.localDate(opts.now || new Date()), now);
  const results = [];
  for (const d of dates) {
    let r = await uploadDay(env, d, token, snap);
    if (!r.ok && r.status === 401 && !refreshBackedOff(env, nowMs)) {
      const login = acceptedLogin(acc);
      if (login) {
        markRefreshTry(env, nowMs);
        const refreshed = await issueRefresh(login, token);
        // Retry only with a token for the same accepted account, published under the lock.
        if (refreshed && refreshed.ok) {
          token = refreshed.credential.token;
          r = await uploadDay(env, d, token, snap);
        }
      }
    }
    results.push({ date: d, ...r });
    // uploadDay already recorded the failure (with its detail); do not count it twice.
    if (!r.ok) break;
  }
  return { dates, results, config: { enabled: cfg.config.enabled } };
}

// A busy prompts lock (another accept or catch-up committing) skips this run; nothing is lost.
async function afterCatchUp(opts = {}) {
  try { return await afterCatchUpLocked(opts); } catch (e) {
    if (e && e.message === 'prompts_lock_busy') return { skipped: 'busy' };
    throw e;
  }
}

async function me(env = process.env) {
  const url = promptsUrl(env);
  const token = savedToken(env);
  if (!token) return { ok: false, reason: 'no_token' };
  const r = await request('GET', `${url}/me`, clientHeaders(env, token));
  if (r.error || r.status !== 200) return { ok: false, reason: r.error || (r.json && r.json.error) || `http ${r.status}` };
  return { ok: true, data: r.json };
}

async function purgeRemote(env = process.env, { confirm } = {}) {
  const url = promptsUrl(env);
  const token = savedToken(env);
  if (!token) return { ok: false, reason: 'no_token' };
  const r = await request('POST', `${url}/delete`, clientHeaders(env, token), { confirm: !!confirm });
  if (r.error || !(r.status >= 200 && r.status < 300)) return { ok: false, reason: r.error || (r.json && r.json.error) || `http ${r.status}` };
  return { ok: true, data: r.json };
}

async function undoRemote(env = process.env) {
  const url = promptsUrl(env);
  const token = savedToken(env);
  if (!token) return { ok: false, reason: 'no_token' };
  const r = await request('POST', `${url}/undo`, clientHeaders(env, token), { confirm: true });
  if (r.error || !(r.status >= 200 && r.status < 300)) return { ok: false, reason: r.error || (r.json && r.json.error) || `http ${r.status}` };
  return { ok: true, data: r.json };
}

module.exports = {
  promptsUrl, fetchConfig, acceptFlow, acceptInteractive, deviceFlow, githubUrl, afterCatchUp, uploadDay, me, purgeRemote, undoRemote,
  listLocalPubKeys, pickKey, signChallenge, fetchGithubKeys, savedToken, request, authHeaders,
  bindPayload, sshKeygenBin, sshKeygenCandidates, supportsYSign, resetSshKeygenCache, clientHeaders, tokenNeedsRefresh, refreshBackedOff, markRefreshTry
};
