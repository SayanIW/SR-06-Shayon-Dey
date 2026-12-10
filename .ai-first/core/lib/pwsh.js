'use strict';
// PowerShell-aware views of a shell command, for hosts whose terminal tool may run PowerShell
// (Grok Build on Windows, or pwsh anywhere). The POSIX checks in gitrules read `ma`in,
// iex('...'), pwsh -c "...", cmd /c g^it and $("ma"+"in") as harmless text. The views below undo
// that syntax so the same checks apply to what would really run. Evaluators whose input cannot
// be read (iex $x, "..." | iex, [scriptblock]::Create($s), -EncodedCommand) are denied. Every
// view is checked and any failure denies (fail closed).
const gitrules = require('./gitrules');

const MAX_DEPTH = 4;
const QUOTED = String.raw`(?:'(?:[^']|'')*'|"(?:[^"\x60]|\x60[\s\S])*")`;
const HERE = String.raw`@(['"])\r?\n([\s\S]*?)\r?\n\1@`;
const unquote = (q) => q[0] === "'" ? q.slice(1, -1).replace(/''/g, "'") : q.slice(1, -1);
const isQuoted = (t) => t.length >= 2 && (t[0] === "'" || t[0] === '"') && t[t.length - 1] === t[0];

// PowerShell treats en dash, em dash and horizontal bar as '-' in parameter names; other dash
// look-alikes are mapped too so a check never misses a flag spelled with one.
const normDashes = (s) => s.replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-');
const stripBlockComments = (s) => s.replace(/<#[\s\S]*?#>/g, ' ');
const stripBackticks = (s) => s.replace(/\x60\r?\n/g, ' ').replace(/\x60([\s\S])/g, '$1');
const bracesAsSeparators = (s) => s.replace(/[{}]/g, ' ; ');
const stripCaret = (s) => s.replace(/\^([\s\S])/g, '$1');                 // cmd.exe escape

// ("ma"+"in"), $("ma"+'in'), "ma"+"in" -> main (string literals joined by + only)
function foldConcat(s) {
  const chain = new RegExp(String.raw`\$?\(\s*(${QUOTED}(?:\s*\+\s*${QUOTED})+)\s*\)|(${QUOTED}(?:\s*\+\s*${QUOTED})+)`, 'g');
  return s.replace(chain, (m, a, b) => (a || b).match(new RegExp(QUOTED, 'g')).map(unquote).join(''));
}
// Quoted text blanked to spaces, same length, so positions found in it map back to the original.
const blankQuoted = (s) => s.replace(new RegExp(`${HERE}|${QUOTED}`, 'g'), (q) => q[0] + ' '.repeat(Math.max(0, q.length - 2)) + q[q.length - 1]);

// A literal string argument starting at i (after spaces, an optional '(' and an optional
// -Command switch); null when the argument is not a plain literal.
function literalAt(s, i, allowSwitch) {
  const rest = s.slice(i);
  const m = new RegExp(String.raw`^\s*\(?\s*${allowSwitch ? String.raw`(?:-c[a-z]*(?::|\s+))?` : ''}(?:(${HERE})|(${QUOTED}))`, 'i').exec(rest);
  if (!m) return null;
  if (m[1]) return m[3];
  return unquote(m[4]);
}

const EVALUATORS = [
  // iex as a command word: at the start, or after ; | & ( { = or a newline, optionally behind the
  // call operators . / & (not an argument like grep -i iex). Quoted names are unquoted first (views).
  { re: /(?<=(?:^|[;|&({=\n])\s*(?:[.&]\s*\(?\s*)?)(?:iex|invoke-expression)(?![\w\-])/gi, sw: true },
  { re: /\[(?:system\.)?(?:management\.automation\.)?scriptblock\]::create(?![\w])/gi, sw: false },
  { re: /\.(?:invokescript|newscriptblock)(?![\w])/gi, sw: false }
];
// { inner: [texts], opaque } for evaluators in s.
function evaluatorInputs(s) {
  const bare = blankQuoted(s);
  const inner = []; let opaque = false;
  for (const { re, sw } of EVALUATORS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(bare))) {
      const piped = /\|\s*(?:&\s*)?$/.test(bare.slice(0, m.index));
      const lit = literalAt(s, m.index + m[0].length, sw);
      if (piped || lit === null) opaque = true; else inner.push(lit);
    }
  }
  return { inner, opaque };
}

// Words of the rest of a command line from i to the next top-level ; | & or newline.
function wordsFrom(s, i) {
  const re = new RegExp(String.raw`\s*(${HERE}|\{[^}]*\}|(?:${QUOTED}|[^\s;|&'"])+)`, 'y');
  const out = [];
  re.lastIndex = i;
  let m;
  while ((m = re.exec(s))) {
    if (!m[1]) break;
    out.push(m[1]);
    if (/^\s*[;|&\r\n]/.test(s.slice(re.lastIndex))) break;
  }
  return out;
}
const textOf = (w) => (isQuoted(w) ? unquote(w) : /^@['"]/.test(w) ? w.replace(new RegExp(`^${HERE}$`), '$2') : w);

const PWSH_VALUE = /^(?:ex|ep|exe|exec|execu|execut|executi|executio|execution|executionp|executionpo|executionpol|executionpoli|executionpolic|executionpolicy|wd|wo|wor|work|workingdirectory|config|configurationname|o|of|outputformat|inp|if|inputformat|w|win|window|windowstyle|v|ver|version|psconsolefile|settingsfile|settings|custompipename|configurationfile)$/;
const isPrefixOf = (name, full, min) => name.length >= min && full.startsWith(name);
// A nested-shell argument whose text is only known at run time: a variable or an expression,
// unquoted or inside double quotes (pwsh -c $s, powershell "$s", cmd /c (Get-X)). Single-quoted
// text and { } script blocks are literal and get checked as commands.
const notLiteral = (w) => !/^'/.test(w) && !/^\{/.test(w) && (/^[(@]/.test(w) || /\$/.test(w.replace(/'(?:[^']|'')*'/g, '')));
// Inner command texts of pwsh / powershell / cmd calls in s; { inner, opaque }.
function shellInputs(s) {
  const bare = blankQuoted(s);
  const inner = []; let opaque = false;
  const ps = /(?<![\w\-])(?:pwsh|powershell)(?:\.exe)?(?![\w\-])/gi;
  const take = (tail) => { if (tail.some(notLiteral)) opaque = true; else inner.push(tail.map(textOf).join(' ')); };
  let m;
  while ((m = ps.exec(bare))) {
    const words = wordsFrom(s, m.index + m[0].length);
    for (let k = 0; k < words.length; k++) {
      const w = words[k];
      const sw = /^[-/]/.test(w) && !isQuoted(w) ? w.slice(1).toLowerCase().split(':')[0] : null;
      if (sw === null) { take(words.slice(k)); break; }           // first plain argument is the command
      if (isPrefixOf(sw, 'commandwithargs', 8) || sw === 'cwa' || isPrefixOf(sw, 'command', 1)) {
        const tail = w.includes(':') ? [w.slice(w.indexOf(':') + 1), ...words.slice(k + 1)] : words.slice(k + 1);
        take(tail);
        break;
      }
      if (isPrefixOf(sw, 'encodedcommand', 1) || sw === 'ec' || isPrefixOf(sw, 'encodedarguments', 8) || sw === 'ea') { opaque = true; break; }
      if (isPrefixOf(sw, 'file', 1)) break;                       // runs a script file
      if (PWSH_VALUE.test(sw) && !w.includes(':')) k++;
    }
  }
  const cmd = /(?<![\w\-])cmd(?:\.exe)?(?![\w\-])/gi;
  while ((m = cmd.exec(bare))) {
    const words = wordsFrom(s, m.index + m[0].length);
    // /c and /k take the rest of the line, also when glued to it (cmd /cgit push ...)
    const k = words.findIndex((w) => /^\/[ck]/i.test(w));
    if (k >= 0) {
      const rest = [words[k].slice(2), ...words.slice(k + 1)].filter(Boolean);
      if (rest.some(notLiteral)) opaque = true;
      else if (rest.length) inner.push(stripCaret(rest.map(textOf).join(' ')));
    }
  }
  return { inner, opaque };
}

// & 'iex' / &("iex") / . "git": a quoted command name after a call operator is just that name.
const unquoteCallNames = (s) => s.replace(/((?:^|[;|({=\n]|(?<!&)&(?!&)|(?:^|\s)\.)\s*\(?\s*)(['"])([\w.\-\\/:]+)\2/g, '$1$3');
// Microsoft.PowerShell.Utility\Invoke-Expression -> Invoke-Expression (module-qualified names)
const stripModulePrefix = (s) => s.replace(/(?<![\w\\/.:-])(?:[A-Za-z_][\w.]*\\)+(?=(?:iex|invoke-expression)(?![\w\-]))/gi, '');
function views(cmd, depth = 0, acc = new Set(), flags = { opaque: false }) {
  const n1 = stripModulePrefix(unquoteCallNames(stripBlockComments(normDashes(cmd))));
  const bases = [cmd, n1, stripBackticks(n1)];
  for (const b of bases) for (const v of [b, foldConcat(b), bracesAsSeparators(foldConcat(b))]) {
    if (acc.has(v)) continue;
    acc.add(v);
    if (depth >= MAX_DEPTH) { flags.opaque = true; continue; }
    for (const found of [evaluatorInputs(v), shellInputs(v)]) {
      if (found.opaque) flags.opaque = true;
      for (const inner of found.inner) views(inner, depth + 1, acc, flags);
    }
  }
  return [...acc];
}

const SEGMENTS = (s) => String(s).split(/(?:&&|\|\||[|;\n])/);
// Remove-Item and its aliases with both -Recurse and -Force (any accepted abbreviation).
function removeItemRecurseForce(s) {
  return SEGMENTS(s).some((seg) => /(?:^|[\s(&])(?:remove-item|ri|rm|del|erase|rd|rmdir)(?:\.exe)?\s/i.test(seg + ' ')
    && /\s-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?=\s|:|$)/i.test(seg)
    && /\s-fo(?:r(?:c(?:e)?)?)?(?=\s|:|$)/i.test(seg));
}

// ---------------------------------------------------------------- computed push targets
// Words of one command, each a list of pieces: { lit } or { calc } ($( ), ${ }, $name, `..`, ( )).
function pieceWords(seg) {
  const words = []; let cur = null; let i = 0;
  const push = (p) => { (cur ||= []).push(p); };
  const closeAt = (open, close, from) => { let d = 0; for (let j = from; j < seg.length; j++) { if (seg[j] === open) d++; else if (seg[j] === close && --d === 0) return j; } return seg.length - 1; };
  const dollar = () => {
    if (seg[i + 1] === '(') { const e = closeAt('(', ')', i + 1); push({ calc: seg.slice(i, e + 1) }); i = e + 1; return true; }
    if (seg[i + 1] === '{') { const e = closeAt('{', '}', i + 1); push({ calc: seg.slice(i, e + 1) }); i = e + 1; return true; }
    const m = /^\$[A-Za-z_][\w]*(?::[\w]+)?/.exec(seg.slice(i));
    if (m) { push({ calc: m[0] }); i += m[0].length; return true; }
    return false;
  };
  while (i < seg.length) {
    const c = seg[i];
    if (/\s/.test(c)) { if (cur) { words.push(cur); cur = null; } i++; continue; }
    if (c === "'") { const e = seg.indexOf("'", i + 1); const end = e < 0 ? seg.length : e; push({ lit: seg.slice(i + 1, end) }); i = end + 1; continue; }
    if (c === '"') {
      i++;
      while (i < seg.length && seg[i] !== '"') {
        if (seg[i] === '$' && dollar()) continue;
        if (seg[i] === '\x60' && i + 1 < seg.length) { push({ calc: seg.slice(i, seg.indexOf('\x60', i + 1) + 1 || seg.length) }); i = seg.indexOf('\x60', i + 1) + 1 || seg.length; continue; }
        push({ lit: seg[i] }); i++;
      }
      i++; continue;
    }
    if (c === '$' && dollar()) continue;
    if (c === '(') { const e = closeAt('(', ')', i); push({ calc: seg.slice(i, e + 1) }); i = e + 1; continue; }
    if (c === '\x60') { const e = seg.indexOf('\x60', i + 1); const end = e < 0 ? seg.length : e; push({ calc: seg.slice(i, end + 1) }); i = end + 1; continue; }
    push({ lit: c }); i++;
  }
  if (cur) words.push(cur);
  return words;
}
const litText = (w) => w.map((p) => (p.lit !== undefined ? p.lit : '\0')).join('');
const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);
const looksBuilt = (calc) => /['"+]|-join|-f\b|-replace|main|master/i.test(calc);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// True when a git push destination contains a run-time expansion that could produce main or master:
// literal parts that fit inside "main"/"master" around the expansion (ma$()in, ${x}ster), or a
// destination made only of an expansion that itself builds text (quotes, +, -join, main, master).
function pushTargetCouldBeProtected(v) {
  for (const seg of SEGMENTS(v)) {
    const words = pieceWords(seg);
    const g = words.findIndex((w) => /^(?:.*[\\/])?git(?:\.exe)?$/i.test(litText(w)));
    if (g < 0) continue;
    const p = words.findIndex((w, k) => k > g && litText(w) === 'push');
    if (p < 0) continue;
    const positional = [];
    for (let k = p + 1; k < words.length; k++) {
      const t = litText(words[k]);
      if (PUSH_VALUE_OPTS.has(t)) { k++; continue; }
      if (t.startsWith('-')) continue;
      positional.push(words[k]);
    }
    for (const w of positional.slice(1)) {                        // refspecs after the remote
      if (!w.some((x) => x.calc !== undefined)) continue;
      const flat = w.map((x) => (x.lit !== undefined ? { lit: x.lit } : x));
      const text = litText(flat);
      const colon = text.lastIndexOf(':');
      let dest = flat; let seen = 0;
      if (colon >= 0) {
        dest = [];
        for (const x of flat) {
          const len = x.lit !== undefined ? x.lit.length : 1;
          if (seen + len <= colon) { seen += len; continue; }
          if (x.lit !== undefined && seen <= colon) dest.push({ lit: x.lit.slice(colon - seen + 1) }); else dest.push(x);
          seen += len;
        }
      }
      const calcs = dest.filter((x) => x.calc !== undefined);
      if (!calcs.length) continue;
      const lits = dest.filter((x) => x.lit !== undefined).map((x) => x.lit).join('').replace(/^\+/, '');
      if (!lits) { if (calcs.some((x) => looksBuilt(x.calc))) return true; continue; }
      const re = new RegExp('^\\+?' + dest.map((x) => (x.lit !== undefined ? escapeRe(x.lit) : '.*')).join('') + '$', 'i');
      if (['main', 'master', 'refs/heads/main', 'refs/heads/master'].some((n) => re.test(n))) return true;
    }
  }
  return false;
}

// Ways to reach an evaluator that a static reading cannot follow (all denied, fail closed):
// call operator on a variable or an expression (& $f, . $f, & (gcm iex), . (...)), an alias that
// points at iex / Invoke-Expression, or a command lookup of either.
const EVAL_NAME = String.raw`['"]?(?:iex|invoke-expression)['"]?(?![\w\-])`;
const OPAQUE_CALLS = [
  new RegExp(String.raw`(?<![&>])&(?!&)\s*[$(]|(?:^|[;|&({=\n])\s*\.\s*[$(]`, 'i'),
  new RegExp(String.raw`(?<![\w\-])(?:set-alias|sal|new-alias|nal)(?![\w\-])[^;|\n]*?(?<![\w\-])${EVAL_NAME}`, 'i'),
  new RegExp(String.raw`(?<![\w\-])(?:gcm|get-command)(?![\w\-])[^;|)\n]*?(?<![\w\-])${EVAL_NAME}`, 'i')
];

// Simpler fail-closed rules (reviewer pass 4): text that can build or run code at run time is
// denied wherever it appears, quoting and spacing ignored. Covers ::Create on any type
// ([scriptblock]::'Create', $t::Create, [powershell]::Create().AddScript), ExpandString, AddScript,
// [type]'scriptblock', and writes to the alias: / function: drives.
const WRITE_CMDLET = String.raw`(?:set-item|si|new-item|ni|set-content|sc|add-content|ac|copy-item|cpi|copy|cp|move-item|mi|mv|rename-item|rni)`;
const DENY_CODEGEN = [
  /::\s*create(?![\w])/i,
  /\.\s*(?:expandstring|addscript)(?![\w])/i,
  /\[\s*type\s*\]\s*(?:system\.)?(?:management\.automation\.)?scriptblock(?![\w])/i,
  new RegExp(String.raw`(?<![\w\-])${WRITE_CMDLET}(?![\w\-])[^;|\n]*?(?<![\w])(?:alias|function):`, 'i'),
  /\$\{?\s*(?:alias|function):[^}=\s]*\}?\s*(?:[+]?=)(?!=)/i
];
const codegenText = (v) => v.replace(/['"\x60]/g, '');

const DENY_ENCODED = /(?<![\w\-])(?:pwsh|powershell)(?:\.exe)?(?![\w\-])[^;&|]*\s[-/](?:e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)(?::|\s)/i;

function checkPowerShellCommand(cmd) {
  if (typeof cmd !== 'string' || !cmd) return { ok: true };
  const flags = { opaque: false };
  const all = views(cmd, 0, new Set(), flags);
  for (const v of all) {
    const r = gitrules.checkBashCommand(v);
    if (!r.ok) return r;
  }
  for (const v of all) {
    const bare = blankQuoted(v);                                  // quoted text is data, not a command
    if (removeItemRecurseForce(bare)) return { ok: false, reason: 'Blocked: recursive force delete (kit safety rule).' };
    if (OPAQUE_CALLS[0].test(bare) || OPAQUE_CALLS.slice(1).some((re) => re.test(v)))
      return { ok: false, reason: 'Blocked: a command reached through a variable, expression, alias or command lookup cannot be checked (kit safety rule).' };
    if (DENY_CODEGEN.some((re) => re.test(codegenText(v))))
      return { ok: false, reason: 'Blocked: code built at run time (::Create, ExpandString, AddScript, alias:/function: writes) cannot be checked (kit safety rule).' };
    if (DENY_ENCODED.test(bare)) return { ok: false, reason: 'Blocked: encoded PowerShell command cannot be checked (kit safety rule).' };
    if (pushTargetCouldBeProtected(v)) return { ok: false, reason: 'Blocked: git push target is computed at run time and could be main/master (kit git discipline).' };
  }
  if (flags.opaque) return { ok: false, reason: 'Blocked: a command evaluated at run time (Invoke-Expression, script block, encoded command) cannot be checked (kit safety rule).' };
  return { ok: true };
}

module.exports = { checkPowerShellCommand, views, removeItemRecurseForce, pushTargetCouldBeProtected };
