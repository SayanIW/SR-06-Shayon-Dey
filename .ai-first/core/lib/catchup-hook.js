'use strict';
// Detached metrics catch-up spawn, shared by SessionStart / SessionEnd / Stop / Cursor hooks.
// Never throws; never blocks the hook (detached + unref, stdio ignored).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const outbox = require('./share-outbox');

const stampFile = (env = process.env) => path.join(outbox.dir(env), 'spawn.stamp');

function recentlySpawned(env, now, windowMs = outbox.RETRY_MS) {
  try { return now - fs.statSync(stampFile(env)).mtimeMs < windowMs; } catch { return false; }
}

function markSpawned(env, now = Date.now()) {
  fs.mkdirSync(outbox.dir(env), { recursive: true });
  const f = stampFile(env);
  fs.writeFileSync(f, '');
  const t = new Date(now);
  try { fs.utimesSync(f, t, t); } catch { /* stamp still exists */ }
}

function startCatchUp(opts = {}) {
  try {
    const env = opts.env || process.env;
    const now = opts.now != null ? opts.now : Date.now();
    const needs = opts.needsCatchUp || (() => require('./rollup').needsCatchUp(env));
    const locked = opts.isLocked || (() => require('./rollup').isLocked(env));
    if (opts.throttle && recentlySpawned(env, now)) return false;
    if (!needs() || locked()) return false;
    if (opts.throttle) markSpawned(env, now);
    const spawn = opts.spawn || ((cmd, args, o) => cp.spawn(cmd, args, o));
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'rollup.js'), '--catch-up'],
      { detached: true, stdio: 'ignore', windowsHide: true, env });
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  } catch { return false; }
}

module.exports = { startCatchUp, recentlySpawned, markSpawned, stampFile };
