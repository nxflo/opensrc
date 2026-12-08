#!/usr/bin/env bash
# new-pr.sh — even when you're solo, ship via PR so every change has a diff you re-read.
# Usage:  bash scripts/new-pr.sh <slug> [<base>]
#   slug  = short-kebab branch name, e.g. "openrouter-rate-cap"
#   base  = branch to target (default: main)
set -euo pipefail

SLUG="${1:-}"
BASE="${2:-main}"
if [[ -z "${SLUG}" ]]; then
  echo "usage: bash scripts/new-pr.sh <slug> [<base>]" >&2
  exit 1
fi

# Must not have uncommitted work (or it'll end up on the new branch — usually what you want, so warn)
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "▶ Uncommitted changes present — they'll move to the new branch."
fi

BRANCH="${USER:-dev}/${SLUG}"
if git show-ref --quiet --heads "${BRANCH}"; then
  echo "▶ Branch ${BRANCH} exists, checking out"
  git checkout "${BRANCH}"
else
  echo "▶ Creating branch ${BRANCH} from ${BASE}"
  git fetch origin "${BASE}" --quiet || true
  git checkout -b "${BRANCH}" "origin/${BASE}"   # from origin/<base>, never from the current HEAD (avoids accidental stacked PRs)
fi

echo "▶ Branch: ${BRANCH}  (base: ${BASE})"
echo ""
echo "Next steps:"
echo "  1. Make changes, commit with conventional-commits format"
echo "  2. git push -u origin ${BRANCH}"
echo "  3. gh pr create --base ${BASE} --fill"
