'use strict';
// `ai-first stats` (issue #37, Phase 3): reads local daily rollups and prints a
// per-repo/agent table, a quality line and a day strip. Nothing leaves the machine.
const fs = require('fs');
const path = require('path');
const metrics = require('./metrics');

function readDaily(env, date) {
  try { return JSON.parse(fs.readFileSync(path.join(metrics.metricsDir(env), 'daily', `${date}.json`), 'utf8')); } catch { return null; }
}
function hasEvents(env, date) { return fs.existsSync(path.join(metrics.eventsDir(env), `${date}.jsonl`)); }

// The last `days` local dates ending at `today`, oldest first.
function dateRange(today, days) {
  const [y, m, d] = today.split('-').map(Number);
  return Array.from({ length: days }, (_, i) => metrics.localDate(new Date(y, m - 1, d - (days - 1 - i))));
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const isCodexModel = (m) => !/^claude/i.test(m);
const add = (o, k, n) => { if (n === null || n === undefined) return; o[k] = (o[k] || 0) + n; };

// Aggregate dailies over the range. --repo matches the full id or its name part.
function collect({ env = process.env, today = metrics.localDate(), days = 7, repo = null } = {}) {
  const dates = dateRange(today, days);
  const match = (id) => !repo || id.toLowerCase() === repo.toLowerCase() || id.toLowerCase().endsWith('/' + repo.toLowerCase());
  const rows = {};
  const q = { prompts: 0, prompts_with_commits: 0, commits: null, reverts_7d: null, tool_calls: 0, denials: 0, interruptions: 0, blocks: {}, warns: {}, failopens: 0, sessions_without_kit: 0,
    test_cycles: 0, test_first_pass: 0, close_ok: 0, close_total: 0, active_minutes: 0, commit_turns: [] };
  const totals = { sessions: 0, prompts: 0, tokens: 0, usd: 0, usd_complete: true, side_calls_est: { tokens: 0, usd: 0 } };
  const strip = [];
  let dev = null;
  const versions = new Set();
  for (const date of dates) {
    const d = readDaily(env, date);
    if (d && Array.isArray(d.plugin_versions)) d.plugin_versions.forEach(v => versions.add(v));
    const repos = d ? Object.entries(d.repos || {}).filter(([id]) => match(id)) : [];
    strip.push({ date, kit: repo ? repos.length > 0 : (!!d || hasEvents(env, date)), rolled: !!d });
    if (!d) continue;
    if (d.dev && (d.dev.login || d.dev.name)) dev = d.dev;
    if (!repo) {
      for (const n of Object.values(d.sessions_without_kit || {})) q.sessions_without_kit += n;
      const sc = d.totals && d.totals.side_calls_est;
      if (sc) { totals.side_calls_est.tokens += sc.tokens || 0; totals.side_calls_est.usd += sc.usd || 0; }
    }
    if (d.usd_complete === false) totals.usd_complete = false;
    let dayActive = 0;
    for (const [id, r] of repos) {
      for (const [agent, a] of Object.entries(r.agents || {})) {
        const row = rows[`${id}\u0000${agent}`] ||= { repo: id, agent, sessions: 0, prompts: 0, tokens: 0, usd: 0, usd_complete: true, models: {} };
        row.sessions += a.sessions || 0; row.prompts += a.prompts || 0;
        // pre-0.6.0 dailies have no per-agent tokens: split the repo's models by family
        const models = a.models ? Object.fromEntries(a.models.map(m => [m, r.models[m]])) :
          Object.fromEntries(Object.entries(r.models || {}).filter(([m]) => (agent === 'codex') === isCodexModel(m)));
        for (const [m, t] of Object.entries(models)) {
          if (!t) continue;
          row.tokens += t.total || 0;
          if (typeof t.usd === 'number') row.usd += t.usd; else row.usd_complete = false;
          add(row.models, m, t.total || 0);
        }
      }
      if (typeof r.commits === 'number') q.prompts_with_commits += r.prompts || 0;
      q.prompts += r.prompts || 0; q.tool_calls += r.tool_calls || 0; q.denials += r.denials || 0; q.interruptions += r.interruptions || 0;
      if (typeof r.commits === 'number') { q.commits = (q.commits || 0) + r.commits; q.reverts_7d = (q.reverts_7d || 0) + (r.reverts_7d || 0); }
      const kit = r.kit || {};
      for (const [k, n] of Object.entries(kit.blocks || {})) add(q.blocks, k, n);
      for (const [k, n] of Object.entries(kit.warns || {})) add(q.warns, k, n);
      q.failopens += kit.failopens || 0;
      // Phase 4 fields (absent in dailies written before 0.7.0)
      if (r.tests) { q.test_cycles += r.tests.cycles || 0; q.test_first_pass += r.tests.first_pass || 0; }
      if (r.session_close) { q.close_ok += r.session_close.ok || 0; q.close_total += (r.session_close.ok || 0) + (r.session_close.missed || 0); }
      dayActive += r.active_minutes || 0;
      if (Array.isArray(r.commit_turns)) q.commit_turns.push(...r.commit_turns);
    }
    // all repos: the day's wall-clock total (parallel sessions once); older dailies lack it
    const wall = d.totals && d.totals.active_minutes;
    q.active_minutes += !repo && typeof wall === 'number' ? wall : dayActive;
  }
  const list = Object.values(rows).sort((a, b) => a.repo.localeCompare(b.repo) || a.agent.localeCompare(b.agent));
  for (const r of list) {
    totals.sessions += r.sessions; totals.prompts += r.prompts; totals.tokens += r.tokens;
    totals.usd += r.usd; if (!r.usd_complete) totals.usd_complete = false;
    r.usd = Math.round(r.usd * 1e6) / 1e6;
    r.models = Object.entries(r.models).sort((a, b) => b[1] - a[1]).map(([m]) => m);
  }
  totals.usd = Math.round(totals.usd * 1e6) / 1e6;
  totals.side_calls_est.usd = Math.round(totals.side_calls_est.usd * 1e6) / 1e6;
  const quality = {
    prompts_per_commit: q.commits ? Math.round((q.prompts_with_commits / q.commits) * 10) / 10 : null,
    commits: q.commits, reverts_7d: q.reverts_7d,
    kit_blocks: Object.values(q.blocks).reduce((a, b) => a + b, 0), kit_blocks_by_rule: q.blocks, kit_warns_by_rule: q.warns, failopens: q.failopens,
    denials_per_10_calls: q.tool_calls ? Math.round((q.denials / q.tool_calls) * 100) / 10 : null,
    interruptions: q.interruptions, sessions_without_kit: repo ? null : q.sessions_without_kit,
    tests_first_pass_rate: q.test_cycles ? Math.round((q.test_first_pass / q.test_cycles) * 1000) / 1000 : null,
    session_close: q.close_total ? { ok: q.close_ok, total: q.close_total } : null,
    active_minutes: q.active_minutes,
    turns_before_commit_median: median(q.commit_turns)
  };
  return { from: dates[0], to: dates[dates.length - 1], days, repo, dev, rows: list, totals, quality, strip,
    plugin_versions: [...versions].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) };
}

