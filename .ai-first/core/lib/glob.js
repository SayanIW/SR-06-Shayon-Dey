'use strict';
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if ('.+^$()[]{}|\\'.includes(c)) re += '\\' + c;
    else if (c === '?') re += '[^/]';
    else re += c;
  }
  return new RegExp('^' + re + '$');
}
function matchAny(file, globs) {
  const f = String(file).replace(/\\/g, '/');
  return (globs || []).some(g => globToRegExp(g).test(f));
}
module.exports = { globToRegExp, matchAny };
