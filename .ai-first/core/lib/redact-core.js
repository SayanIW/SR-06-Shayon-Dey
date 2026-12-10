'use strict';

/**
 * Shared r7 redaction engine (client + Edge Function). Fail closed:
 * high-confidence format redactors first, then a residual risk score.
 * If residual risk remains, the whole prompt is dropped (withheld_risk).
 *
 * Vendor regexes in ./vendor/gitleaks-rules.js are ported from the
 * gitleaks default configuration (MIT, Copyright (c) 2019 Zachary Rice).
 * The license notice is in that file and in vendor/gitleaks-LICENSE.
 *
 * Deno loads vendors via side-effect import (they assign globalThis).
 * Node loads them via require() when this file is first evaluated.
 */

const RULES_V = 'r7';
const MAX_INPUT = 200 * 1024;
const MAX_TEXT = 4000;
const MAX_SCAN = 16 * 1024;
const BUDGET_MS = 80;

// Strict grammar: a short allowlisted label, never a payload. Unknown or
// data-like labels are rejected, not forwarded.
const PII_BAG_TYPES = new Set([
  'ssn', 'phone', 'email', 'pan', 'aadhaar', 'vin', 'plate', 'address',
  'dob', 'dl', 'iban', 'account', 'ifsc', 'postcode', 'zip', 'name', 'gstin', 'upi',
]);
const SECRET_BAG_TYPES = new Set([
  'credential', 'gitleaks', 'hex', 'signed_url', 'url_password', 'cli_password',
  'env_secret', 'kv', 'table', 'pem', 'uuid', 'card', 'b64_basic',
  'anthropic', 'sendgrid', 'aws_access_key', 'aws_secret', 'slack', 'slack_webhook',
  'discord_webhook', 'stripe', 'openai', 'github_pat', 'github_finegrain', 'npm',
  'huggingface', 'xai', 'google_api', 'jwt', 'azure_conn', 'azure_secret', 'gcp_id',
  'kept',
]);
const PASTE_BAG_TYPES = new Set(['fence', 'structured', 'path']);
const ALLOWED_LABELS = new Set([...PII_BAG_TYPES, ...SECRET_BAG_TYPES, ...PASTE_BAG_TYPES]);
const LABEL_GRAMMAR_RE = /^[a-z][a-z0-9_]{0,32}$/;
const LABEL_ALT = [...ALLOWED_LABELS].sort().join('|');
const PLACEHOLDER_RE = new RegExp('\\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):(?:' + LABEL_ALT + ')\\]|\\[PATH\\]', 'g');
const PLACEHOLDER_EXACT_RE = new RegExp('^(?:\\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):(?:' + LABEL_ALT + ')\\]|\\[PATH\\])$');
const SENTINEL_EXACT_RE = /^\uE000(?:PASTE:)?[A-Za-z0-9_]+\uE001$/;
const LOOSE_PLACEHOLDER_RE = /\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):([^\]]{1,80})\]/g;
const FUNCTION_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'from',
  'if', 'in', 'into', 'is', 'it', 'not', 'of', 'on', 'or', 'so', 'than',
  'that', 'the', 'then', 'this', 'to', 'was', 'were', 'with',
]);

function loadVendor(filename, key) {
  if (globalThis[key]) return globalThis[key];
  if (typeof require === 'function') {
    try { return require('./vendor/' + filename)[key]; } catch { /* Deno or missing */ }
  }
  return key === 'DICTIONARY' ? new Set() : [];
}

const GITLEAKS_RULES = loadVendor('gitleaks-rules.js', 'GITLEAKS_RULES') || [];
const DICTIONARY = loadVendor('wordlist.js', 'DICTIONARY') || new Set();

const COMPILED_GITLEAKS = [];
for (const r of GITLEAKS_RULES) {
  try {
    const flags = r.flags && r.flags.includes('g') ? r.flags : (r.flags || 'g') + (r.flags && r.flags.includes('g') ? '' : 'g');
    COMPILED_GITLEAKS.push({
      id: r.id,
      rx: new RegExp(r.re, flags),
      entropy: r.entropy,
      keywords: Array.isArray(r.keywords) ? r.keywords : [],
    });
  } catch { /* skip rules that cannot compile in JS */ }
}

const HTML_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'audio', 'b', 'base', 'bdi', 'bdo',
  'blockquote', 'body', 'br', 'button', 'canvas', 'caption', 'cite', 'code', 'col',
  'colgroup', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div',
  'dl', 'dt', 'em', 'embed', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html',
  'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link',
  'main', 'map', 'mark', 'menu', 'meta', 'meter', 'nav', 'noscript', 'object',
  'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'pre', 'progress',
  'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'section', 'select', 'slot',
  'small', 'source', 'span', 'strong', 'style', 'sub', 'summary', 'sup', 'svg',
  'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time',
  'title', 'tr', 'track', 'u', 'ul', 'var', 'video', 'wbr', 'path', 'g', 'circle',
  'rect', 'line', 'polyline', 'polygon', 'defs', 'use', 'clippath', 'lineargradient',
  'radialgradient', 'stop', 'symbol', 'text', 'tspan', 'ellipse',
]);

// Uppercase-only plate prefixes (US + common IN). Never case-folded: "as 2 of 3" and "In 2024" must stay.
const PLATE_REGIONS = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|AP|AN|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HP|HR|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB';

const CONFUSABLE_MAP = new Map();
(function fillConfusables() {
  const pairs = [
    ['а', 'a'], ['е', 'e'], ['о', 'o'], ['р', 'p'], ['с', 'c'], ['у', 'y'], ['х', 'x'],
    ['і', 'i'], ['ї', 'i'], ['ј', 'j'], ['ѕ', 's'], ['ԁ', 'd'], ['ԛ', 'q'], ['ԝ', 'w'],
    ['ѵ', 'v'], ['һ', 'h'], ['𝗈', 'o'],
    ['А', 'A'], ['В', 'B'], ['Е', 'E'], ['К', 'K'], ['М', 'M'], ['Н', 'H'], ['О', 'O'],
    ['Р', 'P'], ['С', 'C'], ['Т', 'T'], ['Х', 'X'], ['І', 'I'], ['Ј', 'J'], ['Ѕ', 'S'],
    ['α', 'a'], ['ε', 'e'], ['ι', 'i'], ['κ', 'k'], ['ν', 'v'], ['ο', 'o'], ['ρ', 'p'],
    ['τ', 't'], ['υ', 'y'], ['χ', 'x'], ['η', 'n'], ['γ', 'y'], ['μ', 'u'], ['ο', 'o'],
    ['Α', 'A'], ['Β', 'B'], ['Ε', 'E'], ['Ζ', 'Z'], ['Η', 'H'], ['Ι', 'I'], ['Κ', 'K'],
    ['Μ', 'M'], ['Ν', 'N'], ['Ο', 'O'], ['Ρ', 'P'], ['Τ', 'T'], ['Υ', 'Y'], ['Χ', 'X'],
  ];
  for (const [a, b] of pairs) CONFUSABLE_MAP.set(a, b);
})();

const CRED_WORD_RE = new RegExp(
  [
    'passwords?', 'passphrases?', 'passwd', 'pwd', 'secrets?', 'logins?',
    'credentials?', 'creds', 'tokens?', 'apikeys?', 'api[_-]?keys?',
    'pins?', 'otps?', 'auths?', 'bearer', 'private[_-]?keys?',
    'access[_-]?keys?', 'client[_-]?secrets?', 'authkeys?', 'session[_-]?keys?',
    'contraseñas?', 'contrasenias?', 'clave', 'claves', 'secreto', 'secretos',
    'passworts?', 'kennworts?', 'kennwoerter', 'geheimnis(?:ses|se)?',
    'mot[-_]?de[-_]?passe', 'mots[-_]?de[-_]?passe',
    'पासवर्ड', 'गुप्त', 'संकेतशब्द',
    'পাসওয়ার্ড', 'পাসওয়ার্ড', 'গোপন',
  ].join('|'),
  'i',
);

const CRED_PHRASE_RE = /(?:api\s+keys?|mot\s+de\s+passe|mots\s+de\s+passe|clé\s+secrète|clave\s+secreta)/gi;

