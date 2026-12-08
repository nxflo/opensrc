#!/usr/bin/env bash
# wt.sh — one long-lived checkout per repo (main); every feature is a short-lived worktree.
#
#   bash scripts/wt.sh new <slug> [<base>]   # ../<repo>-wt-<slug> on branch $USER/<slug>, cut from origin/<base> (default main)
#   bash scripts/wt.sh done <slug>           # remove that worktree + delete the local branch (refuses if dirty or unmerged)
#   bash scripts/wt.sh list                  # what's open
#
# Keep `main` in the primary checkout; keep features disposable.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
REPO="$(basename "${ROOT}")"
OWNER="${USER:-dev}"
CMD="${1:-}"
SLUG="${2:-}"
BASE="${3:-main}"

case "${CMD}" in
  new)
    [[ -n "${SLUG}" ]] || { echo "usage: wt.sh new <slug> [<base>]" >&2; exit 1; }
    DIR="${ROOT}/../${REPO}-wt-${SLUG}"
    BRANCH="${OWNER}/${SLUG}"
    git fetch --quiet origin "${BASE}"
    if git show-ref --quiet --heads "${BRANCH}"; then
      git worktree add "${DIR}" "${BRANCH}"
    else
      git worktree add -b "${BRANCH}" "${DIR}" "origin/${BASE}"
    fi
    # Share the primary checkout's node_modules so the worktree is instantly buildable.
    [[ -d "${ROOT}/node_modules" && ! -e "${DIR}/node_modules" ]] && ln -s "${ROOT}/node_modules" "${DIR}/node_modules"
    echo "▶ ${DIR}  [${BRANCH} ← origin/${BASE}]"
    ;;
  done)
    [[ -n "${SLUG}" ]] || { echo "usage: wt.sh done <slug>" >&2; exit 1; }
    DIR="${ROOT}/../${REPO}-wt-${SLUG}"
    BRANCH="${OWNER}/${SLUG}"
    if [[ -d "${DIR}" ]]; then
      if [[ -n "$(git -C "${DIR}" status --porcelain)" ]]; then
        echo "✗ ${DIR} has uncommitted changes — commit or archive them first" >&2; exit 1
      fi
      git worktree remove "${DIR}"
    fi
    git fetch --quiet --prune origin
    if git show-ref --quiet --heads "${BRANCH}"; then
      # -d refuses unless the branch is merged into HEAD; squash merges need the PR check below.
      if ! git branch -d "${BRANCH}" 2>/dev/null; then
        if gh pr list --state merged --head "${BRANCH}" --json number --jq 'length' 2>/dev/null | grep -q '^[1-9]'; then
          git branch -D "${BRANCH}"
        else
          echo "✗ ${BRANCH} is not merged (no merged PR found) — not deleting" >&2; exit 1
        fi
      fi
    fi
    echo "▶ removed ${DIR} and ${BRANCH}"
    ;;
  list|"")
    git worktree list
    ;;
  *)
    echo "usage: wt.sh new|done|list" >&2; exit 1
    ;;
esac