function fmtTokens(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(n);
}
const fmtUsd = (n) => (n === null ? '$?' : '$' + n.toFixed(2));
// claude-opus-5-5 -> opus-5.5
const shortModel = (m) => m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, '-$1.$2');
function table(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  return [head, ...rows].map(r => r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(w[i]))).join('  ').trimEnd());
}

function render(s) {
  const who = s.dev ? `${s.dev.login || s.dev.name} (${s.dev.source})` : 'unknown dev';
  const span = s.days === 1 ? s.to : `${s.from} .. ${s.to}`;
  const out = [`ai-first stats — ${who} — ${span}${s.repo ? ` — repo ${s.repo}` : ''}`];
  if (!s.rows.length) out.push('no kit activity in this range');
  else {
    const rows = s.rows.map(r => [r.repo, r.agent, r.sessions, r.prompts, fmtTokens(r.tokens), fmtUsd(r.usd) + (r.usd_complete ? '' : '+'), r.models.map(shortModel).join(', ')]);
    const side = s.totals.side_calls_est.tokens ? `  (+ ~${fmtUsd(s.totals.side_calls_est.usd)} Claude side calls, est.)` : '';
    rows.push(['TOTAL', '', s.totals.sessions, s.totals.prompts, fmtTokens(s.totals.tokens), fmtUsd(s.totals.usd) + (s.totals.usd_complete ? '' : '+'), side.trim()]);
    out.push(...table(['repo', 'agent', 'sessions', 'prompts', 'tokens', 'usd', 'models'], rows));
  }
  const q = s.quality;
  const rules = Object.entries(q.kit_blocks_by_rule).sort().map(([k, n]) => `${k} ${n}`).join(', ');
  const l1 = [`prompts/commit ${q.prompts_per_commit === null ? 'n/a' : q.prompts_per_commit}`, `commits ${q.commits === null ? 'n/a' : q.commits}`,
    `first-pass tests ${q.tests_first_pass_rate === null ? 'n/a' : Math.round(q.tests_first_pass_rate * 100) + '%'}`,
    `kit blocks ${q.kit_blocks}${rules ? ` (${rules})` : ''}`];
  const l2 = [`denials/10 calls ${q.denials_per_10_calls === null ? 'n/a' : q.denials_per_10_calls}`, `interrupts ${q.interruptions}`,
    `reverts(7d) ${q.reverts_7d === null ? 'n/a' : q.reverts_7d}`];
  l2.push(`session-close ${q.session_close ? `${q.session_close.ok}/${q.session_close.total}` : 'n/a'}`);
  if (q.sessions_without_kit !== null) l2.push(`sessions without kit ${q.sessions_without_kit}`);
  const l3 = [`active ${q.active_minutes}m`, `turns to first commit ${q.turns_before_commit_median === null ? 'n/a' : q.turns_before_commit_median}`];
  out.push(`quality: ${l1.join(' · ')}`, `         ${l2.join(' · ')}`, `         ${l3.join(' · ')}`);
  if (s.plugin_versions && s.plugin_versions.length) out.push(`kit versions: ${s.plugin_versions.join(', ')}`);
  out.push(`last ${s.strip.length} days: ${s.strip.map(d => (d.kit ? '■' : '□')).join('')}  (□ = no kit use)`);
  return out.join('\n');
}

