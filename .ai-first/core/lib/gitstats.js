'use strict';
// Commits and reverts per kit repo (issue #37, Phase 3). Runs inside the rollup
// process only (never in a hook). Reads `git log` of repos the dev worked in that
// day; only counts and one-way commit ids leave this module: no git hashes, messages, paths or emails
// (an id still identifies its commit for anyone who can read the repo, see commit_ids below).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const metrics = require('./metrics');
const transcripts = require('./transcripts');

const REVERT_WINDOW_S = 7 * 86400;
// commit_ids: one-way ids of the counted commits, so the team server can count a dev's distinct
// commits across machines (both machines see the same commit once it is pushed and fetched).
// id = first 12 hex of sha256(domain, author email, author time, subject): the same key that
// already dedupes rebased / cherry-picked copies on one machine, so copies made on another
// machine match too. Not the git SHA, so an id cannot be looked up on GitHub. It is NOT anonymous:
// the domain is a public constant and there is no secret salt, so anyone with read access to the
// repo (e.g. the team server's operator) can hash every commit and map each shared id to its exact
// commit, per dev, machine and day. A per-org salt would not change that (it would ship in the
// plugin, so the operator has it). Without the repo, an id reveals nothing. Sorted (no time order).
// countForRepo returns every id; the rollup caps the daily at MAX_COMMIT_IDS per repo.
const COMMIT_ID_DOMAIN = 'ai-first-commit-id/v1';
const MAX_COMMIT_IDS = 500;
function commitId(authorEmail, authorTime, subject) {
  return crypto.createHash('sha256')
    .update(`${COMMIT_ID_DOMAIN}\u0000${String(authorEmail || '').trim().toLowerCase()}\u0000${Number(authorTime)}\u0000${String(subject || '')}`)
    .digest('hex').slice(0, 12);
}
const HEAD_TAIL = 64 * 1024;

// Walk up to the directory holding .git (a dir, or a file in a worktree).
function gitRoot(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  let dir = path.resolve(cwd);
  for (;;) {
    try { if (fs.existsSync(path.join(dir, '.git'))) return dir; } catch { return null; }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// cwd values written in a transcript chunk (Claude: every line; Codex: session_meta / turn_context).
function cwdsIn(text) {
  const out = new Set();
  const re = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/g;
  let m;
  while ((m = re.exec(text))) { try { out.add(JSON.parse(m[1])); } catch { /* torn */ } }
  return out;
}
function headTail(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.toString('utf8', 0, n); };
    if (size <= 2 * HEAD_TAIL) return read(0, size);
    return read(0, HEAD_TAIL) + '\n' + read(size - HEAD_TAIL, HEAD_TAIL);
  } finally { fs.closeSync(fd); }
}

// repo id -> local git root, from session files touched since `sinceMs`. In memory only.
function findRoots(env = process.env, sinceMs = 0, seed = new Map()) {
  const roots = new Map(seed);
  const tried = new Set();
  for (const { file, subagent } of transcripts.listFiles(env)) {
    if (subagent || file.endsWith('.zst')) continue;
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs < sinceMs) continue;
      for (const cwd of cwdsIn(headTail(file, st.size))) {
        if (tried.has(cwd)) continue;
        tried.add(cwd);
        const root = gitRoot(cwd);
        if (!root) continue;
        const id = metrics.repoId(root);
        if (id && !roots.has(id)) roots.set(id, root);
      }
    } catch { /* unreadable file: skip */ }
  }
  // Grok sessions: the working directory is the session folder's name, so nothing is read.
  for (const s of transcripts.grokSessions(env)) {
    if (s.mtimeMs < sinceMs || !s.cwd || tried.has(s.cwd)) continue;
    tried.add(s.cwd);
    try {
      const root = gitRoot(s.cwd);
      const id = root && metrics.repoId(root);
      if (id && !roots.has(id)) roots.set(id, root);
    } catch { /* gone: skip */ }
  }
  return roots;
}

