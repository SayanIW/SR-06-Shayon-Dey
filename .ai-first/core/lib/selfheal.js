'use strict';
// SessionStart self-heal decision (pure). The plugin auto-updates; the repo's
// .ai-first runtime does not. Lean repos (runtime gitignored) are resynced from
// the plugin silently — no tracked diff. Committed-runtime repos get an advisory,
// because rewriting them would leave a diff the user did not ask for.
const { compare } = require('./semver');
const { HOOKS_PATH, CLI_CMD } = require('./dist');

const UPDATE_CMD = `${CLI_CMD} update`;

// hooksPresent: the git hooks AND the engine they call are on disk — pointing
// core.hooksPath at hooks whose check.js is missing would block every push.
// latest: { version, seen } from ~/.ai-first/latest.json (lib/latest.js), the newest plugin
// version the `ai-first` CLI has seen on this machine. Read from disk only: no network here.
function planSessionStart({ pluginVersion, runtimeVersion, config, hooksPath, hooksPresent, hooksShared, latest }) {
  const plan = { sync: false, setHooksPath: false, messages: [] };
  if (!config) return plan; // repo not boarded — nothing to do

  const lean = !!(config.lean || config.gitignoreRuntime);
  const outdated = !runtimeVersion || compare(pluginVersion, runtimeVersion) === 1;

  if (outdated && lean) {
    plan.sync = true;
    plan.messages.push(runtimeVersion
      ? `AI-First: synced .ai-first runtime ${runtimeVersion} → ${pluginVersion} from the plugin (lean mode, nothing to commit).`
      : `AI-First: installed .ai-first runtime ${pluginVersion} from the plugin (lean mode, nothing to commit).`);
    // Fresh clone of a repo boarded with a newer kit: an older floor beats no floor, but say so.
  } else if (outdated) {
    plan.messages.push(runtimeVersion
      ? `AI-First: this repo's .ai-first runtime is ${runtimeVersion}; the plugin is ${pluginVersion}. Run \`${UPDATE_CMD}\` and commit .ai-first/.`
      : `AI-First: .ai-first/config.json is present but the runtime is missing. Run \`${UPDATE_CMD}\`.`);
  }

  // Plugin behind: the repo was boarded/updated with a newer kit (any mode), or the CLI has
  // seen a newer release. One notice; the repo's version wins when both apply.
  const repoAhead = compare(pluginVersion, config.version) === -1;
  if (repoAhead) {
    plan.messages.push(`AI-First: this repo was boarded with ${config.version}; your plugin is ${pluginVersion}. Update the plugin (\`${UPDATE_CMD} --only plugins\`), then restart the agent.`);
  }
  const lv = latest && latest.version;
  if (lv && compare(pluginVersion, lv) === -1 && !(repoAhead && compare(config.version, lv) !== -1)) {
    plan.messages.push(`AI-First: plugin ${pluginVersion} is behind ${lv}${latest.seen ? ` (seen ${latest.seen})` : ''}. Update with \`${UPDATE_CMD} --only plugins\`, then restart the agent.`);
  }

  // core.hooksPath lives in .git/config (never committed), so fresh clones lack it.
  // Setting it is local-only; do it when unset, or when something reset it to the
  // hooks dir we already chain to. Any other value is a choice we do not override.
  const hooksReady = hooksPresent || plan.sync;
  if (hooksPath !== HOOKS_PATH && hooksReady) {
    if (!hooksPath || (config.chainHooksPath && hooksPath === config.chainHooksPath)) {
      plan.setHooksPath = true;
      plan.messages.push(`AI-First: enabled git hooks (core.hooksPath=${HOOKS_PATH}).`);
    } else {
      plan.messages.push(`AI-First: core.hooksPath is "${hooksPath}", so the kit's git hooks are off. Run \`${UPDATE_CMD}\` to chain them.`);
    }
  } else if (hooksPath === HOOKS_PATH && hooksShared && hooksReady) {
    // BUG-011: set in the shared config, so worktrees without .ai-first/hooks ran no hooks.
    plan.setHooksPath = true;
    plan.messages.push(`AI-First: git hooks now set for this worktree only; other worktrees use ${config.chainHooksPath || 'their default hooks'}.`);
  }
  return plan;
}

module.exports = { planSessionStart, UPDATE_CMD };
