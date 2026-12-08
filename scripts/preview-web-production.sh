#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-3001}"
PUBLIC_URL="${PUBLIC_URL:-http://127.0.0.1:${PORT}}"

bun run build:web
bun run verify:web:prod

export NODE_ENV=production
export PORT
export PUBLIC_URL
export NXFLO_DISABLE_AUTOMIGRATE_FS="${NXFLO_DISABLE_AUTOMIGRATE_FS:-1}"
export NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN="${NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN:-0}"
export NXFLO_OAUTH_STATE_SECRET="${NXFLO_OAUTH_STATE_SECRET:-nxflo-local-prod-preview-oauth-state-secret}"

echo "[preview:web] serving production React bundle at ${PUBLIC_URL}"
exec bun run src/apps/daemon/run.ts
