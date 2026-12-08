#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${ROOT_DIR}/.nxflo-test"
LOG_FILE="${LOG_DIR}/latest.log"
MODE="${1:-run}"

mkdir -p "${LOG_DIR}"
touch "${LOG_FILE}"

run_once() {
  : > "${LOG_FILE}"
  bun test 2>&1 | tee "${LOG_FILE}"
}

run_watch() {
  : > "${LOG_FILE}"
  bun test --watch 2>&1 | tee "${LOG_FILE}"
}

tail_log() {
  tail -n 120 -f "${LOG_FILE}"
}

case "${MODE}" in
  run)
    run_once
    ;;
  watch)
    run_watch
    ;;
  tail)
    tail_log
    ;;
  *)
    echo "Usage: bash scripts/test-runner.sh [run|watch|tail]" >&2
    exit 1
    ;;
esac
