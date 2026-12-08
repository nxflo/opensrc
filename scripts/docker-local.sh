#!/usr/bin/env bash
# docker-local.sh — build and run the REAL production Docker image on your laptop.
#
# Why: dev happens with `bun run dev:daemon` straight from src/, so the prod
# *container* is otherwise never run locally. A dev-runtime / duplicate-export
# SPA bundle is baked in at *build* time by the Dockerfile and `bun run dev`
# never reveals it. This target lets you hold the exact prod artifact in your
# hands and catch that class of divergence in ~30s instead of a remote build.
#
# This is NOT a full prod replica: no Cloud SQL, no Secret Manager. The daemon
# boots on its filesystem fallback so you can verify the container builds, starts,
# serves a PRODUCTION React bundle, and answers /health. Drop creds/flags into
# .env.docker (gitignored) if you want to exercise more (chat, PG, etc.).
#
# Usage:  bun run docker:local        # build + run + verify, leaves it running
#         NXFLO_DOCKER_ENV_FILE=foo.env bun run docker:local
set -euo pipefail

IMAGE="nxflo-local:dev"
NAME="nxflo-local"
PORT="${PORT:-3001}"
ENV_FILE="${NXFLO_DOCKER_ENV_FILE:-.env.docker}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  echo "✗ docker not found. Install Docker Desktop / colima first." >&2
  exit 1
fi

# 1. Build the EXACT prod recipe (same Dockerfile Cloud Build submits).
echo "▶ Building $IMAGE from ./Dockerfile …"
docker build -t "$IMAGE" .

# 2. Replace any prior local container.
docker rm -f "$NAME" >/dev/null 2>&1 || true

# 3. Run it. With an env file we trust it fully; without one, mirror prod's
#    NODE_ENV so prod code paths (and the production bundle) are exercised.
RUN_ENV=(-e "PORT=3001")
if [[ -f "$ENV_FILE" ]]; then
  echo "▶ Injecting env from $ENV_FILE"
  RUN_ENV+=(--env-file "$ENV_FILE")
else
  echo "ℹ No $ENV_FILE — running with prod defaults (no PG/secrets; filesystem fallback)."
  RUN_ENV+=(-e "NODE_ENV=production")
fi

echo "▶ Starting container → http://localhost:$PORT"
docker run -d --name "$NAME" -p "$PORT:3001" "${RUN_ENV[@]}" "$IMAGE" >/dev/null

# 4. Wait for /health.
printf "▶ Waiting for /health "
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS "http://localhost:$PORT/health" >/dev/null 2>&1; then healthy=1; break; fi
  printf "."; sleep 1
done
printf "\n"
if [[ "$healthy" != "1" ]]; then
  echo "✗ Container never became healthy. Last logs:"
  docker logs --tail 50 "$NAME" || true
  echo "   (stop with: docker rm -f $NAME)"
  exit 1
fi
echo "✓ /health is green"

# 5. A broken / dev-runtime SPA bundle. Pull the entry
#    bundle and assert it parses and carries no React dev-runtime.
echo "▶ Verifying production SPA bundle …"
MAINJS="$(curl -fsS "http://localhost:$PORT/" | grep -oE '/[A-Za-z0-9._/-]*main[A-Za-z0-9._/-]*\.js' | head -1 || true)"
if [[ -z "$MAINJS" ]]; then
  echo "⚠ Could not find the main bundle in index.html — inspect http://localhost:$PORT manually."
else
  BUNDLE="$(curl -fsS "http://localhost:$PORT$MAINJS")"
  if printf '%s' "$BUNDLE" | grep -q 'jsxDEV'; then
    echo "✗ DEV-runtime React leaked into $MAINJS (jsxDEV present) — this is the outage signature."
    echo "   (stop with: docker rm -f $NAME)"
    exit 1
  fi
  if ! printf '%s' "$BUNDLE" | node --check - 2>/dev/null; then
    echo "✗ $MAINJS is not valid JS (syntax error / duplicate export) — would blank the SPA."
    echo "   (stop with: docker rm -f $NAME)"
    exit 1
  fi
  echo "✓ $MAINJS parses clean, no dev-runtime leak"
fi

cat <<EOF

✅ Prod image is healthy and serving a production bundle.
   Open:  http://localhost:$PORT
   Logs:  docker logs -f $NAME
   Stop:  docker rm -f $NAME
EOF
