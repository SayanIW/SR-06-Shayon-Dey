'use strict';
const fs = require('fs');
const path = require('path');
const WINDOW_MS = 30 * 60 * 1000;

function checkSessionClose(root, now) {
  const file = path.join(root, 'SESSION_STATUS.md');
  if (!fs.existsSync(file)) {
    return { fresh: false, message: 'SESSION_STATUS.md missing — session ritual: status → matrix row → DEC-### → TOKEN_LOG → [NEEDS-OWNER] tags.' };
  }
  const age = (now || Date.now()) - fs.statSync(file).mtimeMs;
  if (age > WINDOW_MS) {
    return { fresh: false, message: 'SESSION_STATUS.md not updated in the last 30 min — run the session-close skill before ending (kit session ritual).' };
  }
  return { fresh: true };
}

module.exports = { checkSessionClose };
