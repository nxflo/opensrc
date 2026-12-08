#!/usr/bin/env bash
# Conventional Commits validator — runs as a git commit-msg hook.
# Format: <type>(<scope>): <subject>
#
#   type   = feat | fix | chore | refactor | docs | test | sec | perf | build | ci
#   scope  = agent | web | daemon | cli | mcp | auth | integrations | core | deploy | ops | sec | docs | root
#   subject = imperative mood, no trailing period
#
# A footer of `BREAKING CHANGE:` or type with `!` after scope triggers a major bump.
set -euo pipefail

MSG_FILE="${1:-}"
if [[ -z "${MSG_FILE}" ]]; then
  echo "commit-msg hook: missing message file arg" >&2
  exit 1
fi

# Ignore merge / revert / fixup commits — let git do its thing.
FIRST_LINE="$(head -n1 "${MSG_FILE}")"
if [[ "${FIRST_LINE}" =~ ^(Merge|Revert|fixup!|squash!|amend!) ]]; then
  exit 0
fi

# Regex — allowed types and scopes. `!` after scope flags breaking change.
TYPES='feat|fix|chore|refactor|docs|test|sec|perf|build|ci'
SCOPES='agent|web|daemon|cli|mcp|auth|integrations|core|deploy|ops|sec|docs|root'
PATTERN="^(${TYPES})\((${SCOPES})\)!?:[[:space:]]+.+"

if [[ ! "${FIRST_LINE}" =~ ${PATTERN} ]]; then
  cat >&2 <<EOF
✗ Commit message doesn't match Conventional Commits format.

  Got:     ${FIRST_LINE}

  Expected: <type>(<scope>): <subject>

  Types:   ${TYPES//|/, }
  Scopes:  ${SCOPES//|/, }

  Examples:
    feat(agent): add temperature control per turn
    fix(deploy): overwrite stale USE_VERTEX env var
    sec(auth): enforce workspace token constant-time compare
    chore(ops)!: remove deprecated CAPI stats endpoint (BREAKING CHANGE)

  Bypass (emergencies only): git commit --no-verify
EOF
  exit 1
fi

exit 0
