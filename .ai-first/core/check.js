#!/usr/bin/env node
'use strict';
require('./lib/nodecheck').guardCheckMode(process.argv[2]);   // old Node: git modes refuse (exit 1), agent hooks fail open
// AI-First rules engine CLI. Every adapter (Claude, Codex, Cursor, Grok, git hooks) routes here.
// Fail-open on own bugs: enforcement error must never block the user.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { loadConfig, level } = require('./lib/config');
const { scan } = require('./lib/secrets');
const gitrules = require('./lib/gitrules');
const { checkTrace } = require('./lib/trace');
const { matchAny } = require('./lib/glob');
const { checkSessionClose } = require('./lib/session');
const { extractWritableText } = require('./lib/patchtext');
const grokinput = require('./lib/grokinput');
const { planSessionStart } = require('./lib/selfheal');
const metrics = require('./lib/metrics');
const { startCatchUp } = require('./lib/catchup-hook');

// Hook stdin is read once and shared by the command and the metrics emit.
let stdinCache = null;
function readStdin() {
  if (stdinCache === null) { try { stdinCache = fs.readFileSync(0, 'utf8'); } catch { stdinCache = ''; } }
  return stdinCache;
}

function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
function failOpen(note) { process.stderr.write(`ai-first: ${note} — check skipped.\n`); }
function stagedFiles(root) {
  return cp.execSync('git diff --cached --name-only --diff-filter=ACMR', { cwd: root, encoding: 'utf8' })
    .split(/\r?\n/).filter(Boolean);
}

// Outcome of this hook run, emitted once as a `kit_check` metrics event.
// Each rule that fires is its own kit_check event; with no hits the run records one `allow`.
const run = { rule: null, hits: [], event: 'kit_check', extra: {}, skip: false };
function warn(rule) { run.hits.push({ rule, outcome: 'warn', exit_code: 0 }); }
function block(rule, code) {
  run.hits.push({ rule, outcome: 'block', exit_code: code });
  record();
  process.exit(code);
}

function pluginVersion() {
  // Plugin root: ../package.json. Repo runtime copy (.ai-first/core): version.json marker.
  for (const f of [path.join(__dirname, 'version.json'), path.join(__dirname, '..', 'package.json')]) {
    try { const v = JSON.parse(fs.readFileSync(f, 'utf8')).version; if (v) return v; } catch { /* next */ }
  }
  return null;
}

let recorded = false;
let metricsCtx = { cmd: '', ctx: {} };
function record(override) {
  if (override) { emitEvents([override]); return; }
  if (recorded || run.skip) return;
  recorded = true;
  if (run.event !== 'kit_check') return emitEvents([{ event: run.event, ...run.extra }]);
  emitEvents(run.hits.length ? run.hits.map(h => ({ event: 'kit_check', ...h }))
    : [{ event: 'kit_check', rule: run.rule, outcome: 'allow', exit_code: 0 }]);
}
function emitEvents(list) {
  if (run.skip) return;
  try {
    const { cmd, ctx } = metricsCtx;
    const raw = ['commit-msg', 'pre-commit', 'pre-push'].includes(cmd) ? null : parseJson(readStdin());
    const input = raw && typeof raw === 'object' ? raw : null;
    const agent = metrics.detectAgent(cmd, input);
    if (metrics.isInternalSession(agent, input)) return;
    const target = input && typeof input.cwd === 'string' ? loadConfig(input.cwd) : ctx;
    if (!target || !target.config) return;
    const version = pluginVersion();
    const base = { agent, ...metrics.fromPayload(input), plugin_version: version };
    for (const e of list) metrics.emit({ ...base, ...e }, { config: target.config, root: target.root });
  } catch { /* metrics never affect the hook */ }
}