// KIT_METRICS.csv inputs for one repo (05-TELEMETRY.md): tokens_usd_total from the dailies,
// gate_wait_hours_avg from gate events (ready -> next signoff of the same gate; raw events are kept 90 days).
function kitRow({ env = process.env, repo, days = 3650, today = metrics.localDate() }) {
  const want = (id) => !!id && (id.toLowerCase() === repo.toLowerCase() || id.toLowerCase().endsWith('/' + repo.toLowerCase()));
  const dates = dateRange(today, days);
  let usd = null, usdComplete = true, dailies = 0;
  for (const date of dates) {
    const d = readDaily(env, date);
    if (!d) continue;
    for (const [id, r] of Object.entries(d.repos || {})) {
      if (!want(id)) continue;
      dailies++;
      if (typeof r.usd_total === 'number') usd = (usd || 0) + r.usd_total;
      if (d.usd_complete === false) usdComplete = false;
    }
  }
  const gates = [];
  let files = [];
  try { files = fs.readdirSync(metrics.eventsDir(env)).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= dates[0] && f.slice(0, 10) <= today).sort(); } catch { /* none */ }
  for (const f of files) {
    let text = ''; try { text = fs.readFileSync(path.join(metrics.eventsDir(env), f), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) { try { const e = JSON.parse(l); if (e && e.event === 'gate' && !e.synthetic && want(e.repo)) gates.push(e); } catch { /* skip */ } }
  }
  gates.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
  const ready = {}, waits = [];
  for (const e of gates) {
    const k = e.gate || '?';
    if (e.reason === 'ready') ready[k] = Date.parse(e.ts);
    else if (e.reason === 'signoff' && ready[k] !== undefined) { waits.push((Date.parse(e.ts) - ready[k]) / 36e5); delete ready[k]; }
  }
  return {
    repo, from: dates[0], to: today, dailies,
    tokens_usd_total: usd === null ? null : Math.round(usd * 100) / 100, usd_complete: usdComplete,
    gate_wait_hours_avg: waits.length ? Math.round((waits.reduce((a, b) => a + b, 0) / waits.length) * 10) / 10 : null,
    gates_measured: waits.length,
    kickbacks: gates.filter(e => e.reason === 'kickback').length
  };
}

module.exports = { kitRow, collect, render, dateRange, fmtTokens, shortModel };
