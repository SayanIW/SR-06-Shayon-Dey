'use strict';

/**
 * Shared prompt-record field schema used by the plugin (capture/upload)
 * and the Edge Function (rejectRecord). Keep this file free of Node-only APIs
 * so Deno can load it the same way as redact-core.js.
 */

const SCHEMA_V = 1;
// Capture allowlist. Edit this array when the org list changes, keep both
// copies of this file identical, and keep prompt_config.orgs equal to it.
const ALLOWED_ORGS = [
  'Nature-Technologies',
  'BlinkerGit',
  'InworkGlobal',
  'Mudd-Advertising-Mobile-Service-App',
  'Mudd-Advertising-Data-Services',
  'Mudd-Adertising-LMS',
  'StockSource-AI',
];
const MAX_TEXT = 4000;
const MAX_OUTCOME_JSON = 2000;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENTS = ['claude', 'codex', 'grok', 'opencode'];
const KINDS = ['typed', 'slash_command', 'resume_typed'];

const OUTCOME_NUM = [
  'dur_s', 'tool_calls', 'tool_failures', 'denials', 'subagents',
  'files_touched', 'lines_added', 'lines_removed',
  'test_runs', 'test_pass', 'first_pass',
  'tok_in', 'tok_out', 'asst_chars',
];
const OUTCOME_BOOL = ['commit', 'interrupted', 'compacted', 'plan_exit', 'asked_back'];
const OUTCOME_KEYS = new Set([...OUTCOME_NUM, ...OUTCOME_BOOL, 'usd']);

function orgOnList(org, list) {
  if (!Array.isArray(list) || !list.length) return false;
  if (list.includes('*')) return true;
  const needle = String(org || '').toLowerCase();
  return list.some((o) => String(o).toLowerCase() === needle);
}

function emptyOutcome() {
  return {
    dur_s: 0, tool_calls: 0, tool_failures: 0, denials: 0, subagents: 0,
    files_touched: 0, lines_added: 0, lines_removed: 0,
    test_runs: 0, test_pass: 0, first_pass: 0,
    commit: false, interrupted: false, compacted: false, plan_exit: false,
    tok_in: 0, tok_out: 0, usd: null, asst_chars: 0, asked_back: false,
  };
}

function validateEffort(effort) {
  if (effort == null || effort === '') return null;
  if (typeof effort !== 'string' || effort.length > 16) return 'effort';
  if (!EFFORTS.includes(effort)) return 'effort';
  return null;
}

function validateOutcome(outcome) {
  if (outcome == null) return null;
  if (typeof outcome !== 'object' || Array.isArray(outcome)) return 'outcome';
  let json;
  try { json = JSON.stringify(outcome); } catch { return 'outcome'; }
  if (json.length > MAX_OUTCOME_JSON) return 'outcome';
  for (const [k, v] of Object.entries(outcome)) {
    if (!OUTCOME_KEYS.has(k)) return 'outcome';
    if (v == null) continue;
    if (k === 'usd') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 'outcome';
      continue;
    }
    if (OUTCOME_BOOL.includes(k)) {
      if (typeof v !== 'boolean') return 'outcome';
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e12) return 'outcome';
  }
  return null;
}

const REPO_PAIR_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;

// Owner or name that is only dots (`InworkGlobal/..`, `./.`) is not a repo.
function validRepoLabel(s) {
  if (typeof s !== 'string' || !REPO_PAIR_RE.test(s)) return false;
  const i = s.indexOf('/');
  const owner = s.slice(0, i);
  const name = s.slice(i + 1);
  if (/^\.+$/.test(owner) || /^\.+$/.test(name)) return false;
  return true;
}

// Prefix / known-format secrets only (gitleaks-style provider prefixes and
// well-known key shapes). No entropy and no keyword-assignment rules: ordinary
// names like MarketPulseBackend, k8s-config, or s3-uploader must pass.
const LABEL_SECRET_RES = [
  /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/,
  /\b(?:sk_live|sk_test|rk_live|rk_test|whsec)_[A-Za-z0-9]{8,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/,
  /\bxoxe(?:\.xoxp)?-[A-Za-z0-9-]{8,}/,
  /\bxapp-[A-Za-z0-9-]+/,
  /\bsk-ant-[A-Za-z0-9_-]{8,}\b/,
  /\bsk-or-v1-[A-Za-z0-9_-]{8,}\b/,
  /\bsk-proj-[A-Za-z0-9_-]{8,}\b/,
  /\b(?:xai-|npm_|hf_)[A-Za-z0-9_-]{16,}\b/,
  /\bAIza[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:glpat|gldt|glrt|glptt|gloas|glft|glimt|glagent|glcbt|glffct|glsoat)-[A-Za-z0-9_-]+/,
  /\bGR1348941[A-Za-z0-9_-]+/,
  /\b(?:shpat|shpca|shppa|shpss)_[A-Za-z0-9]+/,
  /\bsb_secret_[A-Za-z0-9_-]+/,
  /\bSG\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:lin_api_|ops_eyJ|AGE-SECRET-KEY-1|CLOJARS_|duffel_|dt0c01|fio-u-)/,
  /\bFLW(?:SECK|PUBK)_TEST-/,
  /\bpypi-AgEIcHlwaS5vcmc/,
  /\bABSK[A-Za-z0-9+/]{40,}/,
  /\bLTAI[a-z0-9]{20}\b/,
  /\bAKCp[A-Za-z0-9]{20,}/,
  /-----BEGIN [A-Z0-9 ]{3,60}PRIVATE/,
];

