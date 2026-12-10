'use strict';
// Protected branch names (issue #52). Git refs are case-sensitive, so `Master`
// and `MAIN` are real, distinct branches that legacy repos use as their default;
// the block must treat every letter case as protected. Anchored so look-alikes
// (`maintenance`, `main-x`, `feature/main`) stay pushable.
const PROTECTED_BRANCH_RE = /^(?:main|master)$/i;

function isProtectedBranch(name) {
  return PROTECTED_BRANCH_RE.test(String(name || '').replace(/^(?:refs\/)?heads\//i, ''));
}

// Destination of one `git push` refspec: `[+]<src>[:<dst>]`. No colon means the
// destination has the source's name; `:dst` deletes dst. A glob destination
// (`refs/heads/*:refs/heads/*`) can include main/master, so it counts as
// protected. Backslashes are stripped first: refnames cannot contain one, and
// bash drops a backslash before any character (`Ma\in` -> `Main`).
function refspecTargetsProtected(spec) {
  const s = String(spec || '').replace(/\\/g, '').replace(/^\+/, '');
  const colon = s.indexOf(':');
  const dst = colon < 0 ? s : (s.slice(colon + 1) || s.slice(0, colon));
  return dst.includes('*') || isProtectedBranch(dst);
}

// Decode the body of a bash ANSI-C string ($'...'): \xHH, \uHHHH, \UHHHHHHHH,
// octal \NNN and the usual single-letter escapes.
function ansiC(body) {
  const map = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
  return body.replace(/\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8}|[0-7]{1,3}|.)/g, (m, e) => {
    if (/^[xuU]/.test(e) && e.length > 1) { try { return String.fromCodePoint(parseInt(e.slice(1), 16)); } catch { return ''; } }
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8) & 0xff);
    return e in map ? map[e] : '\\' + e;
  });
}

