'use strict';
// Patterns are the kit hook contract (repo-template/.claude/hooks/README.md).
const PATTERNS = [
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'secret key (sk-...)', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'hardcoded password', re: /password\s*=\s*['"][^'"]{4,}['"]/i }
];

function scan(text) {
  if (!text) return [];
  return PATTERNS.filter(p => p.re.test(text)).map(p => p.name);
}

module.exports = { PATTERNS, scan };
