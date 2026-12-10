#!/usr/bin/env node
'use strict';
require('./lib/nodecheck').failOpenOnOldNode({ quiet: true });   // old Node: silent no-op
// ai-first-kit metrics rollup (issue #37).
//   node rollup.js --catch-up     roll up past days with events, then the team-share upload
//                                 (spawned detached by session-start; the only network use)
//   node rollup.js [YYYY-MM-DD]   roll up one day (default: today), prints the daily path
const path = require('path');
const R = require('./lib/rollup');
const metrics = require('./lib/metrics');

const arg = process.argv[2];
if (arg === '--catch-up') {
  // Hold the lock through the upload (and in-process retries) so only one uploader runs.
  require('./lib/share').runCatchUp({ upload: true }).catch(() => {}).then(() => process.exit(0), () => process.exit(0));
} else try {
  const date = arg || metrics.localDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('usage: rollup.js [--catch-up | YYYY-MM-DD]'); process.exit(2); }
  if (R.isFinal(process.env, date)) console.log(`${date} is already final: left unchanged`);
  else if (R.rollup(date)) console.log(path.join(R.dailyDir(process.env), `${date}.json`));
  else console.log(`no kit events on ${date}: nothing to roll up`);
} catch (e) {
  console.error(`rollup failed: ${e.message}`);
  process.exit(1);
}
