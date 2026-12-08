#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}/.."

# Default to OpenRouter (same as prod client-facing path) so eval baselines
# match what real users hit. Override by exporting USE_OPENROUTER=0 before
# invoking if you want a direct-Anthropic run.
export USE_OPENROUTER="${USE_OPENROUTER:-1}"
export USE_VERTEX="${USE_VERTEX:-0}"

# Source OR env file if key isn't already exported.
if [[ -z "${OPENROUTER_API_KEY:-}" && -f "${HOME}/.nxflo-openrouter.env" ]]; then
  # shellcheck disable=SC1091
  source "${HOME}/.nxflo-openrouter.env"
fi

if [[ "${USE_OPENROUTER}" == "1" && -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "[eval] USE_OPENROUTER=1 but OPENROUTER_API_KEY not set (looked in env and ~/.nxflo-openrouter.env)" >&2
  exit 2
fi

exec bun run eval/harness/run.ts "$@"