function defaultGit(root, args, input) {
  const r = cp.spawnSync('git', ['-C', root, ...args], { input, encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error('git failed');
  return r.stdout;
}

// Local-day bounds as epoch seconds (machine TZ, like every other day bucket).
function dayBounds(date) {
  const [y, mo, d] = date.split('-').map(Number);
  return [new Date(y, mo - 1, d).getTime() / 1000, new Date(y, mo - 1, d + 1).getTime() / 1000];
}

// commits: the dev's non-merge commits on local or remote branches or in HEAD's reflog, AUTHORED that local
// day. Author date survives rebase/amend/cherry-pick, so copies land on the original
// day and are deduplicated (author, author date, subject). Stash and tool refs are not
// walked; commits made by GitHub (squash/rebase merges, committer noreply@github.com)
// are skipped since their branch commits are already counted.
// reverts_7d: such commits whose message says "This reverts commit X" where X is the
// dev's own commit authored within the 7 days before the revert.
function countForRepo(root, date, emails, git = defaultGit) {
  const [from, to] = dayBounds(date);
  const mine = (e) => emails.has(String(e || '').trim().toLowerCase());
  const since = `@${from - REVERT_WINDOW_S}`;
  // HEAD's reflog keeps every locally made commit (~90 days) even after its branch is
  // deleted, e.g. `gh pr merge --squash --delete-branch`; stashes never move HEAD.
  let starts = [];
  try { starts = [...new Set(git(root, ['reflog', 'show', '--format=%H', 'HEAD']).split(/\s+/).filter(h => /^[0-9a-f]{40,64}$/.test(h)))]; } catch { /* no reflog */ }
  const raw = git(root, ['log', '--branches', '--remotes', '--stdin', '--no-merges', `--since=${since}`, '--format=%H%x1f%ae%x1f%at%x1f%ce%x1f%B%x1e'], starts.join('\n') + '\n');
  const byHash = new Map();
  const recs = [];
  for (const chunk of raw.split('\x1e')) {
    const [h, ae, at, ce, body] = chunk.replace(/^\s+/, '').split('\x1f');
    if (!h || !at) continue;
    const r = { h, ae, at: Number(at), ce: String(ce || '').toLowerCase(), body: body || '' };
    byHash.set(h, r); recs.push(r);
  }
  let commits = 0, reverts = 0;
  const seen = new Set();
  const ids = new Set();
  for (const r of recs) {
    if (r.at < from || r.at >= to || r.ce === 'noreply@github.com') continue;
    // the dedup key IS the commit id (same normalization), so commits === commit_ids.length
    const key = commitId(r.ae, r.at, r.body.split('\n')[0]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (mine(r.ae)) { commits++; ids.add(key); }
    for (const m of r.body.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)) {
      const target = byHash.get(m[1]) || [...byHash.values()].find(x => x.h.startsWith(m[1]));
      if (target && mine(target.ae) && r.at - target.at <= REVERT_WINDOW_S && r.at >= target.at) reverts++;
    }
  }
  return { commits, reverts_7d: reverts, commit_ids: [...ids].sort() };
}

function devEmails(identity, root, git = defaultGit) {
  const out = new Set();
  if (identity && identity.git_email) out.add(String(identity.git_email).toLowerCase());
  try { const e = git(root, ['config', 'user.email']).trim().toLowerCase(); if (e) out.add(e); } catch { /* unset */ }
  return out;
}

// { repoId: {commits, reverts_7d, commit_ids} } for the repos asked; null values when the repo
// is not on this machine or git fails.
function gitCounts(repoIds, date, { roots, identity, git = defaultGit } = {}) {
  const out = {};
  for (const id of repoIds) {
    const root = roots && roots.get(id);
    if (!root) { out[id] = { commits: null, reverts_7d: null, commit_ids: null }; continue; }
    try { out[id] = countForRepo(root, date, devEmails(identity, root, git), git); }
    catch { out[id] = { commits: null, reverts_7d: null, commit_ids: null }; }
  }
  return out;
}

module.exports = { gitRoot, cwdsIn, findRoots, countForRepo, devEmails, gitCounts, dayBounds, commitId, REVERT_WINDOW_S, MAX_COMMIT_IDS, COMMIT_ID_DOMAIN };