function labelHasKnownSecret(s) {
  if (typeof s !== 'string' || !s) return false;
  for (const re of LABEL_SECRET_RES) {
    re.lastIndex = 0;
    if (re.test(s)) return true;
  }
  return false;
}

/**
 * Field-level checks shared by the server reject path.
 * Returns a short reason or null. Does not inspect prompt text for secrets.
 */
function validateRecordFields(rec, now = Date.now()) {
  if (!rec || typeof rec !== 'object') return 'schema';
  const need = ['pv', 'uid', 'session', 'ts', 'date', 'agent', 'repo', 'text', 'chars_orig', 'chars_kept', 'rules_v'];
  for (const k of need) if (rec[k] == null) return `missing_${k}`;
  if (rec.pv !== SCHEMA_V) return 'pv';
  if (typeof rec.uid !== 'string' || !/^p_[0-9a-f]{16}$/.test(rec.uid)) return 'uid';
  if (typeof rec.session !== 'string' || !/^s_[0-9a-f]{16}$/.test(rec.session)) return 'session';
  if (typeof rec.text !== 'string' || rec.text.length > MAX_TEXT + 80) return 'text';
  if (!AGENTS.includes(String(rec.agent))) return 'agent';
  if (typeof rec.repo !== 'string' || !validRepoLabel(rec.repo)) return 'repo';
  if (typeof rec.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rec.date)) return 'date';
  if (typeof rec.ts !== 'string') return 'ts';
  const ts = Date.parse(rec.ts);
  if (Number.isNaN(ts) || ts < now - 8 * 864e5 || ts > now + 3600e3) return 'ts';
  if (rec.seq != null && (typeof rec.seq !== 'number' || rec.seq < 1 || rec.seq > 10000)) return 'seq';
  if (rec.images != null && (typeof rec.images !== 'number' || rec.images < 0 || rec.images > 100)) return 'images';
  if (typeof rec.chars_orig !== 'number' || rec.chars_orig < 0 || rec.chars_orig > 200 * 1024) return 'chars';
  if (typeof rec.chars_kept !== 'number' || rec.chars_kept < 0 || rec.chars_kept > 20000) return 'chars_kept';
  if (rec.file_refs != null && (typeof rec.file_refs !== 'number' || rec.file_refs < 0 || rec.file_refs > 10000)) return 'file_refs';
  if (rec.host != null && (typeof rec.host !== 'string' || rec.host.length > 32)) return 'host';
  if (rec.model != null && (typeof rec.model !== 'string' || rec.model.length > 80)) return 'model';
  const effortWhy = validateEffort(rec.effort);
  if (effortWhy) return effortWhy;
  if (rec.permission_mode != null && (typeof rec.permission_mode !== 'string' || rec.permission_mode.length > 32)) return 'permission_mode';
  if (rec.kind != null && (typeof rec.kind !== 'string' || rec.kind.length > 32)) return 'kind';
  if (rec.lang != null && (typeof rec.lang !== 'string' || rec.lang.length > 16)) return 'lang';
  const outcomeWhy = validateOutcome(rec.outcome);
  if (outcomeWhy) return outcomeWhy;
  if (rec.redactions != null && String(typeof rec.redactions === 'string' ? rec.redactions : JSON.stringify(rec.redactions)).length > 2000) return 'redactions';
  if (rec.pastes != null && String(typeof rec.pastes === 'string' ? rec.pastes : JSON.stringify(rec.pastes)).length > 2000) return 'pastes';
  if (typeof rec.rules_v !== 'string' || rec.rules_v.length > 16) return 'rules_v';
  return null;
}

const PromptSchema = {
  SCHEMA_V,
  ALLOWED_ORGS,
  orgOnList,
  REPO_PAIR_RE,
  validRepoLabel,
  labelHasKnownSecret,
  MAX_TEXT,
  MAX_OUTCOME_JSON,
  EFFORTS,
  AGENTS,
  KINDS,
  OUTCOME_KEYS,
  emptyOutcome,
  validateEffort,
  validateOutcome,
  validateRecordFields,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PromptSchema;
} else {
  globalThis.PromptSchema = PromptSchema;
}
