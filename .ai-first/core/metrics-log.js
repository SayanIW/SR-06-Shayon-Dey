#!/usr/bin/env node
'use strict';
require('./lib/nodecheck').failOpenOnOldNode({ quiet: true });   // old Node: silent no-op
// Gate and ritual events for local metrics (issue #37, Phase 4). Lives in core/ so every
// boarded repo has it at .ai-first/core/metrics-log.js: the gate-check, kickback and
// session-close skills run it with plain `node` (no npx, no network).
//   node .ai-first/core/metrics-log.js gate ready|signoff|kickback [--gate HG-n]
//   node .ai-first/core/metrics-log.js session-close
// Kit repos only; a silent no-op elsewhere or with metrics off. Always exits 0 when run as a script.
const fs = require('fs');
const path = require('path');
const metrics = require('./lib/metrics');
const { loadConfig } = require('./lib/config');

function pluginVersion() {
  for (const f of [path.join(__dirname, 'version.json'), path.join(__dirname, '..', 'package.json')]) {
    try { const v = JSON.parse(fs.readFileSync(f, 'utf8')).version; if (v) return v; } catch { /* next */ }
  }
  return null;
}

// Validates and returns the event fields. Throws on bad input (the CLI reports it).
function parse(what, kind, gate) {
  if (what === 'gate') {
    if (!metrics.GATE_KINDS.includes(kind)) throw new Error(`metrics log gate needs ${metrics.GATE_KINDS.join('|')}, got "${kind || ''}"`);
    if (gate !== null && gate !== undefined && !metrics.GATE_ID.test(gate)) throw new Error(`--gate must look like HG-1, got "${gate}"`);
    return { event: 'gate', reason: kind, gate: gate || undefined };
  }
  if (what === 'session-close') return { event: 'ritual', reason: 'session_close' };
  throw new Error(`metrics log needs "gate" or "session-close", got "${what || ''}"`);
}

// Returns 'logged' | 'not-kit' | 'off' | 'failed' (metrics on, but the write was denied,
// e.g. a sandboxed agent that cannot write ~/.ai-first).
function log(fields, { env = process.env, cwd = process.cwd() } = {}) {
  const { root, config } = loadConfig(cwd);
  if (!config) return 'not-kit';
  if (!metrics.enabled(config, env)) return 'off';
  const ok = metrics.emit({ ...fields, agent: metrics.detectAgent('cli', null, env), plugin_version: pluginVersion() }, { config, env, root });
  return ok ? 'logged' : 'failed';
}

module.exports = { parse, log };

if (require.main === module) {
  try {
    const a = process.argv.slice(2);
    const gi = a.findIndex(x => x === '--gate' || x.startsWith('--gate='));
    const gate = gi < 0 ? null : a[gi].includes('=') ? a[gi].split('=')[1] : a[gi + 1];
    log(parse(a[0], a[0] === 'gate' ? a[1] : undefined, gate));
  } catch (e) { process.stderr.write(`ai-first metrics-log: ${e.message}\n`); }
  process.exit(0);
}