const PII_KEY_RE = /\b(?:email|e-mail|mail|phone|mobile|cell|whatsapp|ssn|social|aadhaar|aadhar|pan|passport|dob|birth|address|addr|street|customer|applicant|invoice|iban|account(?:[-_ ]?(?:no|number|#))?|a\/c|routing|ifsc|gstin|gst|licen[cs]e|lic|name|first[-_]?name|last[-_]?name|full[-_]?name|ship[-_]?to|billing|naam|pata)\b/i;

const ENV_KEY_RE = /(?:API_?KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY|PRIVATE_KEY|PASSWORD|DB_PASS|DB_PASSWORD|CLIENT_SECRET|TOKEN|SECRET|PASSWD|PWD|PGPASSWORD)/i;

function foldDigits(s) {
  const map = {
    '\u0966': '0', '\u0967': '1', '\u0968': '2', '\u0969': '3', '\u096A': '4',
    '\u096B': '5', '\u096C': '6', '\u096D': '7', '\u096E': '8', '\u096F': '9',
    '\u0A66': '0', '\u0A67': '1', '\u0A68': '2', '\u0A69': '3', '\u0A6A': '4',
    '\u0A6B': '5', '\u0A6C': '6', '\u0A6D': '7', '\u0A6E': '8', '\u0A6F': '9',
    '\uFF10': '0', '\uFF11': '1', '\uFF12': '2', '\uFF13': '3', '\uFF14': '4',
    '\uFF15': '5', '\uFF16': '6', '\uFF17': '7', '\uFF18': '8', '\uFF19': '9',
    '\u00A0': ' ', '\u202F': ' ', '\u2009': ' ', '\u2007': ' ',
  };
  return String(s).replace(/[\u0966-\u096F\u0A66-\u0A6F\uFF10-\uFF19\u00A0\u202F\u2009\u2007]/g, (c) => map[c] || c);
}

function foldConfusables(s) {
  let out = '';
  for (const ch of s) out += CONFUSABLE_MAP.get(ch) || ch;
  return out;
}

function stripFormatChars(s) {
  // Cf = format (ZWSP, WJ, BOM, soft hyphen, bidi marks, ...). Also drop explicit extras.
  return s.replace(/\p{Cf}/gu, '').replace(/[\u00AD\u2060\uFEFF]/g, '');
}

function unescapePercent(s) {
  let prev = s;
  for (let i = 0; i < 2; i++) {
    const next = prev.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (next === prev) break;
    prev = next;
  }
  return prev;
}

function unescapeJson(s) {
  let prev = s;
  for (let i = 0; i < 3; i++) {
    const next = prev
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\(["'\\])/g, '$1');
    if (next === prev) break;
    prev = next;
  }
  return prev;
}

function stripPrivateUse(s) {
  // BMP private-use and the supplementary private-use planes, before any other step.
  return String(s).replace(/[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu, '');
}

function normalizeVisible(text) {
  const first = stripPrivateUse(String(text));
  const t = stripPrivateUse(unescapePercent(unescapeJson(stripFormatChars(foldDigits(first.normalize('NFKC'))))));
  return { text: t, folded: foldConfusables(t) };
}

function isAllowedLabel(label) {
  return LABEL_GRAMMAR_RE.test(label) && ALLOWED_LABELS.has(label);
}

function isDataLikeLabel(label) {
  const t = String(label || '');
  if (!t) return true;
  if (ALLOWED_LABELS.has(t) && LABEL_GRAMMAR_RE.test(t)) return false;
  if (/[0-9]/.test(t)) return true;
  if (/[A-Z]/.test(t)) return true;
  if (t.length > 24) return true;
  return !LABEL_GRAMMAR_RE.test(t);
}

function invalidPlaceholder(text) {
  LOOSE_PLACEHOLDER_RE.lastIndex = 0;
  let m;
  const src = String(text || '');
  while ((m = LOOSE_PLACEHOLDER_RE.exec(src))) {
    if (!isAllowedLabel(m[1]) || isDataLikeLabel(m[1])) return true;
  }
  return false;
}

function entropy(s) {
  if (!s) return 0;
  const freq = Object.create(null);
  for (const c of s) freq[c] = (freq[c] || 0) + 1;
  let e = 0;
  const n = s.length;
  for (const k of Object.keys(freq)) {
    const p = freq[k] / n;
    e -= p * Math.log2(p);
  }
  return e;
}

function isTimestamp14(d) {
  // YYYYMMDDhhmmss (14 digits). These can pass Luhn by chance.
  return /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(d);
}

function luhnOk(num) {
  const d = String(num).replace(/\D/g, '');
  if (d.length < 13 || d.length > 19) return false;
  if (d.length === 14 && isTimestamp14(d)) return false;
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
function verhoeffOk(num) {
  const d = String(num).replace(/\D/g, '');
  if (d.length !== 12) return false;
  let c = 0;
  const rev = d.split('').reverse();
  for (let i = 0; i < rev.length; i++) {
    c = VERHOEFF_D[c][VERHOEFF_P[i % 8][rev[i].charCodeAt(0) - 48]];
  }
  return c === 0;
}

function vinOk(s) {
  const v = String(s).replace(/[\s-]/g, '').toUpperCase();
  return v.length === 17 && /[A-Z]/.test(v) && /[0-9]/.test(v) && !/[IOQ]/.test(v);
}

function ibanOk(raw) {
  const s = String(raw).replace(/[\s-]/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const rearr = s.slice(4) + s.slice(0, 4);
  let expanded = '';
  for (const ch of rearr) {
    expanded += ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
  }
  let rest = 0;
  for (let i = 0; i < expanded.length; i++) {
    rest = (rest * 10 + (expanded.charCodeAt(i) - 48)) % 97;
  }
  return rest === 1;
}

function b64decode(s) {
  try {
    if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64').toString('utf8');
    if (typeof atob === 'function') return atob(s);
  } catch { /* ignore */ }
  return '';
}

function bagStore() {
  const counts = Object.create(null);
  function bag(type) {
    counts[type] = (counts[type] || 0) + 1;
    // Private-use sentinel so later passes do not treat "secret"/"key" in the
    // placeholder as a credential keyword.
    const typ = ALLOWED_LABELS.has(type) ? type : (PII_BAG_TYPES.has(type) ? 'name' : 'credential');
    return `\uE000${typ}\uE001`;
  }
  return { counts, bag };
}

function revealBags(s) {
  return String(s)
    .replace(/\uE000(SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):([A-Za-z0-9_]+)\uE001/g, '[$1:$2]')
    .replace(/\uE000PASTE:([A-Za-z0-9_]+)\uE001/g, '[PASTE:$1]')
    .replace(/\uE000PATH\uE001/g, '[PATH]')
    .replace(/\uE000([A-Za-z0-9_]+)\uE001/g, (_, typ) => {
      if (typ === 'PATH') return '[PATH]';
      if (PASTE_BAG_TYPES.has(typ)) return `[PASTE:${typ}]`;
      if (PII_BAG_TYPES.has(typ)) return `[PII:${typ}]`;
      return `[SECRET:${typ}]`;
    });
}

function protectPlaceholders(text) {
  return String(text).replace(PLACEHOLDER_RE, (m) => {
    if (m === '[PATH]') return '\uE000PATH\uE001';
    const mm = /^\[(SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):([A-Za-z0-9_]+)\]$/.exec(m);
    if (!mm || !isAllowedLabel(mm[2])) return m;
    // Colon-free sentinel so later assignment / keyword rules cannot split the label.
    if (mm[1] === 'PASTE' || PASTE_BAG_TYPES.has(mm[2])) return '\uE000PASTE:' + mm[2] + '\uE001';
    if (mm[2] === 'PATH') return '\uE000PATH\uE001';
    return '\uE000' + mm[2] + '\uE001';
  });
}

function insideOpaque(text, index) {
  const src = String(text || '');
  const from = src.lastIndexOf('\uE000', index);
  if (from >= 0) {
    const to = src.indexOf('\uE001', from);
    if (to >= index) return true;
  }
  const br = src.lastIndexOf('[', index);
  if (br >= 0) {
    const close = src.indexOf(']', br);
    if (close >= index && PLACEHOLDER_EXACT_RE.test(src.slice(br, close + 1))) return true;
  }
  return false;
}

function neutralizePlaceholders(s) {
  return String(s).replace(PLACEHOLDER_RE, ' ');
}

function stripPlaceholders(s) {
  return neutralizePlaceholders(s);
}

function startedAt(t0) { return (t0 && typeof t0 === 'object') ? t0.t : t0; }
function budgetOf(t0) { return (t0 && typeof t0 === 'object' && t0.ms != null) ? t0.ms : BUDGET_MS; }

function overBudget(t0) {
  return Date.now() - startedAt(t0) > budgetOf(t0);
}

function checkBudget(t0) {
  if (overBudget(t0)) {
    const err = new Error('budget');
    err.code = 'BUDGET';
    throw err;
  }
}

function applyRe(text, re, replacer, t0) {
  re.lastIndex = 0;
  if (!re.test(text)) { re.lastIndex = 0; return text; }
  re.lastIndex = 0;
  checkBudget(t0);
  return text.replace(re, (...args) => {
    checkBudget(t0);
    return replacer(...args);
  });
}

function isAllowedTag(name) {
  if (HTML_TAGS.has(String(name).toLowerCase())) return true;
  if (/^[A-Z][A-Za-z0-9]*$/.test(name)) return true;
  // Known-safe custom elements: kebab-case, unless the name itself looks like a secret/tool wrapper.
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(name)
      && !/(?:secret|token|password|credential|tool|ide|file|prompt|attach|context|env|system|reminder)/i.test(name)) {
    return true;
  }
  return false;
}

const WRAPPER_TAIL = 80;
const SHADOW = Symbol('shadow');

function processWrappers(text, counts, t0) {
  const tagRe = /<\/?([A-Za-z][\w:.-]*)\b[^>]{0,200}\/?>/g;
  const events = [];
  let m;
  while ((m = tagRe.exec(text))) {
    checkBudget(t0);
    const close = m[0].startsWith('</');
    const self = !close && /\/\s*>$/.test(m[0]);
    // TypeScript generics: Map<Foo_Bar>, Promise<X> — "<" is preceded by an identifier.
    // A ">" that ends the previous tag (`</ctx><url>`) is not an identifier (PR #87 review).
    const before = text.slice(Math.max(0, m.index - 1), m.index);
    const afterTag = events.length > 0 && events[events.length - 1].j === m.index;
    if (!close && !afterTag && /[A-Za-z0-9_>]/.test(before) && !HTML_TAGS.has(m[1].toLowerCase())) continue;
    events.push({ i: m.index, j: m.index + m[0].length, name: m[1], close, self });
  }
  const closes = new Map();
  for (let k = 0; k < events.length; k++) {
    if (!events[k].close) continue;
    const n = events[k].name.toLowerCase();
    if (!closes.has(n)) closes.set(n, []);
    closes.get(n).push(k);
  }
  const ptr = new Map();
  const reps = [];
  let ide = false;
  for (let k = 0; k < events.length; k++) {
    checkBudget(t0);
    const ev = events[k];
    if (ev.close || ev.self) continue;
    if (isAllowedTag(ev.name)) continue;
    const n = ev.name.toLowerCase();
    if (n === 'ide_selection' || n === 'ide-selection') ide = true;
    const arr = closes.get(n) || [];
    let p = ptr.get(n) || 0;
    while (p < arr.length && arr[p] <= k) p++;
    if (p < arr.length) {
      const c = events[arr[p]];
      reps.push({ start: ev.i, end: c.j });
      ptr.set(n, p + 1);
    } else {
      reps.push({ start: ev.i, end: text.length });
      ptr.set(n, p);
    }
    counts.wrapper = (counts.wrapper || 0) + 1;
  }
  if (!reps.length) return { text, ide_selection: ide };
  // BUG-013: nested or overlapping wrappers are merged into one span and removed whole. Skipping the
  // outer one left its tags and content behind, and the server's second pass quarantined the prompt.
  reps.sort((a, b) => a.start - b.start);
  const spans = [];
  for (const r of reps) {
    const last = spans[spans.length - 1];
    if (last && r.start < last.end) last.end = Math.max(last.end, r.end);
    else spans.push({ start: r.start, end: r.end });
  }
  let out = text;
  for (let k = spans.length - 1; k >= 0; k--) out = out.slice(0, spans[k].start) + ' ' + out.slice(spans[k].end);
  let shadow;
  // BUG-015: the same text with each removed span replaced by the end of its visible content, for the
  // shadow check in redact(). A span's content can hold the cue for a value before or after it
  // (`<ctx>password:</ctx>VALUE`), and removing the cue must not let the value through. Whitespace and
  // newlines are kept and nothing is padded, so line-start and KEY=value rules still match.
  // A newline before the tail keeps the text before it a separate token (and starts a line, as the
  // removed span did). Nothing is added after it: a value split by the boundary stays one token.
  shadow = text;
  const tails = [];
  const joins = [];
  for (let k = spans.length - 1; k >= 0; k--) {
    const inner = text.slice(spans[k].start, spans[k].end).replace(/<[^>]{0,200}>/g, '').replace(/[^\S\n]{2,}/g, ' ').replace(/\s*\n\s*/g, '\n');
    const tail = inner.slice(-WRAPPER_TAIL);
    const next = shadow.slice(spans[k].end);
    tails.push(tail);
    // a tail glued to the next text (`KEY=` + `VALUE`) forms one shadow token; remember both halves
    const a = /\S$/.test(tail) && /^\S/.test(next) ? (tail.match(/\S+$/) || [''])[0] : '';
    if (a) joins.push({ a, b: next.match(/^\S+/)[0] });
    shadow = shadow.slice(0, spans[k].start) + '\n' + tail + next;
  }
  return { text: out, ide_selection: ide, shadow, tails, joins };
}

function isStrongGitShaContext(text, start, hex) {
  const h = String(hex).toLowerCase();
  if (!/^[0-9a-f]+$/.test(h)) return false;
  // 32- and 64-char hex are key/checksum sized, never treated as a git SHA.
  if (h.length === 32 || h.length === 64) return false;
  const before = text.slice(Math.max(0, start - 80), start).toLowerCase();
  const after = text.slice(start + hex.length, start + hex.length + 20).toLowerCase();
  const gitCue = /\b(?:git|commit|sha|rev|head|oid|checkout|revert|rebase|cherry-pick|log|diff|show|reset|merge[d]?)\b/;
  if (h.length >= 7 && h.length <= 12) return true;
  if (h.length === 40 && (gitCue.test(before) || gitCue.test(after))) return true;
  return false;
}

function partsOfIdent(tok) {
  const t = String(tok).replace(/^[#$@]+/, '').replace(/[.,;:]+$/, '');
  const parts = t.split(/[_\-./]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
  return parts.map((p) => p.toLowerCase()).filter((p) => p && /[a-z]/.test(p));
}

function isOrdinaryWord(tok) {
  const t = String(tok).toLowerCase().replace(/[.?!,]+$/, '');
  if (!t || FUNCTION_WORDS.has(t) || TYPE_WORDS.has(t)) return true;
  if (DICTIONARY.has(t) || isDictIdent(tok)) return true;
  const stems = [];
  if (t.endsWith('ing') && t.length > 5) stems.push(t.slice(0, -3), t.slice(0, -3) + 'e', t.slice(0, -4));
  if (t.endsWith('ed') && t.length > 4) stems.push(t.slice(0, -2), t.slice(0, -1), t.slice(0, -2) + 'e');
  if (t.endsWith('es') && t.length > 4) stems.push(t.slice(0, -2));
  else if (t.endsWith('s') && !t.endsWith('ss') && t.length > 4) stems.push(t.slice(0, -1));
  return stems.some((st) => st.length >= 3 && DICTIONARY.has(st));
}

function isDictIdent(tok) {
  const parts = partsOfIdent(tok);
  if (!parts.length) return false;
  return parts.every((p) => p.length === 1 || DICTIONARY.has(p));
}

const TYPE_WORDS = new Set([
  'string', 'number', 'boolean', 'bool', 'object', 'undefined', 'null', 'any',
  'unknown', 'void', 'never', 'bigint', 'symbol', 'function', 'date', 'error',
  'promise', 'array', 'record', 'map', 'set', 'buffer', 'uint8array',
]);

function isIndicWord(tok) {
  const letters = String(tok).match(/\p{L}/gu) || [];
  if (!letters.length) return false;
  const indic = letters.filter((c) => /\p{Script=Devanagari}|\p{Script=Bengali}/u.test(c)).length;
  return indic / letters.length >= 0.8;
}

function isEnvRef(tok) {
  const t = String(tok).trim();
  if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(t)) return true;
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(t)) return true;
  if (/^process\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(t)) return true;
  if (/^os\.environ\[\s*['"][A-Za-z_][A-Za-z0-9_]*['"]\s*\]$/.test(t)) return true;
  return false;
}

function isFilePath(tok) {
  const t = String(tok);
  if (/^(?:\/|~\/|\.\/|\.\.\/|[A-Za-z]:[\\/])/.test(t)) return true;
  if (/\.(?:tsx?|jsx?|mjs|cjs|json|md|css|scss|html|vue|py|go|rs|java|kt|map|txt|ya?ml|toml|env|sql|sh|ps1|xml|lock|cfg|ini)$/i.test(t) && !/\s/.test(t)) return true;
  return false;
}

function isSlugOrPath(tok) {
  return isFilePath(tok);
}

function isModelOrVendorSlug(tok) {
  const t = String(tok);
  if (!/^[A-Za-z][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._/-]+)+$/.test(t) && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(t)) return false;
  const segs = t.split(/[/._-]+/).filter(Boolean);
  if (!segs.length) return false;
  if (segs.some((s) => s.length >= 12 && /[0-9]/.test(s))) return false;
  return segs.every((s) => DICTIONARY.has(s.toLowerCase()) || /^[A-Za-z]{1,16}$/.test(s) || /^v?\d+(?:\.\d+)*$/.test(s));
}

function isAssignedExempt(val) {
  if (!val) return true;
  const t = String(val).trim();
  if (isPlaceholder(t) || isEnvRef(val) || isFilePath(val)) return true;
  if (/^\uE000/.test(t) || /^\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):/.test(t) || t === '[PATH]') return true;
  return false;
}

function isKnownSafeShape(tok, text, start) {
  if (!tok) return true;
  if (PLACEHOLDER_EXACT_RE.test(tok) || SENTINEL_EXACT_RE.test(tok)) return true;
  if (isEnvRef(tok) || isFilePath(tok) || isModelOrVendorSlug(tok) || isIndicWord(tok)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tok)) return true;
  if (/^sha(?:1|256|384|512)[:\-]/i.test(tok)) return true;
  if (/^(?:\/|~\/|\.\/|\.\.\/|[A-Za-z]:[\\/])/.test(tok)) return true;
  if (/\/(?:[-A-Za-z0-9._]+)(?:\/[-A-Za-z0-9._]+)*\.[A-Za-z0-9]{1,4}$/.test(tok)) return true;
  if (/\.(?:tsx?|jsx?|mjs|cjs|json|md|css|scss|html|vue|py|go|rs|java|kt|map)$/i.test(tok)) return true;
  if (/^[A-Za-z0-9._-]+@v?\d+(?:\.\d+){1,4}\b/.test(tok)) return true;
  if (/^https?:\/\//i.test(tok) && !/[?&](?:token|sig|signature|key|password)=/i.test(tok)) {
    if (!/hooks\.slack|discord(?:app)?\.com\/api\/webhooks/i.test(tok)) return true;
  }
  if (isStrongGitShaContext(text, start, tok)) return true;
  if (isDictIdent(tok)) return true;
  if (/^v?\d+(?:\.\d+){1,4}(?:-[A-Za-z0-9.]+)?$/.test(tok)) return true;
  if (/^\d{1,4}$/.test(tok)) return true;
  return false;
}

function isSecretishValue(tok) {
  if (!tok) return false;
  if (isPlaceholder(tok) || isEnvRef(tok) || isSlugOrPath(tok) || isIndicWord(tok)) return false;
  if (TYPE_WORDS.has(tok.toLowerCase())) return false;
  if (/^\/[A-Za-z0-9._/~-]+$/.test(tok)) return false;
  if (isDictIdent(tok) && tok.length < 28 && !/[0-9]/.test(tok) && entropy(tok) < 4.2) return false;
  if (/^[A-Za-z][A-Za-z0-9_]*$/.test(tok) && isDictIdent(tok)) return false;
  if (tok.length >= 8 && entropy(tok) >= 3.2) return true;
  if (tok.length >= 6 && /[^A-Za-z]/.test(tok) && !/^(?:v?\d[\d.]{0,12}|true|false|null)$/i.test(tok)) return true;
  if (tok.length >= 8 && !DICTIONARY.has(tok.toLowerCase()) && !isDictIdent(tok)) return true;
  return false;
}

const PROVIDER_RULES = [
  { type: 'anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g },
  { type: 'sendgrid', re: /\bSG\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { type: 'aws_access_key', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
  { type: 'aws_secret', re: /(?<![A-Za-z0-9/+=-])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g, test: (m) => /[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9]/.test(m) && (m.includes('/') || entropy(m) >= 4.0) },
  { type: 'slack', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { type: 'slack_webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g },
  { type: 'discord_webhook', re: /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/g },
  { type: 'stripe', re: /\b(?:sk_live|sk_test|rk_live|rk_test|whsec)_[A-Za-z0-9]{16,}\b/g },
  { type: 'openai', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { type: 'github_pat', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g },
  { type: 'github_finegrain', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { type: 'npm', re: /\bnpm_[A-Za-z0-9]{20,}\b/g },
  { type: 'huggingface', re: /\bhf_[A-Za-z0-9]{20,}\b/g },
  { type: 'xai', re: /\bxai-[A-Za-z0-9]{20,}\b/g },
  { type: 'google_api', re: /\bAIza[A-Za-z0-9_-]{20,}\b/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { type: 'azure_conn', re: /\b(?:AccountKey|SharedAccessKey|DefaultEndpointsProtocol)=[^\s;]{8,}/gi },
  { type: 'azure_secret', re: /\b[A-Za-z0-9+/]{16,}~[A-Za-z0-9+/=._-]{8,}\b/g },
  { type: 'gcp_id', re: /\b(?:private_key_id|private-key-id)\s*[:=]\s*["']?[A-Za-z0-9_-]{8,}["']?/gi },
];

function redactProviders(text, bag, t0) {
  for (const rule of PROVIDER_RULES) {
    checkBudget(t0);
    text = applyRe(text, rule.re, (m) => {
      if (rule.test && !rule.test(m)) return m;
      if (rule.type === 'aws_secret' && isStrongGitShaContext(text, 0, m)) return m;
      return bag(rule.type);
    }, t0);
  }
  // PEM / PGP: through END, or through the end of the prompt if truncated.
  text = applyRe(text, /-----BEGIN [A-Z0-9 ]{3,60}-----[\s\S]*?(?:-----END [A-Z0-9 ]{3,60}-----|$)/g, () => bag('pem'), t0);
  return text;
}

function capNonspaceRuns(text, cap) {
  return String(text).replace(/[^\s]{513,}/g, (m) => m.slice(0, cap) + ' '.repeat(m.length - cap));
}

function redactGitleaks(text, bag, t0) {
  const source = capNonspaceRuns(text, 512);
  let out = source;
  const lower = source.toLowerCase();
  for (const r of COMPILED_GITLEAKS) {
    checkBudget(t0);
    const kws = r.keywords.filter((k) => String(k).length >= 3);
    if (kws.length && !kws.some((k) => lower.includes(String(k).toLowerCase()))) continue;
    r.rx.lastIndex = 0;
    out = applyRe(out, r.rx, (m) => {
      if (r.entropy != null && entropy(m) < r.entropy) return m;
      if (m.length < 8 && !/[/=+]/.test(m)) return m;
      if (isPlaceholder(m) || /\uE000/.test(m)) return m;
      const rhs = m.split(/[:=]/).slice(1).join('=').trim().replace(/^['"]|['"]$/g, '');
      if (rhs && (isEnvRef(rhs) || isPlaceholder(rhs))) return m;
      if (/process\.env\.[A-Za-z_][A-Za-z0-9_]*/.test(m) && !/=\s*['"]?(?!process\.env|\$)\S/.test(m)) return m;
      return bag('gitleaks');
    }, t0);
  }
  return out;
}

function redactSignedUrlsAndCli(text, bag, t0) {
  text = applyRe(text, /[?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|sig|signature|token)=([^&\s]+)/gi, (m, val) => {
    if (isPlaceholder(val) || isEnvRef(val)) return m;
    const i = m.indexOf('=');
    return m.slice(0, i + 1) + bag('signed_url');
  }, t0);
  text = applyRe(text, /\bsshpass\b(?:\s+\S+)*?\s+-p\s*(['"]?)([^\s'"]+)\1/g, (m, q, val) => {
    if (isPlaceholder(val) || isEnvRef(val) || /^(?:ssh|scp|rsync|bash|sh)$/i.test(val)) return m;
    const at = m.lastIndexOf(val);
    return at < 0 ? m : m.slice(0, at) + bag('cli_password') + m.slice(at + val.length);
  }, t0);
  // mysql -pSECRET (no space) — not the bare -p prompt flag.
  text = applyRe(text, /\bmysql(?:dump|admin|import|show|pump)?\b(?:\s+\S+)*?\s+-p(?!-)(\S+)/g, (m, val) => {
    if (isPlaceholder(val) || isEnvRef(val)) return m;
    const at = m.lastIndexOf(val);
    return at < 0 ? m : m.slice(0, at) + bag('cli_password') + m.slice(at + val.length);
  }, t0);
  text = applyRe(text, /\s(?:--password|--passwd|--pwd)(?:=|\s+)(['"]?)([^\s'"]+)\1/g, (m, q, val) => {
    if (isPlaceholder(val) || isEnvRef(val)) return m;
    const at = m.lastIndexOf(val);
    return at < 0 ? m : m.slice(0, at) + bag('cli_password') + m.slice(at + val.length);
  }, t0);
  text = applyRe(text, /(?:^|[\s;])(?:pw|PGPASSWORD)=([^\s]+)/g, (m, val) => {
    if (isPlaceholder(val) || isEnvRef(val)) return m;
    const at = m.lastIndexOf(val);
    return at < 0 ? m : m.slice(0, at) + bag('cli_password') + m.slice(at + val.length);
  }, t0);
  text = redactCliAuth(text, bag, t0);
  return text;
}

// Credentials passed as CLI auth flags (curl -u, http -a, redis-cli -a, ...), bare or quoted.
const CLI_FLAGS_BY_TOOL = (() => {
  const t = Object.create(null);
  const add = (names, flags, attached) => { for (const n of names) t[n] = { flags: new Set(flags), attached: !!attached }; };
  add(['curl', 'curl.exe'], ['-u', '--user', '--proxy-user', '-U', '--oauth2-bearer'], true);
  add(['wget'], ['--user', '--password', '--http-user', '--http-password', '--ftp-user', '--ftp-password', '--proxy-user', '--proxy-password']);
  add(['http', 'https', 'xh', 'xhs', 'httpie'], ['-a', '--auth']);
  add(['redis-cli'], ['-a', '--pass']);
  add(['mongosh', 'mongo', 'mongodump', 'mongorestore', 'mongoexport', 'mongoimport', 'mongostat'], ['-p', '--password'], true);
  add(['smbclient'], ['-U'], true);
  add(['sqlcmd', 'bcp'], ['-P']);
  add(['ldapsearch', 'ldapadd', 'ldapmodify', 'ldapdelete', 'ldappasswd'], ['-w']);
  add(['docker', 'podman', 'nerdctl', 'helm', 'skopeo', 'oras', 'crane', 'buildah', 'npm', 'yarn', 'pnpm', 'oc'], ['-p', '--password'], false);
  return t;
})();
const CLI_LOGIN_GATED = new Set(['docker', 'podman', 'nerdctl', 'helm', 'skopeo', 'oras', 'crane', 'buildah', 'npm', 'yarn', 'pnpm', 'oc']);
const CLI_GENERIC_FLAG_RE = /(?<![\w-])--(?:auth[-_]?token|authtoken|access[-_]?token|api[-_]?key|apikey|api[-_]?token|token|bearer(?:[-_]?token)?|secret|client[-_]?secret|secret[-_]?key|passphrase|auth|credentials?|password|passwd|pwd|key)(?:=|[ \t]+)(["']?)([^\s"']+)\1/gi;

function cliValueExempt(val, weak) {
  const v = String(val || '');
  if (!v || /^-/.test(v)) return true;
  if (isAssignedExempt(v)) return true;
  const parts = v.split(/[:%]/);
  if (parts.length > 1 && parts.every((x) => !x || isEnvRef(x) || isPlaceholder(x))) return true;
  if (weak && /^[\p{L}\p{M}]+$/u.test(v) && (DICTIONARY.has(v.toLowerCase()) || isOrdinaryWord(v) || TYPE_WORDS.has(v.toLowerCase()) || FUNCTION_WORDS.has(v.toLowerCase()))) return true;
  return false;
}

function redactCliAuth(text, bag, t0) {
  const toolRe = /(?:^|[\s;&|(])((?:curl(?:\.exe)?|wget|https?|xh|xhs|httpie|redis-cli|mongosh|mongo|mongodump|mongorestore|mongoexport|mongoimport|mongostat|smbclient|sqlcmd|bcp|ldap(?:search|add|modify|delete|passwd)|docker|podman|nerdctl|helm|skopeo|oras|crane|buildah|npm|yarn|pnpm|oc))(?=[\s]|$)/g;
  let out = '';
  let pos = 0;
  let m;
  toolRe.lastIndex = 0;
  while ((m = toolRe.exec(text))) {
    checkBudget(t0);
    const tool = m[1].toLowerCase();
    const begin = m.index + m[0].length - m[1].length;
    if (begin < pos) continue;
    const rest = text.slice(begin, begin + 4000);
    const endRel = rest.search(/(?<!\\)\n|;|\|\||&&|\|/);
    const chunk = endRel < 0 ? rest : rest.slice(0, endRel);
    const spec = CLI_FLAGS_BY_TOOL[tool];
    if (!spec) continue;
    if (CLI_LOGIN_GATED.has(tool) && !/\blogin\b/.test(chunk)) continue;
    const tokRe = /"[^"\n]*"|'[^'\n]*'|\S+/g;
    const toks = [];
    let tm;
    while ((tm = tokRe.exec(chunk))) toks.push({ t: tm[0], i: tm.index, j: tm.index + tm[0].length });
    const edits = [];
    const weak = tool !== 'curl' && tool !== 'curl.exe' && !/^https?$|^xhs?$|^httpie$/.test(tool);
    const valSpan = (tokText, base) => {
      let a = 0; let b = tokText.length;
      if (/^["']/.test(tokText) && tokText.length >= 2 && tokText[tokText.length - 1] === tokText[0]) { a = 1; b = tokText.length - 1; }
      return { val: tokText.slice(a, b), s: base + a, e: base + b };
    };
    for (let k = 0; k < toks.length; k++) {
      const tk = toks[k];
      let flag = null; let attachedVal = null;
      const bare = tk.t.replace(/^["']|["']$/g, '');
      if (spec.flags.has(bare)) flag = bare;
      else {
        const eq = /^(--[\w-]+)=(.*)$/.exec(bare);
        if (eq && spec.flags.has(eq[1])) { flag = eq[1]; attachedVal = eq[2]; }
        else if (spec.attached) {
          for (const f of spec.flags) {
            if (/^-[A-Za-z]$/.test(f) && bare.startsWith(f) && bare.length > 2 && bare[1] === f[1]) { flag = f; attachedVal = bare.slice(2); break; }
          }
        }
      }
      if (!flag) continue;
      let vs;
      if (attachedVal != null) {
        const off = tk.t.indexOf(attachedVal, tk.t.indexOf(flag) + flag.length - (flag.startsWith('--') ? 0 : 0));
        const stripped = attachedVal.replace(/^["']|["']$/g, '');
        if (cliValueExempt(stripped, weak)) continue;
        const o2 = tk.t.indexOf(stripped, tk.t.indexOf(flag) + flag.length);
        vs = { val: stripped, s: tk.i + (o2 < 0 ? off : o2), e: tk.i + (o2 < 0 ? off : o2) + stripped.length };
      } else {
        const nx = toks[k + 1];
        if (!nx) continue;
        vs = valSpan(nx.t, nx.i);
        if (cliValueExempt(vs.val, weak)) continue;
      }
      if (vs.e > vs.s) edits.push(vs);
    }
    if (!edits.length) continue;
    let rebuilt = '';
    let cur = 0;
    for (const ed of edits.sort((a, b) => a.s - b.s)) {
      rebuilt += chunk.slice(cur, ed.s) + bag('cli_password');
      cur = ed.e;
    }
    rebuilt += chunk.slice(cur);
    out += text.slice(pos, begin) + rebuilt;
    pos = begin + chunk.length;
    toolRe.lastIndex = pos;
  }
  if (pos) text = out + text.slice(pos);
  // Long auth flags on any tool: --auth-token VALUE, --api-key=VALUE, --client-secret VALUE.
  text = applyRe(text, CLI_GENERIC_FLAG_RE, (mm, q, val) => {
    if (cliValueExempt(val, true)) return mm;
    const at = mm.lastIndexOf(val);
    return at < 0 ? mm : mm.slice(0, at) + bag('cli_password') + mm.slice(at + val.length);
  }, t0);
  // openssl -pass pass:VALUE, and Authorization / API-key headers.
  text = applyRe(text, /(?<![\w-])-pass(?:in|out)?\s+pass:(\S+)/g, (mm, val) => {
    if (cliValueExempt(val, false)) return mm;
    const at = mm.lastIndexOf(val);
    return at < 0 ? mm : mm.slice(0, at) + bag('cli_password') + mm.slice(at + val.length);
  }, t0);
  text = applyRe(text, /\b(?:Proxy-)?Authorization\s*:\s*(?:(?:Bearer|Basic|Token|Digest|Bot|ApiKey)\s+)?([^\s"',;]{8,})|\b(?:X-(?:Api|Auth|Access)-(?:Key|Token)|Api-Key|Apikey)\s*:\s*([^\s"',;]{8,})/gi, (mm, v1, v2) => {
    const val = v1 || v2;
    if (cliValueExempt(val.replace(/["']+$/, ''), true)) return mm;
    const at = mm.lastIndexOf(val);
    return at < 0 ? mm : mm.slice(0, at) + bag('cli_password') + mm.slice(at + val.length);
  }, t0);
  return text;
}

function redactEnvSecrets(text, bag, t0) {
  // Lookbehind so the leading space or underscore is not consumed (N-r3-2).
  const envRe = /(?<=^|[\s,;|&'"{(\[])(?:API_?KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET_KEY|PRIVATE_KEY|PASSWORD|DB_PASS(?:WORD)?|CLIENT_SECRET|TOKEN|SECRET|PASSWD|PWD|PGPASSWORD)=([^\s,;]+)/gi;
  text = applyRe(text, envRe, (m, val) => {
    if (isAssignedExempt(val)) return m;
    const i = m.indexOf('=');
    return m.slice(0, i + 1) + bag('env_secret');
  }, t0);
  return text;
}

function redactCredentials(text, bag, folded, t0) {
  // Quoted or bare values after a credential keyword and an optional connector.
  // Connector is optional: "password hunter2", "pin 9173", "the secret is hunter2-xx".
  const wordRe = /(?<![\w-])(?:passwords?|passphrases?|passwd|pwd|secrets?|tokens?|pins?|otps?|credentials?|creds|apikeys?|contraseñas?|clave|secreto|passwort|kennwort|geheimnis|पासवर्ड|गुप्त|পাসওয়ার্ড|গোপন|mot\s+de\s+passe|api\s+keys?|\bpass\s+for|pass(?=\s+(?:hai|hain|he|h|है)\b))(?![\w-])/gi;
  // Walk folded text for keyword positions, redact in visible `text` (same indices).
  const src = folded || text;
  const parts = [];
  let last = 0;
  wordRe.lastIndex = 0;
  let m;
  while ((m = wordRe.exec(src))) {
    checkBudget(t0);
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 120);
    const visAfter = text.slice(m.index + m[0].length, m.index + m[0].length + 200);
    if (insideOpaque(text, m.index) || insideOpaque(src, m.index)) continue;
    if (m.index > 0 && (text[m.index - 1] === '[' || src[m.index - 1] === '[' || text[m.index - 1] === '\uE000' || src[m.index - 1] === '\uE000')) continue;
    if (/^\uE000/.test(visAfter.trim()) || /^\[(?:SECRET|PII):/.test(visAfter.trim())) continue;
    const connector = '(?:[:=]|is|are|equals|ist|es|hai|hain|est|igual|to)';
    const particle = '(?:\\b(?:hai|hain|he|ho|ka|ki|ko|ke)\\b|है|का|की|को|के|টা|হলো|হল)';
    const lead = '(?:\\s+' + particle + '){0,3}\\s*(?:(?:' + connector + ')\\s*)?';
    const qm = new RegExp('^' + lead + '([\'"`])([^\'"`]{3,256})\\1').exec(visAfter)
      || new RegExp('^' + lead + '([^\\s,;:{}()]{3,128})').exec(visAfter);
    const sent = visAfter.split(/[.\n]/)[0].slice(0, 200);
    const copula = new RegExp('(?:^|[\\s,;])(?:' + connector + ')\\s+([\'"`])([^\'"`]{3,256})\\1|(?:^|[\\s,;])(?:' + connector + ')\\s+([^\\s,;:{}()]{3,128})').exec(sent);
    const used = qm || copula;
    if (!used) continue;
    const quoted = used[1] && /['"`]/.test(used[1]) && used[2] != null;
    const val = quoted ? used[2] : (used[2] || used[1] || used[3]);
    if (!val) continue;
    if (isAssignedExempt(val)) continue;
    if (/^\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):/.test(String(val).trim())) continue;
    if (/^--/.test(val)) continue;
    const usedStr = String(used[0] || '');
    const hasConnector = quoted
      || new RegExp('(?:[:=]|\\bis\\b|\\bare\\b|\\bequals\\b|\\bist\\b|\\bes\\b|\\bhai\\b|\\bhain\\b|\\best\\b|\\bigual\\b|\\bto\\b|' + particle + ')', 'i').test(usedStr);
    // Bare "password authentication failed": letters only, no connector, not a value.
    if (!hasConnector && /^[\p{L}\p{M}]+$/u.test(val)) continue;
    const lowVal = String(val).toLowerCase();
    const lettersOnly = /^[\p{L}]+$/u.test(val);
    // Complaint phrases such as "पासवर्ड गलत" or "OTP गलत": an Indic-script word is never the value.
    if (/^[\p{L}\p{M}]+$/u.test(val) && isIndicWord(val)) continue;
    // Weak keyword ("pass hai ..."): only a value with a digit or symbol counts.
    if (/^pass$/i.test(m[0]) && /^[\p{L}\p{M}]+$/u.test(val)) continue;
    // Ordinary language words stay visible even after a connector ("otp: verify").
    // Anything with digits, symbols, or a non-dictionary token is still a value.
    if (lettersOnly && (FUNCTION_WORDS.has(lowVal) || TYPE_WORDS.has(lowVal) || isOrdinaryWord(val) || DICTIONARY.has(lowVal))) continue;
    const rel = used[0].indexOf(val);
    if (rel < 0) continue;
    const start = m.index + m[0].length + visAfter.indexOf(used[0]) + rel;
    const end = start + val.length;
    if (start < last) continue;
    parts.push(text.slice(last, start), bag('credential'));
    last = end;
  }
  if (last) text = parts.join('') + text.slice(last);
  text = applyRe(text, /\bpass\s+for\s+\S+\s+is\s+([^\s,;]{4,80})/gi, (m, pw) => {
    if (isPlaceholder(pw) || isEnvRef(pw)) return m;
    const at = m.lastIndexOf(pw);
    return at < 0 ? m : m.slice(0, at) + bag('credential') + m.slice(at + pw.length);
  }, t0);
  text = applyRe(text, /\b(?:login|user(?:name)?|creds?)\s+([A-Za-z0-9._-]+)\/([^\s,;]{4,80})/gi, (m, u, pw) => {
    if (isPlaceholder(pw) || isEnvRef(pw)) return m;
    if (!isSecretishValue(pw) && !/[^A-Za-z0-9]/.test(pw)) return m;
    const at = m.lastIndexOf(pw);
    return at < 0 ? m : m.slice(0, at) + bag('credential') + m.slice(at + pw.length);
  }, t0);
  // "license key <VALUE>", "activation code <VALUE>", "key <VALUE>": a qualifier or a long mixed value is enough.
  const keyValueOk = (v, min, needMixed) => {
    if (!v || v.length < min || isAssignedExempt(v) || isEnvRef(v) || isSlugOrPath(v)) return false;
    if (/^\[(?:SECRET|PII):/.test(v) || /^\uE000/.test(v)) return false;
    if (/^[\p{L}\p{M}]+$/u.test(v) && (DICTIONARY.has(v.toLowerCase()) || isOrdinaryWord(v) || isIndicWord(v))) return false;
    if (needMixed) return /[A-Za-z]/.test(v) && /\d/.test(v);
    return /\d/.test(v) || entropy(v) >= 3.4 || /^[A-Za-z0-9]{4,}(?:-[A-Za-z0-9]{3,}){2,}$/.test(v);
  };
  text = applyRe(text, /(?<![\w-])(?:licen[cs]e|product|serial|activation|registration|software|signing|encryption|master|secret|access|private|auth|api)[\s_-]+(?:key|code|token)(?![\w-])[ \t]*(?:(?:[:=]|is|was|hai|=>)[ \t]*)?(["'`]?)([^\s"'`,;()]{8,128})\1/gi, (m, q, v) => {
    if (!keyValueOk(v, 8, false)) return m;
    const at = m.lastIndexOf(v);
    return at < 0 ? m : m.slice(0, at) + bag('credential') + m.slice(at + v.length);
  }, t0);
  text = applyRe(text, /(?<![\w.-])keys?(?![\w-])[ \t]*(?:([:=]|is|was|hai)[ \t]*)?(["'`]?)([^\s"'`,;()]{8,128})\2/gi, (m, conn, q, v) => {
    if (!keyValueOk(v, conn ? 8 : 12, !conn)) return m;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(v)) return m;
    const at = m.lastIndexOf(v);
    return at < 0 ? m : m.slice(0, at) + bag('credential') + m.slice(at + v.length);
  }, t0);
  return text;
}

const UPI_HANDLES = 'okhdfcbank|okicici|oksbi|okaxis|ybl|ibl|axl|apl|upi|paytm|ptyes|ptsbi|pthdfc|ptaxis|sbi|hdfcbank|icici|axisbank|pnb|cnrb|fbl|ikwik|freecharge|jupiter|kotak|yesbank|barodampay|aubank|idfcfirst|idfcbank|indus|rbl|federal|postbank|unionbank|boi|cboi|okbizaxis|waicici|wahdfcbank|wasbi|waaxis|abfspay|airtel|jio|yapl|ezetap|slice|mairtel|dbs|tapicici|axisb|hsbc|citi|sc|ubi|uboi|rajgovhdfcbank|cmsidfc|centralbank|psb|dlb|kvb|kbl|cub|equitas|ujjivan|utbi|sib|tjsb|nsdl|lime|payzapp|myicici|eazypay|bandhan|ikwik|mbk|hdfcbankjd|timecosmos|naviaxis|niyoicici|supermoney|gpay|phonepe|bhim';

function redactPii(text, bag, t0) {
  text = applyRe(text, /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g, (m) => ibanOk(m) ? bag('iban') : m, t0);
  text = applyRe(text, /\b\d{3}-\d{2}-\d{4}\b/g, () => bag('ssn'), t0);
  // 9-digit national id after a cue, with optional separators. Bare 9-digit order ids stay.
  text = applyRe(text, /(?<![A-Za-z])(?:ssn|ss\s*#|ss\s+no\.?|soc(?:ial)?[\s.-]*sec(?:urity)?(?:[\s.-]*(?:number|num|nbr|no|#))?|social)[\s:#.=-]*(\d(?:[\s.-]*\d){8})(?!\d)/gi, (m, d) => {
    if (d.replace(/\D/g, '').length !== 9) return m;
    return m.replace(d, bag('ssn'));
  }, t0);
  text = applyRe(text, /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g, () => bag('pan'), t0);
  text = applyRe(text, /\b(?:\d{4}[\s-]\d{4}[\s-]\d{4})\b/g, (m) => {
    const d = m.replace(/\D/g, '');
    if (d.length === 12 && verhoeffOk(d)) return bag('aadhaar');
    return m;
  }, t0);
  text = applyRe(text, /(?:\b(?:aadhaa?r|uidai)\b[^\n]{0,24})(\d(?:[\s.-]*\d){11})\b/gi, (m, d) => {
    const digits = d.replace(/\D/g, '');
    if (digits.length !== 12) return m;
    return m.replace(d, bag('aadhaar'));
  }, t0);
  text = applyRe(text, /\b(?:\d[ -]*?){13,19}\b/g, (m) => (luhnOk(m) ? bag('card') : m), t0);
  // Emails, including obfuscated "name [at] host [dot] tld".
  text = applyRe(text, /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g, (m) => (/^git@/i.test(m) ? m : bag('email')), t0);
  // UPI virtual payment addresses: handle@psp (no TLD), by well-known PSP handle or after a payment cue.
  text = applyRe(text, new RegExp('(?<![\\w.@-])[A-Za-z0-9][A-Za-z0-9._-]{1,60}@(?:' + UPI_HANDLES + ')(?![\\w@-])', 'gi'), () => bag('upi'), t0);
  text = applyRe(text, /\b(?:upi|vpa|gpay|google\s*pay|phone\s*pe|phonepe|paytm|bhim)(?:\s+(?:id|address|handle))?\b[\s:=#-]{0,4}([A-Za-z0-9][A-Za-z0-9._-]{1,60}@[a-z][a-z0-9]{1,24})(?![\w@.-])/gi, (m, v) => m.replace(v, bag('upi')), t0);
  text = applyRe(text, /\b[A-Za-z0-9._%+-]+\s*(?:\[|\()?at(?:\]|\))?\s*[A-Za-z0-9.-]+\s*(?:\[|\()?dot(?:\]|\))?\s*[A-Za-z]{2,24}\b/gi, () => bag('email'), t0);
  // Phones: international +cc, NANP (no cue), or an explicit phone cue. Bare 10-digit order ids stay.
  text = applyRe(text, /\+[1-9](?:[\s-]?\d){6,14}\b/g, (m) => (m.replace(/\D/g, '').length >= 8 ? bag('phone') : m), t0);
  text = applyRe(text, /(?:\+?1[\s.-]*)?\(?[2-9]\d{2}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, () => bag('phone'), t0);
  text = applyRe(text, /(?<![\w)])\([2-9]\d{2}\)\s*\d{3}[\s.-]?\d{4}(?!\d)/g, () => bag('phone'), t0);
  // Indian mobiles after a number cue, any digit grouping, optional +91 / 0 prefix.
  text = applyRe(text, /(?<![\p{L}\p{N}])(?:phone|ph|mobile|mob|cell|whatsapp|tel|call|contact|number|num|no\.?|nambar|नंबर|नम्बर|নম্বর|फोन|फ़ोन|ফোন|संपर्क|मोबाइल|মোবাইল)(?![A-Za-z])[^\n\d]{0,24}?((?:\+?91[\s.-]*|0)?[6-9](?:[\s.-]?\d){9})(?!\d)/giu, (m, num) => (num.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '').length === 10 ? m.replace(num, bag('phone')) : m), t0);
  text = applyRe(text, /(?:\b(?:phone|mobile|whatsapp|tel|cell|call(?:\s+\w+){0,3}\s+on))\s*[:#-]?\s*(\+?\d[\d\s()-]{7,18}\d)/gi, (m, num) => m.replace(num, bag('phone')), t0);
  // 10-digit mobiles with a mid separator (5+5 / 6+4), cue-scoped so order ids stay.
  text = applyRe(text, /(?:\b(?:phone|mobile|whatsapp|tel|cell|mob))\b[:\s#-]*([6-9]\d{4}[\s-]\d{5})\b/gi, (m, num) => m.replace(num, bag('phone')), t0);
  text = applyRe(text, /\b(?:0[1-9]\d{8,10})\b/g, (m, offset, src) => {
    const before = src.slice(Math.max(0, offset - 24), offset).toLowerCase();
    if (/\b(?:phone|mobile|whatsapp|tel|cell|call|on)\b/.test(before)) return bag('phone');
    if (/^\s*0[17]\d{8,9}$/.test(m)) return bag('phone');
    return m;
  }, t0);
  // Driver licence / date of birth: a short cue, then a value of the matching class.
  text = applyRe(text, /\b(?:[A-Z]{2}\s+)?(?:d\/?l|licen[cs]e|lic)\b\s*[:#.-]*\s*([A-Z0-9]+(?:[\s-][A-Z0-9]+)?)/gi, (m, v) => {
    const compact = v.replace(/[\s-]/g, '');
    if (compact.length < 5 || compact.length > 15) return m;
    if (!/\d/.test(compact)) return m;
    return m.replace(v, bag('dl'));
  }, t0);
  const month = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const dobLead = '(?:\\b(?:dob|d\\.o\\.b\\.?|birth(?:date|day)?|date[ -]?of[ -]?birth|born(?:\\s+on)?|jan(?:a)?m[ -]?tith?i|janmdin)\\b|(?:जन्म\\s*तिथि|जन्मतिथि|जन्मदिन|জন্ম\\s*তারিখ|জন্মতারিখ|জন্মদিন))(?:\\s*(?:is|was|on|hai|ko|ka|की|है|:))*\\s*';
  const dobVal = '(\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}|' + month + '\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?[\\s/-]+(?:of\\s+)?' + month + '[\\s/-]+\\d{2,4})';
  text = applyRe(text, new RegExp(dobLead + dobVal + '\\b', 'gi'), (m, d) => m.replace(d, bag('dob')), t0);
  // Accounts: 9-18 digits with optional separators, after an account cue.
  text = applyRe(text, /\b(?:A\/?[Cc]|acct|account(?:\s+(?:no|number|#))?)\b[:\s#.-]*(\d(?:[\s.-]*\d){8,17})\b/gi, (m, d) => {
    const n = d.replace(/\D/g, '');
    if (n.length < 9 || n.length > 18) return m;
    return m.replace(d, bag('account'));
  }, t0);
  text = applyRe(text, /\b(?:IFSC(?:\s+code)?)\b[:\s#-]*([A-Z]{4}0[A-Z0-9]{6})\b/gi, (m, v) => m.replace(v, bag('ifsc')), t0);
  text = applyRe(text, /\b([A-Z]{4}0[A-Z0-9]{6})\b/g, (m, offset, src) => {
    const win = src.slice(Math.max(0, offset - 40), offset + m.length + 16);
    if (/\b(?:IFSC|A\/?[Cc]|acct|account)\b/i.test(win) || /\uE000account\uE001/.test(win)) return bag('ifsc');
    return m;
  }, t0);
  // Street address, optionally including the following city, state and ZIP / postcode.
  const suffix = '(?:Street|St\\.?|Road|Rd\\.?|Avenue|Ave\\.?|Lane|Ln\\.?|Drive|Dr\\.?|Boulevard|Blvd\\.?|Parkway|Pkwy\\.?|Way|Circle|Cir\\.?|Court|Ct\\.?|Place|Pl\\.?|Highway|Hwy\\.?)';
  const unit = '(?:\\s+(?:Apt|Ste|Suite|Unit|#)\\s*[A-Za-z0-9-]+)?';
  const street = '\\d{1,5}[A-Za-z]?\\s+(?:[NSEW]|North|South|East|West)\\.?\\s+[A-Z][A-Za-z0-9.\u0027]+(?:\\s+[A-Z][A-Za-z0-9.\u0027]+)*\\s+' + suffix + unit
    + '|\\d{1,5}[A-Za-z]?\\s+[A-Z][A-Za-z0-9.\u0027]+(?:\\s+[A-Z][A-Za-z0-9.\u0027]+)*\\s+' + suffix + unit;
  const usTail = '(?:[,]?\\s+[A-Z][A-Za-z]+(?:\\s+[A-Z][A-Za-z]+)*)?(?:[,]?\\s+[A-Z]{2})(?:\\s+\\d{5}(?:-\\d{4})?)?';
  const ukTail = '(?:[,]?\\s+[A-Z][A-Za-z]+(?:\\s+[A-Z][A-Za-z]+)*)?(?:[,]?\\s+[A-Z]{1,2}\\d[A-Z0-9]?\\s*\\d[A-Z]{2})';
  const pinTail = '(?:[,]?\\s+[A-Z][A-Za-z]+(?:\\s+[A-Z][A-Za-z]+)*)?(?:[,]?\\s+\\d{6})';
  text = applyRe(text, new RegExp('\\b(?:' + street + ')(?:' + usTail + '|' + ukTail + '|' + pinTail + ')?\\b', 'g'), () => bag('address'), t0);
  text = applyRe(text, new RegExp('\\bP\\.?\\s*O\\.?\\s*Box\\s+\\d{1,8}(?:' + usTail + '|' + pinTail + ')?\\b', 'gi'), () => bag('address'), t0);
  // Honorific + capitalised name tokens ("Mrs. Anita Rao", "Dr Sunil Kumar", "Shri Mohan Das").
  text = applyRe(text, /(?<![A-Za-z])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Shri|Smt|Sri|Shrimati|Kumari)\.?[ \t]+([A-Z][a-z'\u2019-]{1,20}(?:[ \t]+[A-Z][a-z'\u2019-]{1,20}){0,3})(?![A-Za-z])/g, (m, nm) => {
    if (nm.split(/\s+/).every((w) => DICTIONARY.has(w.toLowerCase()) || FUNCTION_WORDS.has(w.toLowerCase()))) return m;
    return m.replace(nm, bag('name'));
  }, t0);
  // GST identifier: 15-char state + PAN + entity + Z + check.
  text = applyRe(text, /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, () => bag('gstin'), t0);
  // Remnants after a partial address or other PII bag: city/state/ZIP or a UK postcode.
  text = applyRe(text, /(?:\uE000(?:address|phone|ssn|email|name)\uE001)((?:[,\s]+[A-Z][a-z]+){0,3}[,\s]+(?:[A-Z]{2}\s+\d{5}(?:-\d{4})?|[A-Z]{1,2}\d[A-Z0-9]?\s*\d[A-Z]{2}|\d{5}(?:-\d{4})?))/g, (m) => bag('address'), t0);
  return text;
}

function redactVins(text, bag, t0) {
  text = applyRe(text, /\b[A-HJ-NPR-Z0-9]{17}\b/gi, (m) => (vinOk(m) ? bag('vin') : m), t0);
  text = applyRe(text, /\b(?:[A-HJ-NPR-Za-hj-npr-z0-9](?:[\s-]*)){17}\b/g, (m, offset, src) => {
    if (!vinOk(m) || !/[\s-]/.test(m)) return m;
    const before = src.slice(Math.max(0, offset - 24), offset).toLowerCase();
    if (!/\b(?:vin|vehicle)\b/.test(before)) return m;
    return bag('vin');
  }, t0);
  // After a VIN cue, accept a 17-char typed value even if the check digit is wrong (I/O/Q etc.).
  text = applyRe(text, /\b(?:vin|vehicle)\b[:\s-]*([A-Za-z0-9][A-Za-z0-9\s-]{14,22}[A-Za-z0-9])/gi, (m, v) => {
    const compact = v.replace(/[\s-]/g, '');
    if (compact.length === 17) return m.replace(v, bag('vin'));
    return m;
  }, t0);
  return text;
}

function redactPlates(text, bag, t0) {
  const cue = /\b(?:plate|rego|registration|vehicle|car|van|truck|dl|licence|license|tag)\b/i;
  const re = new RegExp('\\b(?:' + PLATE_REGIONS + ')(?:[ -]?[A-Z]{1,3})?[ -]?\\d{1,4}(?:[ -]?[A-Z]{1,3})?\\b', 'g');
  text = applyRe(text, re, (m, offset, src) => {
    const before = src.slice(Math.max(0, offset - 40), offset).toLowerCase();
    if (cue.test(before)) return bag('plate');
    if (/^(?:AP|AN|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HP|HR|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB)(?:[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{3,4})$/.test(m)) return bag('plate');
    return m;
  }, t0);
  // Cue-scoped forms: lowercase IN, Bharat series, US mixed plates.
  text = applyRe(text, /\b(?:plate|rego|registration|vehicle|car|van|truck|tag)\b[:\s-]*([A-Za-z]{2}[\s-]?\d{1,2}[\s-]?[A-Za-z]{1,3}[\s-]?\d{3,4})\b/g, (m, v) => m.replace(v, bag('plate')), t0);
  text = applyRe(text, /\b(?:plate|rego|registration|vehicle|car|tag)\b[:\s-]*(\d{2}[\s-]?BH[\s-]?\d{3,4}[\s-]?[A-Z]{1,2})\b/gi, (m, v) => m.replace(v, bag('plate')), t0);
  text = applyRe(text, /\b(?:plate|rego|registration|vehicle|car|tag)\b[:\s-]*([A-Z0-9]{5,8})\b/g, (m, v) => {
    if (/[A-Z]/.test(v) && /\d/.test(v)) return m.replace(v, bag('plate'));
    return m;
  }, t0);
  return text;
}

function redactUuids(text, bag, t0) {
  const re = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
  text = applyRe(text, re, (m, offset, src) => {
    const win = src.slice(Math.max(0, offset - 40), offset + m.length + 40).toLowerCase();
    if (CRED_WORD_RE.test(win) || /\b(?:secret|password|token|key|credential)\b/.test(win)) return bag('uuid');
    return m;
  }, t0);
  return text;
}

function redactHexNearSecret(text, bag, t0) {
  const re = /\b[0-9a-f]{24,64}\b/gi;
  text = applyRe(text, re, (m, offset, src) => {
    const hex = m.toLowerCase();
    if (/^sha(?:1|256|384|512)[:\-]/i.test(src.slice(Math.max(0, offset - 8), offset) + m)) return m;
    const win = src.slice(Math.max(0, offset - 48), offset + m.length + 8).toLowerCase();
    if (/\bsha(?:1|256|384|512)\b/.test(win) && (m.length === 64 || m.length === 32)) return m;
    const secretCue = CRED_WORD_RE.test(win) || /\b(?:secret|password|token|key|private_key_id|hmac|webhook|salt|signing|deploy\s+key|x-signature|signature)\b/.test(win);
    if (secretCue) return bag('hex');
    if (isStrongGitShaContext(src, offset, hex)) return m;
    if (m.length === 32 || m.length === 64 || m.length === 40) return bag('hex');
    return m;
  }, t0);
  return text;
}

function redactPaths(text, counts, bag, t0) {
  const re = /(?:^|[\s"'`=(])((?:~|\/(?:home|Users)|[A-Za-z]:\\Users)\\?[/\\][^\s"'`)]{1,180})/g;
  text = applyRe(text, re, (all, p) => {
    const prefix = all.slice(0, all.length - p.length);
    counts.path = (counts.path || 0) + 1;
    return prefix + '\uE000PATH\uE001';
  }, t0);
  return text;
}

function redactBase64UserPass(text, bag, t0) {
  // Require padding or a +/ so we do not leave a trailing "=" out of the match
  // (a "\\b" sits between the last body character and "=").
  const re = /\b[A-Za-z0-9+/]{16,}(?:={1,2}|[+/][A-Za-z0-9+/]{0,80}={0,2})(?![A-Za-z0-9+/=])/g;
  text = applyRe(text, re, (m) => {
    const d = b64decode(m);
    if (d && /^[^\s:]{1,128}:[^\s]{3,256}$/.test(d)) return bag('b64_basic');
    return m;
  }, t0);
  return text;
}

function redactUrlEncodedPass(text, bag, t0) {
  // Any URI scheme (postgresql, mongodb+srv, redis(s), https, …), before the email rule can claim user:pass@host.
  text = applyRe(text, /[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:([^@\s]+)@/gi, (m, pw) => {
    if (isPlaceholder(pw) || isEnvRef(pw)) return m;
    const at = m.lastIndexOf(pw);
    return at < 0 ? m : m.slice(0, at) + bag('url_password') + m.slice(at + pw.length);
  }, t0);
  text = applyRe(text, /(?:\?|&)(?:password|passwd|pwd|pass|secret|token)=([^&\s]+)/gi, (m, val) => {
    if (isPlaceholder(val) || isEnvRef(val)) return m;
    const i = m.indexOf('=');
    return m.slice(0, i + 1) + bag('url_password');
  }, t0);
  return text;
}

function redactJsonKv(text, bag, t0) {
  const re = /(["'])(DB_PASS(?:WORD)?|PASSWORD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY|CLIENT_SECRET|PWD|PASSWD|private_key_id)\1\s*:\s*(["'])([^\3]{3,256})\3/gi;
  text = applyRe(text, re, (m, q1, k, q2, v) => {
    if (isPlaceholder(v) || isEnvRef(v)) return m;
    return m.replace(q2 + v + q2, q2 + bag('kv') + q2);
  }, t0);
  return text;
}

function redactKvBlocks(text, bag, t0) {
  // Last line of a block may have no trailing newline. The value is the rest of the line
  // so a surname after a first name is not left behind.
  const lineRe = /^(?:[-*]\s+)?(?:["']?)([A-Za-z_][\w.-]*)(?:["']?)\s*[:=]\s*(?:["']?)([^\s,;#"'][^\n]*?)(?:["']?)\s*$/gm;
  text = applyRe(text, lineRe, (m, k, v) => {
    checkBudget(t0);
    if (ENV_KEY_RE.test(k) || CRED_WORD_RE.test(k) || PII_KEY_RE.test(k) || /^(?:pw|pass|pwd|db_pass|private_key_id)$/i.test(k)) {
      const val = String(v).trim().replace(/[,'"]+$/, '');
      const first = val.split(/\s+/)[0];
      if (isPlaceholder(val) || isPlaceholder(first) || isEnvRef(first)) return m;
      if (TYPE_WORDS.has(first.toLowerCase())) return m;
      if (/^\//.test(first) || (isKnownSafeShape(first, m, 0) && !PII_KEY_RE.test(k))) return m;
      if (!isSecretishValue(first) && !looksLikeName(val) && !PII_KEY_RE.test(k) && !/^\d{4,8}$/.test(first)) return m;
      const piiOnly = PII_KEY_RE.test(k) && !ENV_KEY_RE.test(k) && !CRED_WORD_RE.test(k);
      if (piiOnly && !/\d{7,}/.test(val.replace(/[\s.-]/g, ''))) {
        // Config / code values under a PII-looking key stay: `name: lead-sync`, `address: 0.0.0.0`, `phone: z.string()`.
        const firstBare = first.replace(/^["'`]+|["'`,;:.]+$/g, '');
        if (isCodeLikeValue(firstBare) || /\w\(/.test(val) || /^[a-z]/.test(first) && val.split(/\s+/).every((w) => {
          const lw = w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
          return !lw || DICTIONARY.has(lw) || FUNCTION_WORDS.has(lw) || TYPE_WORDS.has(lw) || isCodeLikeValue(w);
        })) return m;
      }
      const at = m.indexOf(val);
      if (at < 0) return m;
      const ck = PII_KEY_RE.test(k) ? cueKind(k.toLowerCase(), null) : null;
      return m.slice(0, at) + bag(PII_KEY_RE.test(k) ? (ck || (/mail/i.test(k) ? 'email' : 'name')) : 'kv');
    }
    return m;
  }, t0);
  return text;
}

function redactMarkdownTables(text, bag, t0) {
  const lines = text.split('\n');
  let changed = false;
  const isSep = (ln) => /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(ln);
  const isTrigger = (ln) => PII_KEY_RE.test(ln) || CRED_WORD_RE.test(ln) || /\bdb_pass\b|\bpwd\b|\bpassword\b|\bsecret\b/i.test(ln);
  for (let i = 0; i < lines.length; i++) {
    checkBudget(t0);
    if (!/\|/.test(lines[i])) continue;
    if (!isTrigger(lines[i]) && !(i > 0 && /\|/.test(lines[i - 1]) && isTrigger(lines[i - 1]))) continue;
    let start = i;
    while (start > 0 && /\|/.test(lines[start - 1])) start--;
    let end = i;
    while (end + 1 < lines.length && /\|/.test(lines[end + 1])) end++;
    const header = start;
    for (let j = start; j <= end; j++) {
      if (isSep(lines[j]) || j === header) continue;
      lines[j] = lines[j].replace(/(\|\s*)([^|\n]+)/g, (mm, p, cell) => {
        if (/^\s*:?-+:?\s*$/.test(cell)) return mm;
        const v = cell.trim();
        if (!v || isPlaceholder(v)) return mm;
        if (!isSecretishValue(v) && !PII_KEY_RE.test(v) && !isTrigger(v) && !isTrigger(lines[j])) {
          // still redact the cell if this row itself has a secret key
          if (!isTrigger(lines[j])) return mm;
        }
        changed = true;
        return p + bag('table');
      });
    }
    i = end;
  }
  return changed ? lines.join('\n') : text;
}

function applyPastes(text, pastes, t0) {
  // Fenced blocks over 15 lines become a paste.
  text = text.replace(/```[\w+-]*\n([\s\S]*?)```/g, (m, body) => {
    checkBudget(t0);
    const n = body.split(/\n/).length;
    if (n >= 15) {
      pastes.push({ kind: 'fence', lines: n });
      return '\uE000PASTE:fence\uE001';
    }
    return m;
  });
  // Structured JSON-ish / Python-dict records. Single or double quotes.
  const recKey = '(?:customer_email|email|invoice_id|account|password|secret|name|phone|mobile|ssn|address|first_name|last_name)';
  // Quoted or bare keys, so JSON, Python dicts, and JS objects all count.
  const recRe = new RegExp('\\{[^{}]{0,400}(?:["\']' + recKey + '["\']|\\b' + recKey + '\\b)\\s*:[^{}]{0,400}\\}', 'gi');
  const recs = text.match(recRe);
  if (recs && recs.length >= 1) {
    const keysIn = (rec) => (rec.match(new RegExp('(?:["\']' + recKey + '["\']|\\b' + recKey + '\\b)\\s*:', 'gi')) || []).length;
    // Two or more records, one large blob, or one record with two identifier keys.
    if (recs.length >= 2 || (recs[0] && recs[0].length > 80) || recs.some((rec) => keysIn(rec) >= 2)) {
      pastes.push({ kind: 'structured', n: recs.length });
      text = text.replace(recRe, '\uE000PASTE:structured\uE001');
    }
  }
  return text;
}

function tokenize(s) {
  const out = [];
  const re = /\uE000(?:PASTE:)?[A-Za-z0-9_]+\uE001|\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):[A-Za-z][A-Za-z0-9_]{0,32}\]|\[PATH\]|[\p{L}\p{M}\p{N}_$#./@+-]+/gu;
  let m;
  while ((m = re.exec(s))) out.push({ t: m[0], i: m.index, j: m.index + m[0].length });
  return out;
}

function isPlaceholder(tok) {
  return PLACEHOLDER_EXACT_RE.test(tok) || SENTINEL_EXACT_RE.test(tok);
}

function isCredToken(t) {
  if (isPlaceholder(t)) return false;
  return /^(?:passwords?|passphrases?|passwd|pwd|secrets?|logins?|credentials?|creds|tokens?|apikeys?|api[_-]?keys?|pins?|otps?|auths?|bearer|private[_-]?keys?|access[_-]?keys?|client[_-]?secrets?|authkeys?|session[_-]?keys?|contraseñas?|contrasenias?|clave|claves|secreto|secretos|passworts?|kennworts?|kennwoerter|geheimnis(?:ses|se)?|mot[-_]?de[-_]?passe|पासवर्ड|गुप्त|संकेतशब्द|পাসওয়ার্ড|গোপন)$/i.test(t);
}

function credentialKeywordNearSecret(folded, visible, t0) {
  const toks = tokenize(folded);
  for (let i = 0; i < toks.length; i++) {
    checkBudget(t0);
    if (isPlaceholder(toks[i].t)) continue;
    const low = toks[i].t.toLowerCase();
    const isCred = isCredToken(low);
    if (!isCred && low !== 'api' && low !== 'mot') continue;
    // "api key" two-token
    let credEnd = i;
    if (low === 'api' && toks[i + 1] && /^keys?$/i.test(toks[i + 1].t)) credEnd = i + 1;
    if (low === 'mot' && toks[i + 1] && /^de$/i.test(toks[i + 1].t) && toks[i + 2] && /^passe$/i.test(toks[i + 2].t)) credEnd = i + 2;
    for (let j = Math.max(0, i - 6); j <= Math.min(toks.length - 1, credEnd + 6); j++) {
      if (j >= i && j <= credEnd) continue;
      const t = toks[j].t;
      if (isPlaceholder(t)) continue;
      if (FUNCTION_WORDS.has(t.toLowerCase()) || TYPE_WORDS.has(t.toLowerCase())) continue;
      if (isKnownSafeShape(t, visible, toks[j].i)) continue;
      // Residual risk needs a value-shaped token (digits/symbols or mixed high entropy),
      // not a nearby ordinary word, env reference, or error-message noun.
      if (isEnvRef(t) || isSlugOrPath(t) || isIndicWord(t)) continue;
      if (/^[A-Za-z]+$/.test(t)) continue;
      const mixed = /[A-Z]/.test(t) && /[a-z]/.test(t) && /[0-9]/.test(t);
      const symbolic = /[0-9]/.test(t) && /[^A-Za-z0-9]/.test(t) && t.length >= 6;
      if (mixed || symbolic || (t.length >= 10 && entropy(t) >= 3.8 && /[0-9]/.test(t))) return true;
    }
  }
  return false;
}

function remainingHighEntropyToken(text, t0) {
  const toks = tokenize(text);
  for (const tk of toks) {
    checkBudget(t0);
    const t = tk.t;
    if (isPlaceholder(t)) continue;
    if (t.length < 20) continue;
    if (isKnownSafeShape(t, text, tk.i)) continue;
    const mixed = /[A-Z]/.test(t) && /[a-z]/.test(t) && /[0-9]/.test(t);
    const classes = /[A-Za-z]/.test(t) && /[0-9]/.test(t) && /[^A-Za-z0-9]/.test(t);
    if (mixed || classes || (t.length >= 20 && entropy(t) >= 3.8 && !isDictIdent(t))) return true;
  }
  return false;
}

function looksLikeName(v) {
  const m = /^[A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})+$/.exec(String(v).trim());
  if (!m) return false;
  const parts = v.trim().split(/\s+/);
  return parts.some((p) => !DICTIONARY.has(p.toLowerCase()));
}

function remainingPiiTable(text, t0) {
  const lines = text.split('\n');
  function piiCell(v) {
    if (!v || isPlaceholder(v) || /^\s*:?-+:?\s*$/.test(v)) return false;
    return looksLikeName(v) || /@/.test(v) || isPlaceholder(v) === false && (
      /^\+?\d[\d\s-]{7,}$/.test(v) || /(?:SECRET:|email|phone|plate|pan|ssn)/i.test(v)
      || (isSecretishValue(v) && v.length >= 6)
    );
  }
  for (let i = 0; i < lines.length; i++) {
    checkBudget(t0);
    const line = lines[i];
    // Pipe tables only, or two-or-more similarly comma/tab-delimited rows (CSV).
    if (/\|/.test(line) && (PII_KEY_RE.test(line) || CRED_WORD_RE.test(line) || /\bdb_pass\b/i.test(line))) {
      for (let j = i + 1; j < lines.length && /\|/.test(lines[j]); j++) {
        for (const c of lines[j].split('|')) {
          if (piiCell(c.trim()) && !isPlaceholder(c.trim()) && isSecretishValue(c.trim())) return true;
        }
      }
    }
    if ((line.match(/,/g) || []).length >= 1 && i + 1 < lines.length && (lines[i + 1].match(/,/g) || []).length >= 1) {
      const rows = [];
      for (let j = i; j < lines.length && (lines[j].match(/,/g) || []).length >= 1; j++) rows.push(lines[j]);
      const shortCells = (row) => row.split(',').every((c) => {
        const t = c.trim();
        return t.length <= 48 && t.split(/\s+/).length <= 4 && !/[.?!]$/.test(t);
      });
      if (rows.length >= 2 && rows.every(shortCells)) {
        let hits = 0;
        for (const row of rows) {
          if (row.split(',').some((c) => looksLikeName(c) || /@/.test(c) || /(?:SECRET|PII):email/.test(c) || piiCell(c.trim()))) hits++;
        }
        if (hits >= 2) return true;
      }
    }
  }
  return false;
}

function remainingNameOrAddress(text, folded, t0) {
  const lines = folded.split('\n');
  const vis = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    checkBudget(t0);
    const line = lines[i];
    if (!PII_KEY_RE.test(line) && !/\b(?:ship(?:ping)?|bill(?:ing)?|customer|from\s+(?:accounts|billing|hr|sales|support|payroll))\b/i.test(line)) continue;
    if (/[A-Z][a-z]+\s+[A-Z][a-z]+/.test(vis[i] || line) && !isPlaceholder(vis[i] || '')) {
      // Two adjacent dictionary words in title case are a team or role title, not a personal name.
      const names = (vis[i] || line).match(/\b[A-Z][a-z]{1,20}\s+[A-Z][a-z]{1,20}\b/g) || [];
      for (const n of names) {
        const [a, b] = n.split(/\s+/);
        if (!DICTIONARY.has(a.toLowerCase()) || !DICTIONARY.has(b.toLowerCase())) return true;
      }
    }
    if (/\b\d{1,5}[A-Za-z]?\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+(?:Street|St\.?|Road|Rd\.?|Avenue|Ave\.?|Lane|Ln\.?|Drive|Dr\.?|Boulevard|Blvd\.?)\b/.test(vis[i] || line)) return true;
  }
  return false;
}

function residualRisk(text, folded, t0) {
  checkBudget(t0);
  if (credentialKeywordNearSecret(folded, text, t0)) return 'cred_proximity';
  if (remainingHighEntropyToken(text, t0)) return 'entropy_token';
  if (remainingPiiTable(text, t0)) return 'pii_table';
  if (remainingNameOrAddress(text, folded, t0)) return 'pii_line';
  return null;
}

function cap(text, origLen) {
  if (text.length <= MAX_TEXT) return text;
  return text.slice(0, MAX_TEXT) + '…';
}


const CUE_VALUE_N = 6;
const NAME_ADDR_CUES = /^(?:name|first[-_]?name|last[-_]?name|full[-_]?name|applicant|customer|address|addr|street|shipping|billing|naam|pata)$/i;
const ID_CUES = /^(?:licen[cs]e|lic|dl|dob|birth|ssn|social|aadhaar|aadhar|pan|gst|gstin|mobile|phone|cell|account|acct|ifsc|passport)$/i;
const HINGLISH_CUE_RE = /^(?:नाम|पता|নাম|ঠিকানা)$/;
const LOOSE_NAME_CUES = /^(?:customer|applicant|shipping|billing)$/i;
const CUE_PARTICLE = /^(?:hai|hain|he|ho|ka|ki|ko|ke|is|are|h|है|का|की|को|কে|টা|হলো|হল|:|=)$/i;

function cueKind(tok, prev) {
  const t = String(tok || '');
  const low = t.toLowerCase();
  if (NAME_ADDR_CUES.test(low) || low === 'naam' || low === 'pata') return /address|addr|street|shipping|billing|pata/.test(low) ? 'address' : 'name';
  if (ID_CUES.test(low) || HINGLISH_CUE_RE.test(t)) {
    if (/phone|mobile|cell/.test(low)) return 'phone';
    if (/ssn|social/.test(low)) return 'ssn';
    if (/aadhaar|aadhar/.test(low)) return 'aadhaar';
    if (/dob|birth/.test(low)) return 'dob';
    if (/gstin|gst/.test(low)) return 'gstin';
    if (/account|acct|ifsc/.test(low)) return 'account';
    if (/licen|lic|^dl$/.test(low)) return 'dl';
    if (/pan/.test(low)) return 'pan';
    return /पता|ঠিকানা/.test(t) ? 'address' : 'name';
  }
  if (low === 'po' && prev === null) return null;
  if (low === 'box' && prev && /^p\.?o\.?$/i.test(prev)) return 'address';
  if (low === 'a' && prev === null) return null;
  if ((low === 'c' || low === 'c.') && prev && /^a\/?$/i.test(prev)) return 'account';
  return null;
}

// Values that are code or configuration, not a person or a place: IPs, versions, slugs, calls, type names.
function isCodeLikeValue(tok) {
  const t = String(tok);
  if (/^v?\d+(?:\.\d+){1,3}(?:[-+][\w.]+)?$/.test(t)) return true;
  if (/[()=<>{}\[\]]|=>|::/.test(t)) return true;
  if (/^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+$/.test(t)) return true;
  if (/^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(t)) return true;
  if (/^(?:localhost|null|none|undefined|nil|true|false)$/i.test(t)) return true;
  return false;
}

function cueValueOk(tok, kind, ctx) {
  if (!tok || isPlaceholder(tok) || isAssignedExempt(tok) || isIndicWord(tok)) return false;
  if (FUNCTION_WORDS.has(tok.toLowerCase()) || TYPE_WORDS.has(tok.toLowerCase()) || CUE_PARTICLE.test(tok)) return false;
  const digits = tok.replace(/\D/g, '');
  if (kind === 'phone') return digits.length >= 8 && digits.length <= 15;
  if (kind === 'ssn') return digits.length === 9;
  if (kind === 'aadhaar') return digits.length === 12;
  if (kind === 'account') return digits.length >= 9 && digits.length <= 18;
  if (kind === 'gstin') return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(tok.replace(/\s+/g, ''));
  if (kind === 'dob') return /(?:\d{1,4}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(tok);
  if (kind === 'dl') return /[A-Za-z0-9]/.test(tok) && /\d/.test(tok) && tok.replace(/[\s-]/g, '').length >= 5 && tok.replace(/[\s-]/g, '').length <= 15;
  if (kind === 'pan') return /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(tok);
  if (kind === 'name' || kind === 'address') {
    if (/^(?:plate|rego|registration|vehicle|vin|email|mail|phone|mobile|cell|ssn|pan|dob|licence|license)$/i.test(tok)) return false;
    if (isCodeLikeValue(tok)) return false;
    if (/^[A-Z]{2,}$/.test(tok)) return false;
    if (kind === 'address' && /[0-9]/.test(tok) && tok.length >= 2) return true;
    if (/^[A-Z][A-Za-z.'-]+$/.test(tok) && tok.length >= 2) {
      // A loose cue or no connector needs a non-dictionary word ("customer Success" stays).
      if ((ctx && (ctx.loose || !ctx.conn)) && DICTIONARY.has(tok.toLowerCase().replace(/[^a-z]/g, ''))) return false;
      return true;
    }
    if (looksLikeName(tok)) return true;
    return false;
  }
  // Generic identifier cue: any non-trivial value.
  if (digits.length >= 6) return true;
  if (tok.length >= 4 && !DICTIONARY.has(tok.toLowerCase())) return true;
  return false;
}

function redactCueFamily(text, bag, t0) {
  const lines = text.split('\n');
  let changed = false;
  for (let li = 0; li < lines.length; li++) {
    checkBudget(t0);
    const line = lines[li];
    const toks = tokenize(line);
    for (let i = 0; i < toks.length; i++) {
      const prev = i > 0 ? toks[i - 1].t : null;
      let kind = cueKind(toks[i].t, null);
      if (!kind && prev) kind = cueKind(toks[i].t, prev);
      if (!kind) continue;
      // Skip 0-2 particles / connectors, then take a value within N tokens.
      let found = -1;
      const nameAddr = kind === 'name' || kind === 'address';
      const loose = LOOSE_NAME_CUES.test(toks[i].t);
      let conn = false;
      let skipped = 0;
      for (let j = i + 1; j < toks.length && j <= i + CUE_VALUE_N; j++) {
        const t = toks[j].t;
        if (CUE_PARTICLE.test(t) || /^(?:number|no|num|#|code|id|is|are|of|:|=)$/i.test(t)) {
          if (CUE_PARTICLE.test(t) || /^(?:is|are)$/i.test(t)) conn = true;
          continue;
        }
        if (nameAddr) {
          if (/[:=]/.test(line.slice(toks[j - 1].j, toks[j].i))) conn = true;
          if (cueValueOk(t, kind, { conn, loose })) { found = j; break; }
          // Only function words may sit between a name/address cue and its value.
          if (FUNCTION_WORDS.has(t.toLowerCase()) && ++skipped <= 2) continue;
          break;
        }
        if (cueValueOk(t, kind)) { found = j; break; }
        // Stop at sentence punctuation already excluded from tokens; a later cue will pick up.
        if (NAME_ADDR_CUES.test(t) || ID_CUES.test(t) || /^(?:plate|vin|email|rego)$/i.test(t)) break;
      }
      if (found < 0) continue;
      if (kind === 'name' || kind === 'address') {
        const start = toks[found].i;
        const rest = line.slice(start).trim();
        if (!rest || isPlaceholder(rest)) continue;
        const words = rest.split(/\s+/);
        const onlyDict = words.length >= 1 && words.every((w) => {
          const k = w.replace(/[^\p{L}]/gu, '').toLowerCase();
          return !k || DICTIONARY.has(k) || FUNCTION_WORDS.has(k);
        }) && !/[0-9]/.test(rest);
        if (onlyDict && kind === 'name') continue;
        // The span runs while tokens still look like part of a name or an address;
        // a function word, a particle or (for names) a dictionary word ends it.
        let endTok = found;
        const addrWord = /^(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|court|ct|place|pl|apt|suite|ste|unit|floor|block|sector|nagar|colony|near|opp|opposite|behind|marg|chowk|city|state)$/i;
        while (endTok + 1 < toks.length && endTok - found < 12) {
          const nt = toks[endTok + 1].t;
          const nl = nt.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
          if (!nl || isPlaceholder(nt) || CUE_PARTICLE.test(nt) || FUNCTION_WORDS.has(nl) || TYPE_WORDS.has(nl)) break;
          if (isIndicWord(nt) || isCodeLikeValue(nt)) break;
          const digitTok = /[0-9]/.test(nt);
          const capTok = /^[A-Z]/.test(nt);
          const dict = DICTIONARY.has(nl);
          if (kind === 'address') {
            if (dict && !addrWord.test(nl) && !/[0-9]/.test(line.slice(toks[found].i, toks[endTok + 1].j))) break;
          } else if (!capTok && !digitTok && dict) break;
          endTok++;
        }
        lines[li] = line.slice(0, start) + bag(kind) + line.slice(toks[endTok].j);
        changed = true;
        break;
      }
      let endTok = found;
      if (kind === 'dob') {
        const datePart = /^(?:\d{1,4},?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;
        while (endTok + 1 < toks.length && datePart.test(toks[endTok + 1].t)) endTok++;
      }
      const before = line.slice(0, toks[found].i);
      const after = line.slice(toks[endTok].j);
      lines[li] = before + bag(kind) + after;
      changed = true;
      break;
    }
  }
  return changed ? lines.join('\n') : text;
}

function redactLeadCsv(text, bag, t0) {
  const lines = text.split('\n');
  let changed = false;
  const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z]/g, '');
  const nameKeys = new Set(['first', 'firstname', 'given', 'givenname', 'last', 'lastname', 'surname', 'fullname', 'name', 'applicant', 'customer']);
  const piiKeys = {
    email: 'email', mail: 'email', eemail: 'email',
    phone: 'phone', mobile: 'phone', cell: 'phone',
    ssn: 'ssn', social: 'ssn', aadhaar: 'aadhaar', aadhar: 'aadhaar',
    pan: 'pan', address: 'address', addr: 'address', dob: 'dob',
    gstin: 'gstin', gst: 'gstin', account: 'account', ifsc: 'ifsc',
  };
  for (let i = 0; i < lines.length; i++) {
    checkBudget(t0);
    const line = lines[i];
    if ((line.match(/,/g) || []).length < 1) continue;
    const headers = line.split(',').map((c) => c.trim());
    if (headers.length < 2 || headers.some((h) => h.length > 40)) continue;
    const nameIdx = [];
    const piiIdx = [];
    headers.forEach((h, idx) => {
      const k = norm(h);
      if (nameKeys.has(k)) nameIdx.push(idx);
      else if (piiKeys[k]) piiIdx.push([idx, piiKeys[k]]);
    });
    if (!nameIdx.length && !piiIdx.length) continue;
    // A header row is short cue words, not a prose sentence.
    if (!headers.every((h) => h.split(/\s+/).length <= 3)) continue;
    let j = i + 1;
    for (; j < lines.length; j++) {
      checkBudget(t0);
      const row = lines[j];
      if ((row.match(/,/g) || []).length < 1) break;
      const cells = row.split(',');
      if (cells.length < 2) break;
      if (!cells.every((c) => c.trim().length <= 48 && c.trim().split(/\s+/).length <= 4)) break;
      for (const idx of nameIdx) {
        if (!cells[idx] || !cells[idx].trim() || isPlaceholder(cells[idx].trim())) continue;
        cells[idx] = cells[idx].replace(/[^,]+/, () => bag('name'));
        changed = true;
      }
      for (const [idx, typ] of piiIdx) {
        if (!cells[idx] || !cells[idx].trim() || isPlaceholder(cells[idx].trim())) continue;
        cells[idx] = cells[idx].replace(/[^,]+/, () => bag(typ));
        changed = true;
      }
      lines[j] = cells.join(',');
    }
    i = Math.max(i, j - 1);
  }
  return changed ? lines.join('\n') : text;
}

function redact(input, opts = {}) {
  const t0 = { t: Date.now(), ms: opts.budgetMs != null ? opts.budgetMs : BUDGET_MS };
  try {
    if (input == null) return { ok: true, text: '', redactions: {}, pastes: [] };
    if (!opts.skipCap && String(input).length > MAX_INPUT) return { ok: false, reason: 'too_large' };
    const { counts, bag } = bagStore();
    const pastes = [];
    if (invalidPlaceholder(String(input))) {
      return { ok: false, reason: 'withheld_risk', risk: 'placeholder' };
    }
    // The shadow pass reads text that is already normalized; normalizing again is not idempotent (BUG-009).
    const norm = opts[SHADOW] ? { text: String(input) } : normalizeVisible(String(input));
    if (invalidPlaceholder(norm.text)) {
      return { ok: false, reason: 'withheld_risk', risk: 'placeholder' };
    }
    // BUG-009: the normalized text (NFKC, escapes decoded, invisible characters removed) is what is
    // sent, so record that it changed: a shorter text is never left unexplained. The count is the
    // length difference, at least 1 when the text changed at the same length.
    const raw = String(input);
    if (norm.text !== raw) counts.normalized = Math.max(1, Math.abs(raw.length - norm.text.length));
    let text = norm.text.length > MAX_SCAN ? norm.text.slice(0, MAX_SCAN) : norm.text;
    // Well-formed allowlisted placeholders are already-redacted values.
    // Turn them into opaque sentinels before any rule pass so an assignment
    // RHS like password=[SECRET:kept] cannot be split on the label colon.
    text = protectPlaceholders(text);
    const wrap = processWrappers(text, counts, t0);
    text = wrap.text;
    text = applyPastes(text, pastes, t0);
    text = redactProviders(text, bag, t0);
    text = redactGitleaks(text, bag, t0);
    text = redactSignedUrlsAndCli(text, bag, t0);
    text = redactEnvSecrets(text, bag, t0);
    text = redactUrlEncodedPass(text, bag, t0);
    text = redactBase64UserPass(text, bag, t0);
    text = redactJsonKv(text, bag, t0);
    text = redactKvBlocks(text, bag, t0);
    text = redactMarkdownTables(text, bag, t0);
    // Re-fold after replacements so keyword indices stay aligned with visible text.
    let folded = foldConfusables(text);
    text = redactCredentials(text, bag, folded, t0);
    text = redactPii(text, bag, t0);
    text = redactCueFamily(text, bag, t0);
    text = redactLeadCsv(text, bag, t0);
    text = redactVins(text, bag, t0);
    text = redactPlates(text, bag, t0);
    text = redactUuids(text, bag, t0);
    text = redactHexNearSecret(text, bag, t0);
    text = redactPaths(text, counts, bag, t0);
    if (Array.isArray(opts.ownEmails)) {
      for (const em of opts.ownEmails) {
        if (em && text.includes(em)) text = text.split(em).join(bag('email'));
      }
    }
    checkBudget(t0);
    folded = foldConfusables(text);
    const risk = residualRisk(text, folded, t0);
    if (risk) {
      return { ok: false, reason: 'withheld_risk', risk, redactions: counts, pastes, text: '', ide_selection: wrap.ide_selection };
    }
    // BUG-015 shadow check: redact the text again with the end of each removed wrapper kept. If that
    // pass withholds, or redacts a token this output still has, a cue lived inside a wrapper: withhold.
    if (wrap.shadow != null && !opts[SHADOW]) {
      const withhold = (risk) => ({ ok: false, reason: 'withheld_risk', risk, redactions: counts, pastes, text: '', ide_selection: wrap.ide_selection });
      const sh = redact(revealBags(wrap.shadow), { ...opts, skipCap: true, [SHADOW]: true, budgetMs: Math.max(1, t0.ms - (Date.now() - t0.t)) });
      if (!sh.ok) return withhold(sh.risk === 'timeout' ? 'timeout' : 'wrapper_cue');
      // Every token of the real output (any non-space run, real placeholders removed) must appear in the
      // shadow output at least as often as in the output plus the raw wrapper tails, so a copy kept in a
      // tail cannot stand in for one the shadow pass redacted. Fails closed.
      const toks = (str) => {
        const m = new Map();
        const clean = String(str).replace(/\[(?:SECRET|PII|PASTE|REDACTED|EMAIL|PHONE):[A-Za-z0-9_]{1,40}\]|\[PATH\]/g, ' ');
        for (const tok of clean.match(/\S+/g) || []) m.set(tok, (m.get(tok) || 0) + 1);
        return m;
      };
      const kept = toks(sh.textFull);
      // A joined token still present in the shadow output was not redacted there: count it as its halves.
      // If the shadow pass redacted the second half, the joined token is gone and nothing is credited.
      for (const { a, b } of wrap.joins) {
        const ab = revealBags(a + b);
        if ((kept.get(ab) || 0) > 0) {
          kept.set(ab, kept.get(ab) - 1);
          for (const h of [revealBags(a), revealBags(b)]) kept.set(h, (kept.get(h) || 0) + 1);
        }
      }
      const inTails = toks(revealBags(wrap.tails.join('\n')));
      for (const [tok, n] of toks(revealBags(text))) if ((kept.get(tok) || 0) < n + (inTails.get(tok) || 0)) return withhold('wrapper_cue');
    }
    if (opts[SHADOW]) return { ok: true, textFull: revealBags(text) };
    text = cap(revealBags(text), String(input).length);
    return {
      ok: true,
      text,
      redactions: counts,
      pastes,
      ide_selection: wrap.ide_selection,
      chars_orig: String(input).length,
      chars_kept: text.length,
      rules_v: RULES_V,
    };
  } catch (err) {
    if (err && err.code === 'BUDGET') {
      return { ok: false, reason: 'withheld_risk', risk: 'timeout' };
    }
    if (globalThis.process && process.env && process.env.REDACT_DEBUG) console.error(err);
    return { ok: false, reason: 'redactor_error' };
  }
}

function hasResidualSecret(text) {
  // Neutralize the client's own placeholders, then run the full engine.
  // Anything still redacted or dropped is a residual leak.
  const cleaned = String(text || '').replace(PLACEHOLDER_RE, '[SECRET:kept]');
  if (invalidPlaceholder(cleaned)) return true;
  const r = redact(cleaned, { skipCap: true });
  if (!r.ok) return true;
  if (r.redactions) {
    for (const k of Object.keys(r.redactions)) {
      // `normalized` is not a redaction: normalization is not idempotent (decoding an escape can
      // reveal another one), so a second pass may change text that holds no secret (BUG-009).
      if (k !== 'normalized' && r.redactions[k] > 0) return true;
    }
  }
  return false;
}

function serverDenyList(text) {
  const s = neutralizePlaceholders(String(text || ''));
  if (/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/.test(s)) return true;
  if (/\b(?:sk_live|sk_test|rk_live|whsec)_[A-Za-z0-9]{8,}\b/.test(s)) return true;
  if (/\b(?:ghp|gho|sk|xai|npm|hf)_[A-Za-z0-9_-]{16,}\b/.test(s)) return true;
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE/.test(s)) return true;
  if (/https:\/\/hooks\.slack\.com\/services\//.test(s)) return true;
  if (/https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\//.test(s)) return true;
  if (/\b(?:sk-or-v1-|github_pat_|xox[abposr]-|sb_secret_)/.test(s)) return true;
  if (/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(s)) return true;
  const urlPw = /[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:([^@\s]+)@/i.exec(s);
  if (urlPw && isDenyListSecretValue(urlPw[1])) return true;
  const assign = /(?:password|secret|token|passwd|contraseña|passwort)\s*[:=]\s*(\S{6,})/i.exec(s);
  if (assign && isDenyListSecretValue(assign[1])) return true;
  return false;
}

function isDenyListSecretValue(v) {
  const val = String(v || '').trim();
  if (!val || isOrdinaryWord(val) || isEnvRef(val) || isPlaceholder(val) || isIndicWord(val) || isSlugOrPath(val)) return false;
  // Leftover from user:<redacted>@host after neutralizing a client placeholder.
  if (/^@[\w.-]+/.test(val)) return false;
  // Require a secret-shaped token so leftover prose and hostnames do not match.
  if (!/[0-9]/.test(val) && !/[^A-Za-z0-9@._-]/.test(val) && val.length < 24) return false;
  return true;
}

function rulesAtLeast(have, min) {
  const n = (v) => {
    const m = String(v || '').trim().toLowerCase().match(/^r?(\d+)/);
    return m ? Number(m[1]) : 0;
  };
  return n(have) >= n(min);
}

const RedactCore = {
  RULES_V,
  MAX_INPUT,
  BUDGET_MS,
  PLACEHOLDER_RE,
  redact,
  hasResidualSecret,
  serverDenyList,
  neutralizePlaceholders,
  stripPlaceholders,
  invalidPlaceholder,
  isAllowedLabel,
  isDataLikeLabel,
  rulesAtLeast,
  entropy,
  luhnOk,
  verhoeffOk,
  vinOk,
  ibanOk,
  normalizeVisible,
  processWrappers,
};

if (typeof module !== 'undefined' && module.exports) module.exports = RedactCore;
else globalThis.RedactCore = RedactCore;
