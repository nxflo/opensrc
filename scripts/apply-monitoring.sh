#!/usr/bin/env bash
# apply-monitoring.sh — Apply log-based metrics, dashboard, and alert policies
# for the nxflo skills observability stack.
#
# Idempotent: creates resources that don't exist, updates ones that do (by
# display name). Safe to re-run.
#
# Usage:
#   PROJECT=your-gcp-project ./scripts/apply-monitoring.sh
#   PROJECT=your-gcp-project ./scripts/apply-monitoring.sh --dry-run
#
# Prereqs:
#   - gcloud auth configured with a principal that has:
#       roles/logging.configWriter, roles/monitoring.editor
#   - yq installed (brew install yq)

set -euo pipefail

PROJECT="${PROJECT:?set PROJECT to your GCP project id}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MON_DIR="${REPO_ROOT}/cloud/monitoring"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

run() {
  if [[ "$DRY_RUN" == 1 ]]; then
    echo "[dry-run] $*"
  else
    echo "+ $*"
    "$@"
  fi
}

command -v yq >/dev/null 2>&1 || { echo "yq required (brew install yq)"; exit 2; }
command -v gcloud >/dev/null 2>&1 || { echo "gcloud required"; exit 2; }

echo "== Project: $PROJECT =="

# ── Log-based metrics ─────────────────────────────────────────────────────────
echo "== Log-based metrics =="
COUNT=$(yq '. | length' "${MON_DIR}/log-metrics.yaml")
for i in $(seq 0 $((COUNT - 1))); do
  NAME=$(yq ".[$i].name" "${MON_DIR}/log-metrics.yaml")
  TMP=$(mktemp)
  yq ".[$i]" "${MON_DIR}/log-metrics.yaml" > "$TMP"
  if gcloud logging metrics describe "$NAME" --project="$PROJECT" >/dev/null 2>&1; then
    run gcloud logging metrics update "$NAME" --config-from-file="$TMP" --project="$PROJECT"
  else
    run gcloud logging metrics create "$NAME" --config-from-file="$TMP" --project="$PROJECT"
  fi
  rm -f "$TMP"
done

# ── Dashboard ─────────────────────────────────────────────────────────────────
echo "== Dashboard =="
DASHBOARD_NAME=$(yq -r '.displayName' "${MON_DIR}/dashboard-skills.json")
EXISTING=$(gcloud monitoring dashboards list \
  --project="$PROJECT" \
  --filter="displayName=\"${DASHBOARD_NAME}\"" \
  --format="value(name)" 2>/dev/null || true)
if [[ -n "$EXISTING" ]]; then
  # Dashboards.update requires etag to prevent lost updates; fetch + inject.
  ETAG=$(gcloud monitoring dashboards describe "$EXISTING" --project="$PROJECT" --format="value(etag)")
  TMP_DASH=$(mktemp)
  jq --arg etag "$ETAG" '. + {etag: $etag}' "${MON_DIR}/dashboard-skills.json" > "$TMP_DASH"
  run gcloud monitoring dashboards update "$EXISTING" \
    --config-from-file="$TMP_DASH" \
    --project="$PROJECT"
  rm -f "$TMP_DASH"
else
  run gcloud monitoring dashboards create \
    --config-from-file="${MON_DIR}/dashboard-skills.json" \
    --project="$PROJECT"
fi

# ── Alert policies ────────────────────────────────────────────────────────────
echo "== Alert policies =="
# alert-budget-spike.yaml uses the INT64 log-based metric
# `nxflo_budget_event_count` with a presence conditionThreshold on
# kind=breach|tier_deny.
for policy in alert-skill-turns-p95.yaml alert-budget-spike.yaml; do
  NAME=$(yq -r '.displayName' "${MON_DIR}/${policy}")
  EXISTING=$(gcloud alpha monitoring policies list \
    --project="$PROJECT" \
    --filter="displayName=\"${NAME}\"" \
    --format="value(name)" 2>/dev/null || true)
  if [[ -n "$EXISTING" ]]; then
    run gcloud alpha monitoring policies update "$EXISTING" \
      --policy-from-file="${MON_DIR}/${policy}" \
      --project="$PROJECT"
  else
    run gcloud alpha monitoring policies create \
      --policy-from-file="${MON_DIR}/${policy}" \
      --project="$PROJECT"
  fi
done

echo "== Done =="
