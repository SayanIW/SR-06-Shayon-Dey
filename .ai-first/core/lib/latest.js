'use strict';
// Latest plugin version this machine has seen, for the SessionStart "plugin behind" notice.
// Written by the `ai-first` CLI (status / update / the scheduled update): it runs from
// `npx github:…`, so its own version is the newest one published on main. The hook only
// reads this small local file: no network, well under the 10 ms hook budget.
const fs = require('fs');
const path = require('path');
const { compare } = require('./semver');
const metrics = require('./metrics');

const file = (env = process.env) => path.join(metrics.baseDir(env), 'latest.json');
const VALID = /^\d+\.\d+\.\d+$/;

function read(env = process.env) {
  try {
    const j = JSON.parse(fs.readFileSync(file(env), 'utf8'));
    return j && VALID.test(j.version) ? { version: j.version, seen: typeof j.seen === 'string' ? j.seen : null } : null;
  } catch { return null; }
}
// Only an installed copy may record: the npx cache or a plugin cache. A CLI run from a git
// checkout or worktree (a dev branch with an unreleased version bump) would otherwise pin
// a version no one can update to. fromDir: the CLI's directory (<root>/plugin/cli).
function recordable(fromDir) {
  return !fs.existsSync(path.join(fromDir, '..', '..', '.git'));
}
// Never moves backwards (an older cached npx copy must not hide a newer release).
function write(version, env = process.env, now = new Date()) {
  try {
    if (!VALID.test(version)) return false;
    const cur = read(env);
    if (cur && compare(cur.version, version) === 1) return false;
    fs.mkdirSync(path.dirname(file(env)), { recursive: true });
    fs.writeFileSync(file(env), JSON.stringify({ version, seen: metrics.localDate(now) }) + '\n');
    return true;
  } catch { return false; }
}
module.exports = { read, write, file, recordable };
