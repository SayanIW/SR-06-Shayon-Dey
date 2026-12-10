'use strict';
// Node.js version guard. Entry points require this BEFORE anything else, so an old
// runtime gets one clear line instead of a SyntaxError from a later module (`||=`
// needs Node 15+, and the kit declares engines >=18).
// Keep this file ES5: var, function, string concatenation. No const/let, arrow
// functions, template literals, spread, optional chaining, logical assignment or
// `catch {`. The entry points that require it use optional catch binding, so in
// practice the message shows on Node 10-17; Node 8 and older stop at a SyntaxError
// in the entry file itself (still a non-zero exit, so git hooks stay closed).
var MIN_MAJOR = 18;
var INSTALL_HINT = 'Install Node.js 20 or 22 LTS: https://nodejs.org';

function majorOf(version) {
  var m = /^v?(\d+)\./.exec(String(version || ''));
  return m ? parseInt(m[1], 10) : null;
}

// An unparseable version is not treated as too old: never block on our own bug.
function tooOld(version) {
  var major = majorOf(version);
  return major !== null && major < MIN_MAJOR;
}

function cliMessage(version) {
  return 'ai-first needs Node.js ' + MIN_MAJOR + ' or newer (found v' + String(version).replace(/^v/, '') + '). ' + INSTALL_HINT;
}

function hookMessage(version) {
  return 'ai-first: Node.js v' + String(version).replace(/^v/, '') + ' is older than ' + MIN_MAJOR +
    ' — check skipped. ' + INSTALL_HINT + '\n';
}

function pick(opts, key, fallback) {
  return opts && opts[key] !== undefined ? opts[key] : fallback;
}

// CLI entry points (ai-first, ai-first-install): message on stderr, exit 1.
function requireModernNode(opts) {
  var version = pick(opts, 'version', process.versions.node);
  if (!tooOld(version)) return true;
  var write = pick(opts, 'write', function (s) { process.stderr.write(s); });
  var exit = pick(opts, 'exit', function (code) { process.exit(code); });
  write(cliMessage(version) + '\n');
  exit(1);
  return false;
}

// Agent-hook and bookkeeping entry points (check.js agent modes, metrics-log.js, rollup.js):
// the kit fails open there, so an old runtime skips the check with exit 0. `quiet` skips
// the stderr line for background/bookkeeping scripts.
function failOpenOnOldNode(opts) {
  var version = pick(opts, 'version', process.versions.node);
  if (!tooOld(version)) return true;
  var write = pick(opts, 'write', function (s) { process.stderr.write(s); });
  var exit = pick(opts, 'exit', function (code) { process.exit(code); });
  if (!pick(opts, 'quiet', false)) write(hookMessage(version));
  exit(0);
  return false;
}

// The git floor (pre-commit, commit-msg, pre-push) fails CLOSED, like a missing node or a
// crashed checker in adapters/git/pre-push: the commit or push is refused with exit 1.
var GIT_MODES = ['pre-commit', 'commit-msg', 'pre-push'];

function gitMessage(version, mode) {
  return 'ai-first: Node.js v' + String(version).replace(/^v/, '') + ' is older than ' + MIN_MAJOR + ' — ' +
    (mode === 'pre-push' ? 'push' : 'commit') + ' refused (' + mode + ' check could not run). ' + INSTALL_HINT + '\n';
}

// core/check.js: decide by mode. Git modes exit 1, agent-host modes fail open (exit 0).
function guardCheckMode(mode, opts) {
  var version = pick(opts, 'version', process.versions.node);
  if (!tooOld(version)) return true;
  if (GIT_MODES.indexOf(mode) === -1) return failOpenOnOldNode(opts);
  var write = pick(opts, 'write', function (s) { process.stderr.write(s); });
  var exit = pick(opts, 'exit', function (code) { process.exit(code); });
  write(gitMessage(version, mode));
  exit(1);
  return false;
}

module.exports = {
  GIT_MODES: GIT_MODES,
  gitMessage: gitMessage,
  guardCheckMode: guardCheckMode,
  MIN_MAJOR: MIN_MAJOR,
  majorOf: majorOf,
  tooOld: tooOld,
  cliMessage: cliMessage,
  hookMessage: hookMessage,
  requireModernNode: requireModernNode,
  failOpenOnOldNode: failOpenOnOldNode
};
