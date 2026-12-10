'use strict';
// USD from the kit's price table (issue #37 decision 4). Per request, so long-context
// tiers apply to the whole request. Unknown model => null (tokens are still counted).
const fs = require('fs');
const path = require('path');

let cached = null;
function load(file = path.join(__dirname, 'prices.json')) {
  if (!cached || file !== cached.file) cached = { file, table: JSON.parse(fs.readFileSync(file, 'utf8')) };
  return cached.table;
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// Exact id first; else the id without a trailing date snapshot suffix
// (claude-haiku-4-5-20251001 -> claude-haiku-4-5, gpt-5-2025-08-07 -> gpt-5).
const DATED = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/;
function rates(table, model) {
  const models = table && table.models;
  if (!models || typeof model !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(models, model)) return models[model];
  const bare = model.replace(DATED, '');
  return bare !== model && Object.prototype.hasOwnProperty.call(models, bare) ? models[bare] : null;
}

// u: { input, output, cache_read, cache_write, cache_write_1h, cached_input, speed }
//   Claude: input excludes cache; cache_write total, of which cache_write_1h at the 1h rate.
//   OpenAI: cached_input and cache_write are inside input.
function cost(table, model, u) {
  const base = rates(table, model);
  if (!base) return null;
  const isOpenAI = 'cached_input' in base;
  const prompt = isOpenAI ? n(u.input) : n(u.input) + n(u.cache_read) + n(u.cache_write);
  let r = base.long && prompt > base.long.threshold ? base.long : base;
  // Claude fast mode: fast input/output rates; caching multipliers apply on top.
  if (u.speed === 'fast' && base.fast) {
    const x = base.fast.input / base.input;
    r = { input: base.fast.input, cache_write_5m: r.cache_write_5m * x, cache_write_1h: r.cache_write_1h * x, cache_read: r.cache_read * x, output: base.fast.output };
  }
  let usd;
  if (isOpenAI) {
    const cached = n(u.cached_input), cw = n(u.cache_write);
    usd = Math.max(0, n(u.input) - cached - cw) * r.input + cached * r.cached_input + cw * r.cache_write + n(u.output) * r.output;
  } else {
    const w1h = Math.min(n(u.cache_write_1h), n(u.cache_write));
    usd = n(u.input) * r.input + (n(u.cache_write) - w1h) * r.cache_write_5m + w1h * r.cache_write_1h
      + n(u.cache_read) * r.cache_read + n(u.output) * r.output;
  }
  return usd / 1e6;
}

module.exports = { load, cost, rates };