// Minimal POSIX-ish lexer: quoted text joins into one word and never splits a
// command; `;`, `&`, `|`, newline, `(`, `)` and backticks end a command; `<`/`>`
// end a word. `$'...'` is ANSI-C decoded and the `$` of `$"..."` dropped. A
// backslash escapes only shell-special characters here, so an unquoted Windows
// path such as C:\Program Files\Git\bin\git.exe keeps its separators; callers
// strip the remaining backslashes where bash would (push word, refspecs).
function shellCommands(cmd) {
  const s = String(cmd || '');
  const cmds = []; let words = []; let cur = null;
  const endWord = () => { if (cur !== null) { words.push(cur); cur = null; } };
  const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '$' && s[i + 1] === "'") {
      let j = i + 2;
      while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      cur = (cur || '') + ansiC(s.slice(i + 2, Math.min(j, s.length))); i = j;
    } else if (c === '$' && s[i + 1] === '"') {
      continue;   // $"..." is a locale-translated "..." string
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1); const e = j < 0 ? s.length : j;
      cur = (cur || '') + s.slice(i + 1, e); i = e;
    } else if (c === '"') {
      let j = i + 1, buf = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length && '"\\$`'.includes(s[j + 1])) { buf += s[j + 1]; j += 2; }
        else buf += s[j++];
      }
      cur = (cur || '') + buf; i = j;
    } else if (c === '\\' && i + 1 < s.length && /[\s'"\\;&|()<>$`]/.test(s[i + 1])) {
      if (s[i + 1] !== '\n') cur = (cur || '') + s[i + 1];
      i++;
    } else if (c === '\n' || /[;&|()`]/.test(c)) endCmd();
    else if (/\s/.test(c) || c === '<' || c === '>') endWord();
    else cur = (cur || '') + c;
  }
  endCmd();
  return cmds;
}

const unescape = (w) => w.replace(/\\/g, '');
// The git executable: raw word for paths (C:\...\git.exe, /usr/bin/git), or the
// backslash-stripped word for bash-escaped spellings (g\it).
const isGitWord = (w) => /(?:^|[\\/])git(?:\.exe)?$/i.test(w) || /^git(?:\.exe)?$/i.test(unescape(w));
// git global options that consume the next word as their value.
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
// git push options that consume the next word as their value.
const PUSH_OPTS_WITH_VALUE = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);

// Index of `push` when it is git's subcommand (first non-option word after git,
// skipping global option values), else -1. `git stash push` is not a push.
function pushSubcommandIndex(words, g) {
  for (let k = g + 1; k < words.length; k++) {
    const w = unescape(words[k]);
    if (w.length > 1 && w[0] === '-') { if (GIT_OPTS_WITH_VALUE.has(w)) k++; continue; }
    return /^push$/i.test(w) ? k : -1;
  }
  return -1;
}

// True when any `git ... push` in the command targets a protected branch via any
// refspec (`Main`, `HEAD:MAIN`, `+refs/heads/Main`, `src:refs/heads/MASTER`, delete
// forms, globs, several refspecs). Any remote name counts, matching the pre-push floor.
function pushesProtectedBranch(cmd) {
  for (const words of shellCommands(cmd)) {
    for (let g = 0; g < words.length; g++) {
      if (!isGitWord(words[g])) continue;
      const p = pushSubcommandIndex(words, g);
      if (p < 0) continue;
      const positional = []; let repoOpt = false;
      for (let k = p + 1; k < words.length; k++) {
        const w = unescape(words[k]);
        if (w === '--') { positional.push(...words.slice(k + 1)); break; }
        if (w.length > 1 && w[0] === '-') {
          if (/^--repo=/.test(w)) repoOpt = true;
          if (PUSH_OPTS_WITH_VALUE.has(w)) { if (w === '--repo') repoOpt = true; k++; }
          continue;
        }
        positional.push(words[k]);
      }
      // First positional is the remote, unless --repo named it (then fail closed
      // and treat every positional as a refspec).
      const refspecs = repoOpt ? positional : positional.slice(1);
      if (refspecs.some(refspecTargetsProtected)) return true;
    }
  }
  return false;
}

const DANGEROUS = [
  // The shell may sit behind sudo/doas/env (`curl x | sudo bash`).
  { name: 'pipe download to shell', re: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^|]*\|\s*(?:(?:sudo|doas|env)\b(?:\s+-\S+)*\s+)*(sh|bash|zsh|dash|pwsh|powershell)\b/i },
  // Path-segment .env (./.env, ../.env, $HOME/.env, quoted forms); keep .envrc exempt via (\.[A-Za-z0-9_]+)? only after .env
  { name: '.env read', re: /\b(cat|type|less|more|head|tail|Get-Content|gc)\b[^\n|;&]*?(?:^|[\s"'=/])\.env(\.[A-Za-z0-9_]+)?(?:\s|$|["'])/ },
  // More ways to read .env (#60 review): other readers, globs (.en?, .e*), source / `.`,
  // input redirection (<.env cat), --body-file / --notes-file / --input / -F (also -aF, -F.env) / --file, dd if=.
  ...envReadRules()
];

function envReadRules() {
  const FILE = String.raw`(?:[^\s"';&|<>()]*[\\/])?\.(?:env(?:\.[A-Za-z0-9_]+)*(?![A-Za-z0-9_-])|e(?:nv?)?[?*\[][^\s"';&|)]*)`;
  const R = (src) => ({ name: '.env read', re: new RegExp(src) });
  return [
    R(String.raw`\b(?:cat|type|less|more|head|tail|Get-Content|gc|base64|xxd|od|strings|nl|tac|bat)\b[^\n|;&]*?(?:^|[\s"'=])["']?` + FILE),
    R(String.raw`(?:^|[\s;&|(])(?:source|\.)\s+["']?` + FILE),
    R(String.raw`(?:^|[^<])<\s*["']?` + FILE),
    R(String.raw`(?:^|[\s"'])(?:--body-file|--file|--notes-file|--input|-[A-Za-z]*F)(?:=|\s+)?["']?` + FILE),
    R(String.raw`\bdd\b[^\n|;&]*\bif=["']?` + FILE)
  ];
}

// ---------------------------------------------------------------- issue #53
// Quoted *data* (a commit message, a PR body, an echo, a quoted heredoc written
// to a file) must not count as running the dangerous commands it mentions. The
// #58 tokenizer (shellCommands) is enough for push refspecs but keeps no
// positions, heredocs or nested substitutions, so this scanner is a fuller
// lexer; it reuses ansiC for $'...'. Principle: it only ever *removes* text
// from what the danger rules see when it is sure the text is data. Any doubt
// (unclosed quote, odd characters, constructs it does not model) switches every
// exemption off and the whole command is checked as before.

// Characters bash does not treat as plain blanks but a lexer might: bare CR,
// other C0 controls, DEL, Unicode spaces, BOM. Their presence means "unsure".
const ODD_CHARS_RE = /\r(?!\n)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0085\u00a0\u1680\u180e\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/;

// Lex `s` from index i. mode: 'top', 'paren' (inside $( ) / <( ), ends at the
// matching `)`) or 'tick' (inside backticks, ends at the next unescaped `).
// st.unsure is set whenever the input is not fully understood.
// Tokens: { t: 'w', start, end, text, quoted, subs: [{ start, end, toks }] },
// { t: 'op', op }, { t: 'redir' }, { t: 'hd', delim, noExpand, dash, bodyStart, bodyEnd }.
function lexShell(s, i, mode, st) {
  const toks = []; let w = null; let depth = 0; const pending = [];
  const word = (at) => { if (!w) w = { t: 'w', start: at, end: at, parts: [], quoted: false, subs: [] }; return w; };
  const add = (x, str) => { x.parts.push(str); };
  const endWord = (at) => { if (w) { w.end = at; w.text = w.parts.join(''); delete w.parts; toks.push(w); w = null; } };
  const sub = (at, startIdx, innerMode) => {
    const r = lexShell(s, startIdx, innerMode, st);
    word(at).subs.push({ start: at, end: r.i, toks: r.toks });
    return r.i;
  };
  const readBodies = (from) => {
    let k = from;
    for (const h of pending) {
      h.bodyStart = k;
      for (;;) {
        if (k >= s.length) { h.bodyEnd = s.length; st.unsure = true; break; }   // no closing delimiter
        let e = s.indexOf('\n', k); if (e < 0) e = s.length;
        const line = s.slice(k, e).replace(/\r$/, '');
        if ((h.dash ? line.replace(/^\t+/, '') : line) === h.delim) { h.bodyEnd = k; k = Math.min(e + 1, s.length); break; }
        k = e + 1;
      }
    }
    pending.length = 0;
    return k;
  };
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (mode === 'tick' && c === '`') { endWord(i); return { toks, i: i + 1 }; }
    if (c === '#' && !w) {                                   // comment: to end of line
      const e = s.indexOf('\n', i); i = e < 0 ? s.length : e; continue;
    }
    if (c === '\\') {
      if (i + 1 >= s.length) { st.unsure = true; i++; continue; }
      if (n === '\n') { i += 2; continue; }
      const x = word(i); add(x, n); x.quoted = true; i += 2; continue;
    }
    if (c === "'") {
      const e = s.indexOf("'", i + 1); if (e < 0) st.unsure = true;
      const j = e < 0 ? s.length : e;
      const x = word(i); add(x, s.slice(i + 1, j)); x.quoted = true; i = j + 1; continue;
    }
    if (c === '$' && n === "'") {
      let j = i + 2; while (j < s.length && s[j] !== "'") j += s[j] === '\\' ? 2 : 1;
      if (j >= s.length) st.unsure = true;
      const x = word(i); add(x, ansiC(s.slice(i + 2, Math.min(j, s.length)))); x.quoted = true; i = j + 1; continue;
    }
    if (c === '"' || (c === '$' && n === '"')) {
      const x = word(i); x.quoted = true;
      let j = c === '$' ? i + 2 : i + 1; let afterSub = false; const tail = [];
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length && '"\\$`\n'.includes(s[j + 1])) { if (s[j + 1] !== '\n') { add(x, s[j + 1]); tail.push(s[j + 1]); } j += 2; }
        else if (s[j] === '$' && s[j + 1] === '(') { j = sub(j, j + 2, 'paren'); afterSub = true; }
        else if (s[j] === '`') { j = sub(j, j + 1, 'tick'); afterSub = true; }
        else { add(x, s[j]); if (afterSub) tail.push(s[j]); j++; }
      }
      if (j >= s.length) st.unsure = true;
      // Shell syntax left inside the string after a substitution means the
      // substitution was not parsed the way bash parses it (e.g. case ... esac).
      if (afterSub && /;;|[;&|]|\besac\b|\)/.test(tail.join(''))) st.unsure = true;
      i = j + 1; continue;
    }
    if (c === '$' && n === '(') { i = sub(i, i + 2, 'paren'); continue; }
    if (c === '`') { i = sub(i, i + 1, 'tick'); continue; }
    if ((c === '<' || c === '>') && n === '(') { endWord(i); i = sub(i, i + 2, 'paren'); endWord(i); continue; }
    if (c === '\n') { endWord(i); toks.push({ t: 'op', op: '\n' }); i = pending.length ? readBodies(i + 1) : i + 1; continue; }
    if (c === ' ' || c === '\t' || (c === '\r' && n === '\n')) { endWord(i); i++; continue; }
    if (c === '(') { endWord(i); depth++; toks.push({ t: 'op', op: '(' }); i++; continue; }
    if (c === ')') {
      endWord(i);
      if (mode === 'paren' && depth === 0) return { toks, i: i + 1 };
      depth = Math.max(0, depth - 1); toks.push({ t: 'op', op: ')' }); i++; continue;
    }
    if (c === '|' || c === ';' || c === '&') {
      endWord(i);
      const two = s.slice(i, i + 2);
      const op = ['||', '&&', ';;', '|&', '&>'].includes(two) ? two : c;
      if (op === '&>') { toks.push({ t: 'redir', op: '&>' }); i += 2; continue; }
      toks.push({ t: 'op', op }); i += op.length; continue;
    }
    if (c === '<' && n === '<' && s[i + 2] !== '<') {
      endWord(i);
      let j = i + 2; const dash = s[j] === '-'; if (dash) j++;
      while (s[j] === ' ' || s[j] === '\t') j++;
      let delim = '', noExpand = false; const delimStart = j;
      while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
        if (s[j] === "'" || s[j] === '"') {
          const q = s[j]; const e = s.indexOf(q, j + 1); if (e < 0) st.unsure = true;
          const k = e < 0 ? s.length : e;
          delim += s.slice(j + 1, k); noExpand = true; j = k + 1;
        } else if (s[j] === '\\') { delim += s[j + 1] || ''; noExpand = true; j += 2; }
        else delim += s[j++];
      }
      // Only a plain, fully quoted word ('EOF' / "EOF") is modelled. Bash
      // decodes $'EOF' / $"EOF" / E"O"F / \EOF differently from a naive read
      // (#60 re-review), so any other delimiter spelling means unsure.
      if (!delim || !/^(?:'[A-Za-z0-9_.-]+'|"[A-Za-z0-9_.-]+")$/.test(s.slice(delimStart, j))) st.unsure = true;
      const h = { t: 'hd', delim, noExpand, dash, bodyStart: s.length, bodyEnd: s.length };
      toks.push(h); pending.push(h); i = j; continue;
    }
    if (c === '<' || c === '>') {
      endWord(i);
      let j = i + 1; while (s[j] === '<' || s[j] === '>' || s[j] === '&') j++;
      toks.push({ t: 'redir', op: s.slice(i, j) }); i = j; continue;
    }
    add(word(i), c); i++;
  }
  endWord(i);
  if (mode !== 'top') st.unsure = true;                      // $( / ` never closed
  if (pending.length) readBodies(s.length);
  return { toks, i };
}

