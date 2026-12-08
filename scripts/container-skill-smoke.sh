#!/usr/bin/env bash
# Container-level skill-load smoke. Counts the markdown skills that load from
# src/core/skills/vault-skills in the source tree, builds the image, and runs
# the packaged smoke-skills.ts inside it, asserting the image loads the same
# number (override with NXFLO_EXPECTED_SKILLS).
#
# This catches regressions the local bun test suite cannot see — e.g. a
# .dockerignore rule that excludes the vault, or the vault-skills symlink
# landing in the image as a dangling link instead of being replaced with
# real markdown files.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"

EXPECTED="${NXFLO_EXPECTED_SKILLS:-$(bun run scripts/smoke-skills.ts --count)}"
TAG="${NXFLO_SMOKE_TAG:-nxflo-skill-smoke:local}"

echo "[smoke] building image $TAG"
docker build -t "$TAG" .

echo "[smoke] registering skills inside container (expecting $EXPECTED)"
docker run --rm \
  -e NXFLO_EXPECTED_SKILLS="$EXPECTED" \
  --entrypoint bun \
  "$TAG" \
  run scripts/smoke-skills.ts
