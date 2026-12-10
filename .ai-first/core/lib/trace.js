'use strict';
const fs = require('fs');
const path = require('path');
const { matchAny } = require('./glob');

function normalizeId(id) { return String(id).toUpperCase().replace(/-/g, ''); }

function matrixIds(csvText) {
  const ids = new Set();
  for (const line of (csvText || '').split(/\r?\n/).slice(1)) {
    const first = line.split(',')[0].trim().replace(/^"|"$/g, '');
    if (first) ids.add(normalizeId(first));
  }
  return ids;
}

function checkTrace({ root, config, stagedFiles, commitMsg, levelFn }) {
  const messages = [];
  const hits = [];          // { rule, level } per finding, for metrics
  let status = 'ok';
  const bump = (lvl) => { if (lvl === 'block') status = 'block'; else if (status === 'ok') status = 'warn'; };

  const srcTouched = stagedFiles.filter(f => matchAny(f, config.srcGlobs));
  if (srcTouched.length === 0) return { status, messages, hits };

  const lvl = levelFn('trace');
  if (lvl !== 'off') {
    const fids = (commitMsg.match(new RegExp(config.idPattern, 'gi')) || [])
      .map(normalizeId).filter(id => id.startsWith('F'));
    const matrixFile = path.join(root, config.matrixPath);
    if (!fs.existsSync(matrixFile)) {
      bump(lvl); hits.push({ rule: 'trace', level: lvl });
      messages.push(`traceability matrix not found at ${config.matrixPath} — run the board-project skill to set up the spine.`);
    } else if (fids.length) {
      const known = matrixIds(fs.readFileSync(matrixFile, 'utf8'));
      const missing = fids.filter(id => !known.has(id));
      if (missing.length) {
        bump(lvl); hits.push({ rule: 'trace', level: lvl });
        messages.push(`no matrix row for ${missing.join(', ')} — a feature without a row does not exist (kit rule 2). Add the row to ${config.matrixPath}.`);
      }
    }
  }

  if (!stagedFiles.some(f => matchAny(f, config.testGlobs))) {
    messages.push('src changed with no test change — TDD is THE RULE (kit rule 1). Warn only.');
    bump('warn'); hits.push({ rule: 'tdd', level: 'warn' });
  }
  return { status, messages, hits };
}

module.exports = { normalizeId, matrixIds, checkTrace };