const cmdName = (text) => String(text).replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
// Anything that runs its arguments, stdin or another program. Seeing one of
// these anywhere switches all data exemptions off (fail closed).
const EXECUTORS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'busybox', 'pwsh', 'powershell', 'cmd',
  'eval', 'exec', 'source', '.', 'xargs', 'env', 'sudo', 'doas', 'su', 'runas', 'nohup', 'time', 'timeout', 'nice', 'ionice', 'chroot',
  'watch', 'parallel', 'ssh', 'script', 'at', 'batch', 'find', 'python', 'python3', 'py', 'node', 'deno', 'bun', 'perl', 'ruby', 'php',
  'awk', 'gawk', 'mawk', 'sed', 'npx', 'npm', 'pnpm', 'yarn', 'docker', 'podman', 'kubectl', 'wsl', 'start-process', 'invoke-expression', 'iex',
  'setsid', 'stdbuf', 'unbuffer', 'start', 'call', 'open', 'xdg-open',
  // Words that change what a later command name means (#60 review): any of
  // these anywhere means the scanner cannot trust command names.
  'alias', 'unalias', 'function', 'trap', 'builtin', 'command', 'enable', 'shopt', 'declare', 'typeset', 'set', 'hash', 'export', 'readonly', 'local']);
// Pipe sinks the data may flow into without being run, with the only flags
// each may carry (a flag value may name a program, e.g. sort --compress-program=sh).
// Positional arguments (patterns, file names) are allowed; any other flag is not.
const SAFE_PIPE_SINKS = {
  grep: /^-[cinvwxEFqlo]+$/, egrep: /^-[cinvwxqlo]+$/, fgrep: /^-[cinvwxqlo]+$/,
  head: /^-(?:[nc]|\d+)$/, tail: /^-(?:[nc]|\d+)$/, wc: /^-[lcwm]+$/, cat: /^-[nAE]+$/
};
// A word that may run something: a known executor (decoded or raw spelling) or find's -exec family.
// `.` (source) counts only in command position, so `grep -r x .` stays data.
function isExecutorWord(s, tk, commandPosition) {
  if (/^-(exec|execdir|ok|okdir)$/.test(tk.text)) return true;
  return [tk.text, s.slice(tk.start, tk.end).replace(/["']/g, '')]
    .some(v => { const n = cmdName(v); return EXECUTORS.has(n) && (n !== '.' || commandPosition); });
}
// A command-position word that runs a script or an unknown program by path or variable.
const isIndirectCommand = (s, tk) => /[\\/$`]/.test(s.slice(tk.start, tk.end)) || /\.(sh|bash|zsh|ps1|psm1|bat|cmd|py|js|mjs|cjs|rb|pl)$/i.test(tk.text);
const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/;

// git: global options allowed before the subcommand, and the options (with
// whether they take a value) each data subcommand may carry. Anything else -
// an unknown flag, `-c`, `--config-env`, `--exec-path` - means "not data".
const GIT_GLOBAL_OPTS = { '-C': true, '--no-pager': false, '-P': false };
const GIT_DATA_OPTS = {
  commit: { '-m': true, '--message': true, '-F': true, '--file': true, '-a': false, '--all': false, '-s': false, '--signoff': false,
    '--amend': false, '--no-edit': false, '--allow-empty': false, '-q': false, '--quiet': false, '-n': false, '--no-verify': false,
    '-v': false, '--verbose': false, '--author': true, '--no-gpg-sign': false },
  tag: { '-a': false, '--annotate': false, '-m': true, '--message': true, '-F': true, '--file': true, '-f': false, '--force': false },
  notes: { 'add': false, 'append': false, '-m': true, '--message': true, '-F': true, '--file': true, '-f': false, '--force': false },
  stash: { 'push': false, 'save': false, '-m': true, '--message': true, '-u': false, '--include-untracked': false, '-k': false,
    '--keep-index': false, '-q': false, '--quiet': false },
  merge: { '-m': true, '--message': true, '--no-ff': false, '--ff-only': false, '--squash': false, '--no-edit': false, '-q': false, '--quiet': false },
  revert: { '--no-edit': false, '-n': false, '--no-commit': false }
};
// Checks args[k..] against an allow-list ({ flag: takesValue }). Short flags
// may be clustered (-am, -qm "msg", -mmsg) only when every letter is listed;
// a value-taking letter consumes the rest of the cluster or the next arg.
// Returns false on any unknown flag; otherwise the positional args seen.
// `--` stops parsing when dashDash is true, else returns false.
function parseOpts(args, k, opts, dashDash) {
  const pos = [];
  for (; k < args.length; k++) {
    const a = args[k];
    if (a === '--') { if (!dashDash) return false; pos.push(...args.slice(k + 1)); break; }
    if (!a.startsWith('-') || a === '-') { if (a === '-') return false; pos.push(a); continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (!(name in opts)) return false;
      if (!opts[name] && eq > 0) return false;           // value on a boolean flag
      if (opts[name] && eq < 0) k++;
      continue;
    }
    for (let i = 1; i < a.length; i++) {
      const f = '-' + a[i];
      if (!(f in opts)) return false;
      if (opts[f]) { if (i === a.length - 1) k++; break; }
    }
  }
  return pos;
}
function isGitData(args) {
  let k = 0;
  for (; k < args.length && args[k].startsWith('-'); k++) {
    if (!(args[k] in GIT_GLOBAL_OPTS)) return false;
    if (GIT_GLOBAL_OPTS[args[k]]) k++;
  }
  const opts = GIT_DATA_OPTS[args[k]];
  if (!opts) return false;
  // -F / --file other than stdin (-) reads a file into the message: not data.
  for (let j = k + 1; j < args.length && args[j] !== '--'; j++) {
    const a = args[j];
    if ((a === '-F' || a === '--file') && args[j + 1] !== '-') return false;
    if (/^--file=/.test(a) && a !== '--file=-') return false;
    if (/^-[^-]*F$/.test(a) && a !== '-F' && args[j + 1] !== '-') return false;   // -aF file
    if (/^-[^-]*F./.test(a) && !/^-[^-]*F-$/.test(a)) return false;               // -Ffile
  }
  return parseOpts(args, k + 1, opts, true) !== false;
}

// gh: only subcommands that send text to GitHub, each with the flags it may
// carry and how many positional args (a number, a tag, an endpoint). Flags
// that read files (--body-file, -F, --notes-file, --input, --template) or
// open an editor / browser are left out, so they switch the exemption off.
const GH_DENY = new Set(['alias', 'extension', 'extensions', 'ext', 'codespace', 'cs']);
const GH_COMMON = { '-R': true, '--repo': true };
const GH_TEXT = { '-t': true, '--title': true, '-b': true, '--body': true };
const GH_META = { '-a': true, '--assignee': true, '-l': true, '--label': true, '-m': true, '--milestone': true, '-p': true, '--project': true };
const GH_EDIT = { '--add-label': true, '--remove-label': true, '--add-assignee': true, '--remove-assignee': true, '--add-project': true,
  '--remove-project': true, '-m': true, '--milestone': true, '--remove-milestone': false };
const GH_COMMENT = { '-b': true, '--body': true, '--edit-last': false, '--create-if-none': false };
const GH_DATA = {
  'pr create': [0, { ...GH_TEXT, ...GH_META, '-B': true, '--base': true, '-H': true, '--head': true, '-d': false, '--draft': false,
    '-r': true, '--reviewer': true, '-f': false, '--fill': false, '--fill-first': false, '--fill-verbose': false, '--no-maintainer-edit': false, '--dry-run': false }],
  'pr edit': [1, { ...GH_TEXT, ...GH_EDIT, '-B': true, '--base': true, '--add-reviewer': true, '--remove-reviewer': true }],
  'pr comment': [1, GH_COMMENT],
  'pr review': [1, { '-a': false, '--approve': false, '-c': false, '--comment': false, '-r': false, '--request-changes': false, '-b': true, '--body': true }],
  'issue create': [0, { ...GH_TEXT, ...GH_META }],
  'issue edit': [1, { ...GH_TEXT, ...GH_EDIT }],
  'issue comment': [1, GH_COMMENT],
  'release create': [1, { '-t': true, '--title': true, '-n': true, '--notes': true, '-d': false, '--draft': false, '-p': false, '--prerelease': false,
    '--target': true, '--latest': false, '--generate-notes': false, '--verify-tag': false, '--discussion-category': true }],
  'release edit': [1, { '-t': true, '--title': true, '-n': true, '--notes': true, '--draft': false, '--prerelease': false,
    '--target': true, '--tag': true, '--latest': false, '--verify-tag': false, '--discussion-category': true }],
  'api': [1, { '-X': true, '--method': true, '-H': true, '--header': true, '-f': true, '--raw-field': true, '-F': true, '--field': true,
    '-q': true, '--jq': true, '--paginate': false, '--slurp': false, '-i': false, '--include': false, '--silent': false }]
};
function isGhData(args) {
  if (!args.length || GH_DENY.has(args[0])) return false;
  const key = args[0] === 'api' ? 'api' : args[0] + ' ' + (args[1] || '');
  const spec = GH_DATA[key];
  if (!spec) return false;
  const rest = args.slice(key.split(' ').length);
  const pos = parseOpts(rest, 0, { ...GH_COMMON, ...spec[1] }, false);
  if (pos === false || pos.length > spec[0]) return false;
  if (key === 'api') {
    if (pos.length !== 1 || /:\/\/|^\/\//.test(pos[0])) return false;   // a path or graphql, never a full URL / other host
    // -F/--field key=@file reads a file; any attached or separate value with @ after = switches off.
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      let v = null;
      if (a === '-F' || a === '--field') v = rest[k + 1] || '';
      else if (a.startsWith('--field=')) v = a.slice(8);
      else if (/^-[^-]/.test(a) && a.includes('F')) v = a.slice(a.indexOf('F') + 1) || rest[k + 1] || '';
      if (v !== null && /(^|=)@/.test(v)) return false;
    }
  }
  return true;
}

// True when the command only stores or prints its quoted arguments.
function isDataCommand(words) {
  if (!words.length) return false;
  const name = cmdName(words[0].text);
  const args = words.slice(1).map(x => x.text);
  if (name === 'echo' || name === 'grep' || name === 'egrep' || name === 'fgrep') return true;
  if (name === 'printf') return !args.some(a => /^-v/.test(a));        // printf -v expands its name argument
  if (name === 'rg') return !args.some(a => /^--pre/.test(a));
  if (name === 'git') return isGitData(args);
  if (name === 'gh') return isGhData(args);
  return false;
}
// Commands that only copy a quoted heredoc to stdout or a file.
const isHeredocSink = (words) => words.length > 0 && (['cat', 'tee'].includes(cmdName(words[0].text)) || isDataCommand(words));

// Words of one simple command, skipping redirection targets. A leading
// VAR=value assignment is reported, never skipped silently.
function commandWords(seg) {
  const words = []; let skipNext = false; let assigns = false;
  for (const tk of seg) {
    if (tk.t === 'redir') { skipNext = true; continue; }
    if (tk.t !== 'w') continue;
    if (skipNext) { skipNext = false; continue; }
    if (!words.length && ASSIGNMENT_RE.test(tk.text)) { assigns = true; continue; }
    words.push(tk);
  }
  return { words, assigns };
}

// Walk the token tree: collect candidate data ranges and executor sightings.
// exemptOK is false inside a substitution whose output feeds a non-data
// command (`foo "$(echo 'rm -rf /')"`): that output may be run, so nothing
// in it is exempt.
function scanTree(s, toks, acc, exemptOK = true) {
  const segs = [[]]; const piped = [false];
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    // name() { ...: a function definition can redefine a data command.
    if (tk.t === 'op' && tk.op === '(' && toks[k + 1] && toks[k + 1].t === 'op' && toks[k + 1].op === ')') acc.executor = true;
    if (tk.t === 'op') { segs.push([]); piped.push(tk.op === '|' || tk.op === '|&'); } else segs[segs.length - 1].push(tk);
  }
  for (let si = 0; si < segs.length; si++) {
    const seg = segs[si];
    const { words, assigns } = commandWords(seg);
    // Any VAR=value prefix can change how a "data" command behaves (GIT_* hooks).
    if (assigns) acc.executor = true;
    if (words.length && isIndirectCommand(s, words[0])) acc.executor = true;
    // gh alias / extension(s) / codespace run user-defined or remote code.
    // Checked at any word, so `{ gh ext …` / `then gh ext …` count too.
    if (words.some((w, i) => cmdName(w.text) === 'gh' && words[i + 1] && GH_DENY.has(words[i + 1].text))) acc.executor = true;
    if (piped[si] && words.length) {
      const flags = SAFE_PIPE_SINKS[cmdName(words[0].text)];
      if (!flags || words.slice(1).some(x => x.text.startsWith('-') && !flags.test(x.text))) acc.executor = true;
    }
    const data = exemptOK && isDataCommand(words);
    const sink = exemptOK && isHeredocSink(words);
    const positional = new Set(words.slice(1));
    for (const tk of seg) {
      if (tk.t === 'hd') {
        // Only quoted-delimiter heredocs are literal (other spellings set unsure).
        if (sink && tk.noExpand) acc.ranges.push([tk.bodyStart, tk.bodyEnd]);
        continue;
      }
      if (tk.t !== 'w') continue;
      if (/^(case|esac|select|coproc|\[\[)$/.test(tk.text) && !tk.quoted) acc.executor = true;   // not modelled
      const dataWord = data && tk.quoted && positional.has(tk);
      if (dataWord) {
        // Blank the word except its $( ) / backtick parts, which really run.
        let at = tk.start;
        for (const sb of tk.subs) { acc.ranges.push([at, sb.start]); at = sb.end; }
        acc.ranges.push([at, tk.end]);
      } else if (isExecutorWord(s, tk, tk === words[0])) acc.executor = true;
      for (const sb of tk.subs) scanTree(s, sb.toks, acc, dataWord);
    }
  }
  return acc;
}

// Render tokens as plain decoded shell text (quotes and escapes resolved,
// substitutions inlined as their own commands), with data words as Q.
function render(s, toks, dataWords, dataBodies, out) {
  for (const tk of toks) {
    if (tk.t === 'op') out.push(tk.op === '\n' ? ' ; ' : ` ${tk.op} `);
    else if (tk.t === 'redir') out.push(' ' + tk.op);
    else if (tk.t === 'hd') { if (!dataBodies.has(tk.bodyStart)) out.push(' ; ', s.slice(tk.bodyStart, tk.bodyEnd), ' ; '); }
    else {
      out.push(dataWords.has(tk.start) ? ' Q ' : ' ' + tk.text + ' ');
      for (const sb of tk.subs) { out.push(' ; '); render(s, sb.toks, dataWords, dataBodies, out); out.push(' ; '); }
    }
  }
  return out;
}

// The texts the danger rules run on: the raw command with data blanked out
// (the pre-#53 view minus data), and a decoded view that sees through quotes
// and escapes ("rm" -rf, c\at .env, curl x | 'sh', $'\x72m'). On any doubt
// (an executor anywhere, an unclosed quote, odd characters, a lexer error)
// no exemption applies and the raw command is checked whole.
function dangerViews(cmd) {
  try {
    const st = { unsure: ODD_CHARS_RE.test(cmd) };
    const { toks } = lexShell(cmd, 0, 'top', st);
    const acc = scanTree(cmd, toks, { ranges: [], executor: false });
    const exempt = !acc.executor && !st.unsure;
    const ranges = exempt ? acc.ranges.filter(([a, b]) => b > a) : [];
    let raw = cmd;
    if (ranges.length) {
      const chars = cmd.split('');
      for (const [a, b] of ranges) for (let k = a; k < b; k++) if (chars[k] !== '\n') chars[k] = k === a ? 'Q' : ' ';
      raw = chars.join('');
    }
    // Data words start exactly where a blanked range starts; heredoc bodies likewise.
    const starts = new Set(ranges.map(([a]) => a));
    const dataWords = new Set(); const dataBodies = new Set();
    const mark = (list) => {
      for (const tk of list) {
        if (tk.t === 'hd' && starts.has(tk.bodyStart) && tk.bodyEnd > tk.bodyStart) dataBodies.add(tk.bodyStart);
        if (tk.t !== 'w') continue;
        if (starts.has(tk.start)) dataWords.add(tk.start);
        for (const sb of tk.subs) mark(sb.toks);
      }
    };
    mark(toks);
    return [raw, render(cmd, toks, dataWords, dataBodies, []).join('')];
  } catch {
    return [cmd];
  }
}

function splitShellCommands(cmd) {
  // Split compound commands so flags on later programs do not attach to earlier ones.
  return String(cmd || '').split(/(?:&&|\|\||[|;])/).map(s => s.trim()).filter(Boolean);
}

function isForcePush(cmd) {
  // Short clusters containing f (-uf, -fu, -f), long --force / --force-with-lease, or +dest refspec.
  if (/(?:^|\s)(--force(?:-with-lease)?|-f\b|-[A-Za-z]*f[A-Za-z]*)\b/.test(cmd)) return true;
  if (/\bgit\b[^|;&]*\bpush\b[^|;&]*\s\+[^\s]+/.test(cmd)) return true;
  return false;
}

// rm is dangerous only when BOTH recursive and force flags are present on the
// same rm invocation (-rf, -fr, -r -f, --recursive --force).
function rmRecursiveForce(cmd) {
  for (const part of splitShellCommands(cmd)) {
    if (!/\brm\b/.test(part)) continue;
    const tokens = part.match(/(?:^|\s)(--?[A-Za-z-]+)/g) || [];
    let recursive = false, force = false;
    for (const raw of tokens) {
      const t = raw.trim();
      if (t.startsWith('--')) {
        if (t === '--recursive') recursive = true;
        if (t === '--force') force = true;
      } else {
        const letters = t.slice(1);
        if (/r/i.test(letters)) recursive = true;
        if (/f/i.test(letters)) force = true;
      }
    }
    if (recursive && force) return true;
  }
  return false;
}

function checkBashCommand(cmd) {
  if (!cmd) return { ok: true };
  // Protected-branch check: tokenizes the command (quote-aware), so quoted
  // message text never counts as a push while 'Main' / "HEAD:MAIN" still do.
  if (pushesProtectedBranch(cmd))
    return { ok: false, reason: 'PRs only — main/master is protected (kit git discipline). Push a feature branch and open a PR.' };
  // Force-push check: noQuotedSpans (quoted spans blanked) confirms an actual
  // unquoted `git ... push`; dequoted (quote characters stripped) is matched.
  const noQuotedSpans = cmd.replace(/'[^']*'|"[^"]*"/g, ' Q ');
  if (/\bgit\b[^|;&]*\bpush\b/.test(noQuotedSpans)) {
    const dequoted = cmd.replace(/['"]/g, '');
    if (isForcePush(dequoted))
      return { ok: false, reason: 'Force-push is blocked (kit git discipline).' };
  }
  // Danger rules (#53): quoted data is exempt, every way of running it is not.
  const views = dangerViews(cmd);
  if (views.some(rmRecursiveForce))
    return { ok: false, reason: 'Blocked: recursive force delete (kit safety rule).' };
  const hit = DANGEROUS.find(d => views.some(v => d.re.test(v)));
  if (hit) return { ok: false, reason: `Blocked: ${hit.name} (kit safety rule).` };
  return { ok: true };
}

const CONVENTIONAL_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: .+/;
const EXEMPT_RE = /^(Merge |Revert |fixup!|squash!|release)/;

function checkCommitMsg(msg, idPatternSource) {
  const firstLine = (msg || '').split(/\r?\n/)[0];
  if (EXEMPT_RE.test(firstLine)) return { ok: true, exempt: true, ids: [] };
  const problems = [];
  if (!CONVENTIONAL_RE.test(firstLine))
    problems.push('not Conventional Commits format (e.g. "feat(F12): add intake form")');
  const ids = ((msg || '').match(new RegExp(idPatternSource, 'gi')) || [])
    .map(id => id.toUpperCase().replace(/-/g, ''));
  if (ids.length === 0)
    problems.push('no F-ID / T-ID / BUG-### referenced (kit rule: commits cite the chain)');
  return { ok: problems.length === 0, ids, problems };
}

function checkPushRefs(stdinText) {
  const bad = (stdinText || '').split(/\r?\n/).filter(Boolean)
    .map(l => l.split(/\s+/)[2])
    .filter(ref => /^refs\/heads\//i.test(ref || '') && isProtectedBranch(ref));
  if (bad.length) return { ok: false, reason: 'PRs only — direct push to main/master is blocked (enforcement floor).' };
  return { ok: true };
}

module.exports = { checkBashCommand, checkCommitMsg, checkPushRefs, isProtectedBranch, pushesProtectedBranch };
