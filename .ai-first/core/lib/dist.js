'use strict';
// Distribution constants shared by the hooks, installer, and CLI — one place to
// change if the repo moves or the hooks dir is renamed.
const GITHUB_REPO = 'Nature-Technologies/ai-first-kit';
const NPX_PKG = `github:${GITHUB_REPO}`;
const CLI_CMD = `npx -p ${NPX_PKG} ai-first`;
const HOOKS_PATH = '.ai-first/hooks';

module.exports = { GITHUB_REPO, NPX_PKG, CLI_CMD, HOOKS_PATH };
