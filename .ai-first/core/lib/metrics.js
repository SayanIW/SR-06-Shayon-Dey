'use strict';
// Local per-dev usage metrics (issue #37, Phase 1: event capture).
// Events record what transcripts cannot: kit presence, kit outcomes, session
// boundaries, Codex interrupts. Local only: no network, no identity in events
// (the rollup stamps `dev`), no prompt/command/path text ever.
// Everything here fails silent: metrics must never block or slow a hook.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EFFORTS } = require('./prompt-schema');

const SCHEMA_VERSION = 1;
const EVENTS = ['session_start', 'kit_check', 'session_end', 'interrupt', 'gate', 'ritual'];
const GATE_KINDS = ['ready', 'signoff', 'kickback'];
const GATE_ID = /^HG-\d{1,2}$/;
const AGENTS = ['claude', 'codex', 'opencode', 'cursor', 'grok', 'git', 'unknown'];
const OUTCOMES = ['allow', 'warn', 'block', 'failopen'];
const RULES = ['secrets', 'git', 'trace', 'tdd', 'session_close'];
const MAX_STR = 128;

// Field whitelist: anything else is dropped, so prompt/command/path text can
// never reach disk even if a caller passes the raw hook payload.
const FIELDS = {
  v: 'number', ts: 'string', agent: 'string', session_id: 'string', prompt_id: 'string',
  turn_id: 'string', subagent: 'boolean', synthetic: 'boolean', repo: 'string', branch_h: 'string',
  event: 'string', model: 'string', effort: 'string', tool: 'string', rule: 'string',
  outcome: 'string', exit_code: 'number', source: 'string', reason: 'string',
  permission_mode: 'string', plugin_version: 'string', gate: 'string'
};

function falsy(v) { return /^(0|off|false|no)$/i.test(String(v == null ? '' : v).trim()); }

// Repo-level switch only (.ai-first/config.json "metrics").
function configEnabled(config) {
  if (!config) return false;                    // only boarded repos produce kit events
  return !falsy(config.metrics === undefined ? 'on' : config.metrics);
}
// Dev-level switch: AI_FIRST_METRICS=0, or `ai-first metrics off` (a marker file
// beside metrics/, so `metrics purge` keeps it).
function userOff(env = process.env) {
  if (env && env.AI_FIRST_METRICS !== undefined && falsy(env.AI_FIRST_METRICS)) return true;
  try { return fs.existsSync(offFile(env)); } catch { return false; }
}
function enabled(config, env = process.env) {
  return configEnabled(config) && !userOff(env);
}

function baseDir(env = process.env) {
  return (env && env.AI_FIRST_HOME) || path.join(os.homedir(), '.ai-first');
}
function offFile(env = process.env) { return path.join(baseDir(env), 'metrics.off'); }
function metricsDir(env = process.env) { return path.join(baseDir(env), 'metrics'); }
function setUserSwitch(on, env = process.env) {
  if (on) { fs.rmSync(offFile(env), { force: true }); return; }
  fs.mkdirSync(baseDir(env), { recursive: true });
  fs.writeFileSync(offFile(env), 'metrics off (ai-first metrics on to resume)\n');
}
// `ai-first metrics purge`: events, dailies, state, markers and identity. Keeps the off switch.
function purge(env = process.env) {
  const gone = [];
  for (const p of [metricsDir(env), identityFile(env), path.join(baseDir(env), 'prompt-token.json'), path.join(baseDir(env), 'prompt-salt.json')]) {
    if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); gone.push(p); }
  }
  return gone;
}
function eventsDir(env) { return path.join(baseDir(env), 'metrics', 'events'); }

