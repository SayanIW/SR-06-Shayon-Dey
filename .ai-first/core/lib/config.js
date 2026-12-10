'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  tier: 'full',
  brownfield: false,
  srcGlobs: ['src/**', 'lib/**', 'app/**'],
  testGlobs: ['test/**', 'tests/**', '**/*.test.*', '**/*.spec.*'],
  matrixPath: 'docs/stage0/Traceability_Matrix.csv',
  idPattern: '\\b(?:F-?\\d+|T-?\\d+|BUG-\\d+)\\b',
  enforcement: {},
  metrics: 'on',         // local usage metrics (issue #37); "off" or AI_FIRST_METRICS=0 opts out
  // Shell commands that count as a test run for the first-pass metric (matched in memory, never stored).
  testCommandPattern: String.raw`(?:^|[\s;&|(])(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|npx\s+(?:jest|vitest)\b|(?:python3?\s+-m\s+)?pytest\b|go\s+test\b|dotnet\s+test\b|cargo\s+test\b|jest\b|vitest\b|mvn\b[^;&|]*\stest\b|(?:\.\/)?gradlew?\b[^;&|]*\stest\b|node\s+--test\b)`
};

// What board() writes to .ai-first/config.json. Settings the installer owns are always
// written; any other key is written only when it differs from the current default, so a
// later kit can change a default without every boarded repo keeping a frozen copy.
// Values equal to the current default (frozen by kits before 0.7.1) are dropped on
// re-board: loadConfig fills them back in, so behaviour is unchanged. Keys we do not
// know are the user's and are kept as-is.
// PAST_DEFAULTS: when a default changes, list the old value here so repos that only
// carry the old frozen default move to the new one (none yet).
const PAST_DEFAULTS = {};
const ALWAYS = ['version', 'tier', 'brownfield', 'lean', 'gitignoreRuntime', 'noAgentsMd', 'orgPrompt', 'chainHooksPath'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function sparseConfig(full) {
  const out = {};
  for (const [k, v] of Object.entries(full)) {
    if (v === undefined) continue;
    if (ALWAYS.includes(k) || !(k in DEFAULTS)) { out[k] = v; continue; }
    if (same(v, DEFAULTS[k]) || (PAST_DEFAULTS[k] || []).some(p => same(v, p))) continue;
    out[k] = v;
  }
  return out;
}

// Team share endpoint (#37 Phase 5, decision 9): the org's receiver (n8n webhook) that
// takes one share/<date>.json per finished day. Machine-wide, not a repo setting, so a
// repo's config.json cannot redirect uploads.
// The org's HTTPS endpoint (n8n workflow "ai-first metrics share"). Empty = no upload.
// The only endpoint source (no per-machine override). AI_FIRST_SHARE_URL is for tests only and is
// honoured only for a loopback (localhost / 127.0.0.1 / [::1]) receiver.
const SHARE_URL = 'https://ai.natureglobal.in/webhook/ai-first/metrics';
// Token auto-registration (n8n workflow "ai-first metrics register"): after a local gh org
// membership check, the plugin POSTs {login, machine_id, plugin_version, secret_hash} for a
// secret it generated itself. No GitHub token is ever sent. Same override rules as SHARE_URL
// (AI_FIRST_REGISTER_URL, loopback only, tests).
const REGISTER_URL = 'https://ai.natureglobal.in/webhook/ai-first/register';

// Prompt collection receiver (DEC-007): a Supabase Edge Function, not n8n.
// Public (publishable) key only — it is not a secret. Machine-wide, no per-repo override.
// AI_FIRST_PROMPTS_URL is for tests and is honoured only for a loopback receiver (same rule as SHARE_URL).
const PROMPTS_URL = 'https://kgisschaspnesvymvmmx.supabase.co/functions/v1/prompts';
const PROMPTS_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtnaXNzY2hhc3BuZXN2eW12bW14Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDAwNTgsImV4cCI6MjExMTcxNjA1OH0.KzGAIr_twrtTwQUK-eD-flpWiOGAorzB3aOp0-mF6kY';
const SSH_NAMESPACE = 'ai-first-prompts';

function findRepoRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function loadConfig(cwd) {
  const root = findRepoRoot(cwd || process.cwd());
  if (!root) return { root: null, config: null };
  const file = path.join(root, '.ai-first', 'config.json');
  if (!fs.existsSync(file)) return { root, config: null };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { root, config: { ...DEFAULTS, ...raw, enforcement: { ...(raw.enforcement || {}) } } };
  } catch (err) {
    return { root, config: null, error: `unreadable .ai-first/config.json: ${err.message}` };
  }
}

const TIER_DEFAULTS = {
  full: { commitMsg: 'block', trace: 'block' },
  lite: { commitMsg: 'warn', trace: 'warn' },
  maintenance: { commitMsg: 'block', trace: 'off' }
};

function level(config, rule) {
  if (!config) return 'off';
  if (config.enforcement && config.enforcement[rule]) return config.enforcement[rule];
  const tier = TIER_DEFAULTS[config.tier] || TIER_DEFAULTS.full;
  return tier[rule] || 'off';
}

module.exports = { SHARE_URL, REGISTER_URL, PROMPTS_URL, PROMPTS_ANON_KEY, SSH_NAMESPACE, sparseConfig, PAST_DEFAULTS, DEFAULTS, findRepoRoot, loadConfig, level };