const commands = {
  'opencode-bash'() { return commands['codex-bash'](); },
  'opencode-write'() { return commands['codex-write'](); },
  // Grok Build: every shell tool (run_terminal_command, run_terminal_cmd, bash, monitor) and
  // every edit tool (search_replace, write, edit, hashline_edit, apply_patch). See lib/grokinput.js.
  'grok-bash'() {
    const res = grokinput.checkGrokShell(parseJson(readStdin()));
    run.rule = 'git';
    if (!res.ok) { process.stderr.write(res.reason + '\n'); block('git', 2); }
  },
  'grok-write'() {
    const res = grokinput.checkGrokWrite(parseJson(readStdin()));
    run.rule = 'secrets';
    if (res.hits.length) {
      process.stderr.write(`possible secret (${res.hits.join(', ')}) in edit — use the secret manager; secrets never live in git, code, or logs.\n`);
      block('secrets', 2);
    }
    if (res.partial) {
      process.stderr.write('ai-first: edit input over 128 KiB was cut by Grok; only its first part was scanned for secrets (pre-commit still scans the file).\n');
      warn('secrets');
    }
  },
  // Grok fires Stop at each turn end (reason end_turn) and once more as an observe-only Stop
  // when the session ends (reason = the SessionEnd reason, e.g. channel_closed / shutdown).
  // Subagents fire SubagentStop instead. Only a turn end gets the ritual check.
  'grok-session-close'(ctx) {
    const input = parseJson(readStdin());
    const reason = input && typeof input.reason === 'string' ? input.reason : null;
    if (reason && reason !== 'end_turn') { run.skip = true; return; }
    return commands['session-close'](ctx);
  },
  'claude-bash'() {
    const input = parseJson(readStdin());
    const res = gitrules.checkBashCommand((input && input.tool_input && input.tool_input.command) || '');
    run.rule = 'git';
    if (!res.ok) { process.stderr.write(res.reason + '\n'); block('git', 2); }
  },

  'claude-write'() {
    const input = parseJson(readStdin());
    const ti = (input && input.tool_input) || {};
    const text = [ti.content, ti.new_string, ...(ti.edits || []).map(e => e.new_string)].filter(Boolean).join('\n');
    const hits = scan(text);
    run.rule = 'secrets';
    if (hits.length) {
      process.stderr.write(`possible secret (${hits.join(', ')}) in ${ti.file_path || 'edit'} — use the secret manager; secrets never live in git, code, or logs.\n`);
      block('secrets', 2);
    }
  },

  'codex-bash'() {
    const input = parseJson(readStdin());
    const res = gitrules.checkBashCommand((input && input.tool_input && input.tool_input.command) || '');
    run.rule = 'git';
    if (!res.ok) { process.stderr.write(res.reason + '\n'); block('git', 2); }
  },

  'codex-write'() {
    const input = parseJson(readStdin());
    const ti = (input && input.tool_input) || {};
    const text = extractWritableText(ti);
    const hits = scan(text);
    run.rule = 'secrets';
    if (hits.length) {
      process.stderr.write(
        `possible secret (${hits.join(', ')}) in apply_patch/edit — use the secret manager; secrets never live in git, code, or logs.\n`
      );
      block('secrets', 2);
    }
  },

  'cursor-shell'(ctx) {
    const input = parseJson(readStdin());
    const res = gitrules.checkBashCommand((input && input.command) || '');
    run.rule = 'git';
    if (!res.ok) { run.hits.push({ rule: 'git', outcome: 'block', exit_code: 0 }); }
    process.stdout.write(JSON.stringify(
      res.ok ? { permission: 'allow' } : { permission: 'deny', userMessage: res.reason, user_message: res.reason }
    ) + '\n');
    if (ctx && ctx.config && metrics.enabled(ctx.config)) startCatchUp({ throttle: true });
  },

  'cursor-edit'(ctx) {
    const input = parseJson(readStdin()) || {};
    const text = (input.edits || []).map(e => e.new_string || '').join('\n');
    const hits = scan(text);
    run.rule = 'secrets';
    if (hits.length) warn('secrets');
    if (hits.length) process.stderr.write(`possible secret (${hits.join(', ')}) written to ${input.file_path} — remove it and use the secret manager.\n`);
    if (ctx && ctx.config && metrics.enabled(ctx.config)) startCatchUp({ throttle: true });
  },

  'commit-msg'(ctx, args) {
    const { root, config } = ctx;
    if (!root || !config) return failOpen('no .ai-first/config.json');
    const msg = fs.readFileSync(args[0], 'utf8');
    const files = stagedFiles(root);
    const srcTouched = files.some(f => matchAny(f, config.srcGlobs));

    const lvl = level(config, 'commitMsg');
    const res = gitrules.checkCommitMsg(msg, config.idPattern);
    if (!res.ok && srcTouched && lvl !== 'off') {
      const text = 'commit message: ' + res.problems.join('; ');
      if (lvl === 'block') { process.stderr.write(text + '\n'); block('git', 1); }
      process.stderr.write('warn: ' + text + '\n');
      warn('git');
    }

    const tr = checkTrace({ root, config, stagedFiles: files, commitMsg: msg, levelFn: r => level(config, r) });
    for (const m of tr.messages) process.stderr.write((tr.status === 'block' ? '' : 'warn: ') + m + '\n');
    // Record non-blocking hits first: block() exits, and a TDD warn must survive a trace block.
    for (const h of tr.hits) if (h.level !== 'block') warn(h.rule);
    if (tr.status === 'block') block('trace', 1);
    run.rule = 'git';
  },

  'pre-commit'(ctx) {
    const { root } = ctx;
    if (!root) return failOpen('not a git repo');
    const diff = cp.execSync('git diff --cached', { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const added = diff.split(/\r?\n/).filter(l => l.startsWith('+') && !l.startsWith('+++')).join('\n');
    const hits = scan(added);
    run.rule = 'secrets';
    if (hits.length) {
      process.stderr.write(`possible secret staged (${hits.join(', ')}) — unstage it and use the secret manager.\n`);
      block('secrets', 1);
    }
  },

  'pre-push'() {
    const res = gitrules.checkPushRefs(readStdin());
    run.rule = 'git';
    if (!res.ok) { process.stderr.write(res.reason + '\n'); block('git', 1); }
  },

  'session-close'(ctx) {
    if (!ctx.root) return;
    const res = checkSessionClose(ctx.root);
    run.rule = 'session_close';
    if (!res.fresh) { process.stderr.write(res.message + '\n'); warn('session_close'); } // advisory — exit 0
    if (ctx.config && metrics.enabled(ctx.config)) startCatchUp({ throttle: true });
  },

  // Metrics-only hooks (Claude SessionEnd; Codex SessionEnd + Interrupt). Exit 0, no output.
  'metrics-session-end'(ctx) {
    const input = parseJson(readStdin());
    run.event = 'session_end';
    run.extra = { reason: input && typeof input.reason === 'string' ? input.reason : null };
    if (ctx && ctx.config && metrics.enabled(ctx.config)) startCatchUp();
  },

  'metrics-interrupt'() {
    run.event = 'interrupt';
  },

  // Plugin SessionStart: bring the repo's .ai-first runtime up to the (auto-updated)
  // plugin. Only meaningful from a plugin root; the .ai-first/core copy has no installer.
  'session-start'(ctx) {
    const input = parseJson(readStdin());
    // Record presence first, so a self-heal crash below cannot erase this session (kit presence metric).
    run.event = 'session_start';
    run.extra = { source: input && typeof input.source === 'string' ? input.source : null };
    record();
    const { root, config } = input && input.cwd ? loadConfig(input.cwd) : ctx;
    if (config && metrics.enabled(config)) startCatchUp();
    const out = [];
    // Devs boarded before 0.4.0 never saw the installer's disclosure, and a changed text is
    // shown once more: show it once here. Informational only: uploads never wait for it.
    // Not in Codex internal sessions: nobody sees their output.
    const disclose = !!config && metrics.enabled(config) && !metrics.isDisclosed()
      && !metrics.isInternalSession(metrics.detectAgent('session-start', input), input);
    if (disclose) out.push(...metrics.DISCLOSURE);
    const say = () => { if (disclose) metrics.markDisclosed(); if (out.length) process.stdout.write(JSON.stringify({ systemMessage: out.join('\n') }) + '\n'); };
    const boardLib = path.join(__dirname, '..', 'installer', 'board.js');
    if (!fs.existsSync(boardLib) || !root || !config) return say();
    const board = require(boardLib);
    const plan = planSessionStart({
      pluginVersion: board.VERSION,
      runtimeVersion: board.runtimeVersion(root, config),
      config,
      hooksPath: board.getHooksPath(root),
      hooksShared: typeof board.hooksShared === 'function' && board.hooksShared(root),
      hooksPresent: fs.existsSync(path.join(root, '.ai-first', 'hooks', 'pre-push'))
        && fs.existsSync(path.join(root, '.ai-first', 'core', 'check.js')),
      latest: require('./lib/latest').read()
    });
    if (plan.sync) board.syncRuntime(root, config);
    if (plan.setHooksPath) board.setHooksPath(root, config);
    out.push(...plan.messages);
    say();
  }
};

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const fn = commands[cmd];
  if (!fn) return failOpen(`unknown subcommand "${cmd}"`);
  const ctx = loadConfig();
  if (ctx.error) failOpen(ctx.error);
  metricsCtx = { cmd, ctx };
  fn(ctx, args);
  record();
}

try { main(); } catch (err) {
  process.stderr.write(`ai-first hook error (${err.message}) — failing open.\n`);
  record({ event: 'kit_check', rule: run.rule, outcome: 'failopen', exit_code: 0 });
  process.exit(0);
}