function pad(n) { return String(n).padStart(2, '0'); }
// Local calendar date of the dev's machine (the day bucket), not UTC.
function localDate(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

// Resolve the git dir for a worktree root: `.git` may be a file (`gitdir: ...`).
function gitDir(root) {
  const dotgit = path.join(root, '.git');
  try {
    const st = fs.statSync(dotgit);
    if (st.isDirectory()) return dotgit;
    const m = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    if (m) return path.resolve(root, m[1].trim());
  } catch { /* fall through */ }
  return null;
}
function commonDir(gd) {
  try { return path.resolve(gd, fs.readFileSync(path.join(gd, 'commondir'), 'utf8').trim()); } catch { return gd; }
}

// Parse a remote URL or host-aware label, keeping the host. Used by prompts to
// decide whether a repo can stay as plaintext owner/name (github.com only).
function looksLikeHost(seg) {
  return typeof seg === 'string' && /^[A-Za-z0-9.-]+\.[A-Za-z0-9.-]+$/.test(seg);
}
function parseRemote(url) {
  if (!url) return null;
  const raw = String(url).trim();
  if (!raw) return null;
  let u = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  let host = null;
  if (/^file:\/\//i.test(u)) {
    u = u.replace(/^file:\/\/(?:localhost)?/i, '');
  } else {
    const scheme = /^[a-z+]+:\/\/(?:[^@/?#]+@)?([^/:?#]+)(?::\d+)?(?:\/(.*))?$/i.exec(u);
    if (scheme) {
      host = scheme[1].toLowerCase();
      u = scheme[2] || '';
    } else {
      const scp = /^[^@/:]+@([^:/]+):(.*)$/.exec(u);
      if (scp) {
        host = scp[1].toLowerCase();
        u = scp[2];
      }
    }
  }
  u = u.replace(/\.git$/i, '').replace(/\/+$/, '');
  const parts = u.split('/').filter(Boolean);
  if (!host && parts[0] && looksLikeHost(parts[0])) host = parts.shift().toLowerCase();
  if (host && host.startsWith('www.')) host = host.slice(4);
  const name = parts.length ? parts[parts.length - 1] : null;
  const owner = parts.length >= 2 ? parts[parts.length - 2] : null;
  return { host, owner, name, parts };
}

// org/repo from a remote URL (https, ssh, scp-like, Windows/local paths).
// Metrics still key on owner/name; the host is available via parseRemote.
function normalizeRemote(url) {
  const p = parseRemote(url);
  if (!p) return null;
  if (p.owner && p.name) return `${p.owner}/${p.name}`;
  return p.name || null;
}

// Host-aware source string for prompt collection. github.com/owner/name stays
// plaintext after repoField; every other host or a local path is hashed there.
function repoSourceFromUrl(url) {
  const p = parseRemote(url);
  if (!p) return String(url || '').trim() || null;
  if (p.host && p.owner && p.name) return `${p.host}/${p.owner}/${p.name}`;
  if (p.host && p.parts.length) return `${p.host}/${p.parts.join('/')}`;
  return String(url).trim();
}

function originUrl(root) {
  if (!root) return null;
  try {
    const gd = gitDir(root);
    if (gd) {
      const cfg = fs.readFileSync(path.join(commonDir(gd), 'config'), 'utf8');
      const m = /\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m.exec(cfg);
      if (m) return m[1].trim();
    }
  } catch { /* fall through */ }
  return null;
}

// Repo id without spawning git: read the origin URL from .git/config.
// Metrics keep owner/name (or the folder name when there is no remote).
function repoId(root) {
  if (!root) return null;
  const id = normalizeRemote(originUrl(root));
  if (id) return id;
  return path.basename(path.resolve(root)) || null;
}

// Prompt-collection input: host/owner/name when a remote exists, else the folder name.
function repoSource(root) {
  if (!root) return null;
  const url = originUrl(root);
  if (url) {
    const src = repoSourceFromUrl(url);
    if (src) return src;
  }
  return path.basename(path.resolve(root)) || null;
}

function shortHash(s) { return 'sha256:' + crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8); }

function branchHash(root) {
  try {
    const head = fs.readFileSync(path.join(gitDir(root), 'HEAD'), 'utf8').trim();
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return m ? shortHash(m[1]) : null;
  } catch { return null; }
}

// Which agent ran the hook. Shared subcommands (session-start) are told apart by
// the transcript location, then by Claude's plugin env var.
function detectAgent(cmd, input, env = process.env) {
  if (/^opencode-/.test(cmd) || input && input.agent === 'opencode') return 'opencode';
  // Grok's hook runner sets GROK_HOOK_EVENT on every hook, and also sets CLAUDE_PLUGIN_ROOT
  // (and runs Claude plugins' hooks): check it before any Claude signal.
  if (/^grok-/.test(cmd)) return 'grok';
  if (['commit-msg', 'pre-commit', 'pre-push'].includes(cmd)) return 'git';
  if (env && env.GROK_HOOK_EVENT) return 'grok';
  if (/^claude-/.test(cmd)) return 'claude';
  if (/^codex-/.test(cmd)) return 'codex';
  if (/^cursor-/.test(cmd)) return 'cursor';
  const tp = input && typeof input.transcript_path === 'string' ? input.transcript_path.replace(/\\/g, '/') : '';
  if (/\/\.codex\//.test(tp)) return 'codex';
  if (/\/\.claude\//.test(tp)) return 'claude';
  if (env && env.CLAUDE_PLUGIN_ROOT) return 'claude';
  if (input && (input.turn_id || input.model)) return 'codex';
  return 'unknown';
}

function normEffort(e) {
  const lvl = e && typeof e === 'object' ? e.level : e;
  return EFFORTS.includes(lvl) ? lvl : null;
}

// Hook payload fields that are safe to keep (ids, enums, model slug). Never text.
function fromPayload(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {
    session_id: input.session_id, prompt_id: input.prompt_id || input.promptId, turn_id: input.turn_id,
    model: input.model || input.modelId, effort: normEffort(input.effort), permission_mode: input.permission_mode,
    tool: input.tool_name
  };
  if (input.agent_id || input.subagentType) out.subagent = true;
  return out;
}

// Codex fires the same hooks for its own internal sessions (transcript_path null).
// Claude always sends a path; Cursor sends null when transcripts are disabled, and Grok's
// transcript path is optional, so both are exempt.
function isInternalSession(agent, input) {
  return agent !== 'git' && agent !== 'cursor' && agent !== 'grok' && !!input && Object.prototype.hasOwnProperty.call(input, 'transcript_path') && input.transcript_path === null;
}

function sanitize(fields) {
  const out = {};
  for (const [k, type] of Object.entries(FIELDS)) {
    const v = fields[k];
    if (v === undefined || v === null || typeof v !== type) continue;
    out[k] = type === 'string' ? v.slice(0, MAX_STR) : v;
  }
  if (!EVENTS.includes(out.event)) return null;
  if (out.agent && !AGENTS.includes(out.agent)) out.agent = 'unknown';
  if (out.outcome && !OUTCOMES.includes(out.outcome)) delete out.outcome;
  if (out.rule && !RULES.includes(out.rule)) delete out.rule;
  if (out.gate && !GATE_ID.test(out.gate)) delete out.gate;
  if (out.event === 'gate' && !GATE_KINDS.includes(out.reason)) return null;
  if (out.event === 'ritual' && out.reason !== 'session_close') return null;
  return out;
}

function buildEvent(fields, now = new Date()) {
  return sanitize({ ...fields, v: SCHEMA_VERSION, ts: now.toISOString() });
}

// Append one event line. Returns true when written. Never throws.
function emit(fields, { config, env = process.env, now = new Date(), root } = {}) {
  try {
    if (!enabled(config, env)) return false;
    const extra = root ? { repo: repoId(root), branch_h: branchHash(root) } : {};
    if (env && env.AI_FIRST_SYNTHETIC === '1') extra.synthetic = true;
    const evt = buildEvent({ ...extra, ...fields }, now);
    if (!evt) return false;
    const dir = eventsDir(env);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${localDate(now)}.jsonl`), JSON.stringify(evt) + '\n');
    return true;
  } catch { return false; }
}

// --- identity (installer / CLI / rollup only; never inside a hook) ----------
function defaultRun(cmd, args, cwd) {
  const r = require('child_process').spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 5000, windowsHide: true, shell: process.platform === 'win32' });
  return r.status === 0 ? String(r.stdout || '').trim() : '';
}

function resolveIdentity({ run = defaultRun, cwd = process.cwd(), now = new Date(), user = () => os.userInfo().username } = {}) {
  const safe = (fn) => { try { return fn() || ''; } catch { return ''; } };
  const login = safe(() => run('gh', ['api', 'user', '--jq', '.login'], cwd));
  const email = safe(() => run('git', ['config', 'user.email'], cwd));
  const name = safe(() => run('git', ['config', 'user.name'], cwd));
  const osUser = login || email || name ? '' : safe(user);
  const source = login ? 'gh' : (email || name) ? 'git' : osUser ? 'os' : 'unknown';
  return {
    github_login: login || null, git_email: email || null,
    name: name || osUser || null, source, resolved_at: now.toISOString()
  };
}

function identityFile(env) { return path.join(baseDir(env), 'identity.json'); }

function writeIdentity(identity, env = process.env) {
  try {
    fs.mkdirSync(baseDir(env), { recursive: true });
    fs.writeFileSync(identityFile(env), JSON.stringify(identity, null, 2) + '\n');
    return true;
  } catch { return false; }
}

function readIdentity(env = process.env) {
  try { return JSON.parse(fs.readFileSync(identityFile(env), 'utf8')); } catch { return null; }
}

const DISCLOSURE = [
  'Usage metrics: ON. Events and rollups stay on this machine; a small daily summary is shared with your team.',
  '  Each event in ~/.ai-first/metrics/events/ may hold: event type, agent, model, effort, permission mode,',
  '  tool name, session / prompt / turn ids, subagent flag, kit rule, outcome and exit code, session start source',
  '  and end reason, repo (org/repo), hashed branch, plugin version, synthetic flag (installer self-test),',
  '  and gate id (HG-n) for gate ready/signoff/kickback and session-close ritual events logged by the kit skills.',
  '  Daily rollups (metrics/daily/) add token counts, models and estimated USD, read from your local Claude/Codex session files and `grok usage` reports.',
  '  Never collected: response text, commands, file contents beyond short snippets, secrets. Prompts: only if you run ai-first prompts accept (see ai-first prompts status).',
  '  Identity (GitHub login, git email and name, else OS user) is cached in ~/.ai-first/identity.json.',
  '  Daily rollups also count your own commits and reverts per kit repo (from git log; no messages stored),',
  '  test runs and first-pass rate, active minutes and prompts before the first commit (commands matched in memory,',
  '  never stored), and how many Claude/Codex/Grok sessions ran without the kit (counts only, no content).',
  '  Team share: once per finished day, a summary of that day\'s rollup (counts, tokens, USD, kit rule hits, gates,',
  '  per org/repo and model, your GitHub login, a random machine id, kit versions) is POSTed over HTTPS to the',
  '  team endpoint (ai.natureglobal.in), once you have a share token. No event lines, no session ids, no branch, no email or name.',
  '  It also holds the day totals for this machine (active minutes, summed session minutes, peak parallel sessions, distinct',
  '  commits) and one-way commit ids (a short hash of author email, time and subject, not the SHA): anyone who can read the',
  '  repo can match an id to its commit, so the team can count your commits once across machines.',
  '  Share token: automatic. When a day includes a Nature-Technologies repo, the kit checks with your own gh login',
  '  (gh api, on this machine) that you are an active Nature-Technologies member, then makes a random secret, keeps it',
  '  in ~/.ai-first/share.json and registers only its SHA-256 hash with your GitHub login and the machine id. Your GitHub',
  '  token never leaves this machine and is never read by the kit. Uploads use that secret. Fallback: share setup --token.',
  '  You cannot opt out of the upload while metrics are on; turning metrics off stops it. See exactly what is sent: ai-first metrics share --dry-run.',
  '  See it: ai-first stats. Opt out: ai-first metrics off (all repos), "metrics": "off" in .ai-first/config.json,',
  '  or AI_FIRST_METRICS=0. Delete it all: ai-first metrics purge.'
];

function disclosedFile(env = process.env) { return path.join(baseDir(env), 'metrics', '.disclosed'); }
// The marker holds a hash of the disclosure text: when the text changes (0.5.0 added
// token counts and USD), devs see it once more. Pre-0.5.0 markers hold a timestamp.
function disclosureId() { return 'v:' + crypto.createHash('sha256').update(DISCLOSURE.join('\n')).digest('hex').slice(0, 12); }
function isDisclosed(env = process.env) {
  try { return fs.readFileSync(disclosedFile(env), 'utf8').trim() === disclosureId(); } catch (e) { return !(e && e.code === 'ENOENT'); }
}
function markDisclosed(env = process.env) {
  try { fs.mkdirSync(path.dirname(disclosedFile(env)), { recursive: true }); fs.writeFileSync(disclosedFile(env), disclosureId() + '\n'); return true; }
  catch { return false; }
}

module.exports = {
  SCHEMA_VERSION, FIELDS, EVENTS, GATE_KINDS, GATE_ID, AGENTS, OUTCOMES, RULES, EFFORTS, DISCLOSURE,
  enabled, configEnabled, userOff, offFile, metricsDir, setUserSwitch, purge, baseDir, eventsDir, localDate, parseRemote, normalizeRemote, repoSourceFromUrl, repoSource, originUrl, repoId, branchHash, shortHash,
  detectAgent, normEffort, fromPayload, isInternalSession, sanitize, buildEvent, emit,
  resolveIdentity, writeIdentity, readIdentity, identityFile, isDisclosed, markDisclosed, disclosedFile, disclosureId
};
