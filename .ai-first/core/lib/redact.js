'use strict';

/**
 * Client wrapper around the shared r7 redaction engine.
 * The engine lives in redact-core.js and is copied to the Edge Function.
 */
module.exports = require('./redact-core.js');
