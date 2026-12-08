#!/usr/bin/env bash
set -euo pipefail

PRIMARY_BASE_URL="${NXFLO_SMOKE_BASE_URL:?set NXFLO_SMOKE_BASE_URL to the deployment to check, e.g. http://127.0.0.1:3001}"
BASE_URL_CANDIDATES=("${PRIMARY_BASE_URL}")
GOOGLE_AUTH_EXPECTED="${NXFLO_SMOKE_EXPECT_GOOGLE_AUTH_CODES:-302}"
WORKSPACE_TOKEN="${NXFLO_SMOKE_WORKSPACE_TOKEN:-}"

if [[ -n "${NXFLO_SMOKE_FALLBACK_BASE_URLS:-}" ]]; then
  read -r -a FALLBACK_BASES <<< "${NXFLO_SMOKE_FALLBACK_BASE_URLS//,/ }"
  BASE_URL_CANDIDATES+=("${FALLBACK_BASES[@]}")
fi

# Optional Cloud Run fallback: set NXFLO_SMOKE_SERVICE (with its project and region)
# to also try the service's run.app URL when the primary base is unreachable.
if [[ -n "${NXFLO_SMOKE_SERVICE:-}" ]]; then
  : "${NXFLO_SMOKE_PROJECT:?NXFLO_SMOKE_SERVICE needs NXFLO_SMOKE_PROJECT}"
  : "${NXFLO_SMOKE_REGION:?NXFLO_SMOKE_SERVICE needs NXFLO_SMOKE_REGION}"
  if command -v gcloud >/dev/null 2>&1; then
    RUN_URL="$(gcloud run services describe "${NXFLO_SMOKE_SERVICE}" \
      --project="${NXFLO_SMOKE_PROJECT}" \
      --region="${NXFLO_SMOKE_REGION}" \
      --format='value(status.url)' 2>/dev/null || true)"
    if [[ -n "${RUN_URL}" ]]; then
      BASE_URL_CANDIDATES+=("${RUN_URL}")
    fi
  fi
fi

BASE_URL="${PRIMARY_BASE_URL}"
for candidate in "${BASE_URL_CANDIDATES[@]}"; do
  [[ -z "${candidate}" ]] && continue
  status_code="$(curl -s -m 5 -o /dev/null -w '%{http_code}' "${candidate%/}/health" || true)"
  if [[ "${status_code}" != "000" ]]; then
    BASE_URL="${candidate}"
    if [[ "${candidate}" != "${PRIMARY_BASE_URL}" ]]; then
      echo "[fallback] Primary base unavailable; using ${BASE_URL}"
    fi
    break
  fi
done

if [[ -z "${BASE_URL}" || -z "${BASE_URL_CANDIDATES[*]:-}" ]]; then
  echo "[fail] No reachable base URL found. Check network or set NXFLO_SMOKE_BASE_URL / NXFLO_SMOKE_FALLBACK_BASE_URLS." >&2
  exit 1
fi

fail() {
  echo "[fail] $1" >&2
  exit 1
}

matches_expected() {
  local actual="$1"
  local expected="$2"
  local code
  IFS='|' read -r -a codes <<< "${expected}"
  for code in "${codes[@]}"; do
    [[ "${actual}" == "${code}" ]] && return 0
  done
  return 1
}

check_status() {
  local method="$1"
  local url="$2"
  local expected="$3"
  local status
  status="$(curl -sS -o /dev/null -w '%{http_code}' -X "${method}" "${url}")"
  if ! matches_expected "${status}" "${expected}"; then
    fail "${method} ${url} expected ${expected}, got ${status}"
  fi
  echo "[ok] ${method} ${url} -> ${status}"
}

# Wait for post-deploy warmup — retry /health up to 12×5s before failing smoke.
warmup_wait() {
  local url="${1}/health"
  local tries="${NXFLO_SMOKE_WARMUP_TRIES:-12}"
  local delay="${NXFLO_SMOKE_WARMUP_DELAY:-5}"
  local status
  for i in $(seq 1 "${tries}"); do
    status="$(curl -sS -o /dev/null -m 8 -w '%{http_code}' "${url}" || echo 000)"
    if [[ "${status}" == "200" ]]; then
      [ "$i" -gt 1 ] && echo "[ok] /health warmed up after ${i} attempts"
      return 0
    fi
    sleep "${delay}"
  done
  fail "GET ${url} did not reach 200 after ${tries} tries (last: ${status})"
}

echo "Running security smoke checks against ${BASE_URL}"

warmup_wait "${BASE_URL}"
check_status "GET" "${BASE_URL}/api/auth/google" "${GOOGLE_AUTH_EXPECTED}"
check_status "GET" "${BASE_URL}/health" "200"
check_status "GET" "${BASE_URL}/api/does-not-exist" "404"
check_status "GET" "${BASE_URL}/api/admin/setup" "404"
check_status "GET" "${BASE_URL}/api/integrations/google/calendar/connect" "401"
check_status "GET" "${BASE_URL}/api/integrations/google/calendar/connect?ticket=not-a-valid-ticket" "401"
check_status "GET" "${BASE_URL}/api/integrations/google/calendar/connect?token=legacy-should-fail" "401"
check_status "POST" "${BASE_URL}/api/integrations/google/calendar/connect" "401"
check_status "GET" "${BASE_URL}/api/billing/status" "401"
check_status "POST" "${BASE_URL}/api/billing/checkout" "401"
check_status "POST" "${BASE_URL}/api/billing/portal" "401"
check_status "POST" "${BASE_URL}/api/billing/webhook" "400"
check_status "GET" "${BASE_URL}/api/auth/login" "405"
check_status "POST" "${BASE_URL}/api/workspace/status" "405"
check_status "GET" "${BASE_URL}/api/billing/webhook" "405"

if [[ -n "${WORKSPACE_TOKEN}" ]]; then
  echo "Running authenticated connect-link checks"
  ACCESS_TOKEN="$(curl -sS -X POST \
    -H "Content-Type: application/json" \
    -H "X-NXFLO-Auth-Mode: bearer" \
    -d "{\"workspaceToken\":\"${WORKSPACE_TOKEN}\"}" \
    "${BASE_URL}/api/auth/exchange" | sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p')"

  if [[ -z "${ACCESS_TOKEN}" ]]; then
    fail "Failed to exchange workspace token for access token."
  fi

  response="$(curl -sS -X POST \
    -H "Authorization: Bearer ${ACCESS_TOKEN}" \
    -H "Content-Type: application/json" \
    -d "{\"returnTo\":\"${BASE_URL}/\"}" \
    "${BASE_URL}/api/integrations/google/calendar/connect")"

  redirect_link="$(printf '%s' "${response}" | sed -n 's/.*"redirectLink":"\([^"]*\)".*/\1/p')"
  if [[ -z "${redirect_link}" ]]; then
    fail "Authenticated connect endpoint did not return redirectLink. Response: ${response}"
  fi

  if [[ "${redirect_link}" != *"ticket="* ]]; then
    fail "redirectLink is missing ticket parameter: ${redirect_link}"
  fi

  if [[ "${redirect_link}" == *"token="* ]]; then
    fail "redirectLink still contains token parameter: ${redirect_link}"
  fi

  echo "[ok] Authenticated connect link uses signed ticket"
else
  echo "[skip] Set NXFLO_SMOKE_WORKSPACE_TOKEN to run authenticated connect-link validation"
fi

echo "Security smoke checks passed."
