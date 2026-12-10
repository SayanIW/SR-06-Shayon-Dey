'use strict';
// Prompt-craft judge path (DEC-007). SHIPS DISABLED.
// No provider is wired to real prompt text until Ayon picks one. Never OpenRouter.
const JUDGE_ENABLED = false;
const PROVIDER = null; // e.g. 'bedrock' | 'anthropic' — unset until chosen

function enabled() { return false; }

function buildPayload(/* session */) {
  throw new Error('prompt judge is disabled until a provider is chosen');
}

async function runJudge() {
  return { ok: false, reason: 'judge_disabled' };
}

module.exports = { JUDGE_ENABLED, PROVIDER, enabled, buildPayload, runJudge };
