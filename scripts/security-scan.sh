#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

FAILED=0

scan_pattern() {
  local label="$1"
  local pattern="$2"
  shift 2
  local output
  if output="$(rg -n --hidden \
    --glob '!.git/*' \
    --glob '!node_modules/*' \
    --glob '!dist/*' \
    --glob '!.nxflo-test/*' \
    --glob '!*.png' \
    --glob '!*.jpg' \
    --glob '!*.jpeg' \
    --glob '!*.ico' \
    --glob '!*.pdf' \
    --glob '!*.woff2' \
    --glob '!*.lockb' \
    "${pattern}" "$@" 2>/dev/null)"; then
    if [[ -n "${output}" ]]; then
      echo "[fail] ${label}"
      echo "${output}"
      FAILED=1
    fi
  fi
}

echo "Running security scan..."

# High-risk credential patterns.
scan_pattern "Stripe live secret key committed" 'sk_live_[0-9A-Za-z]{16,}' .
scan_pattern "Stripe live publishable key committed" 'pk_live_[0-9A-Za-z]{16,}' .
scan_pattern "Stripe webhook secret committed" 'whsec_[0-9A-Za-z]{16,}' .
scan_pattern "Anthropic API key committed" 'sk-ant-[0-9A-Za-z_-]{16,}' .
scan_pattern "Google API key committed" 'AIza[0-9A-Za-z_-]{35}' .
scan_pattern "Private key material committed" '-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----' .

# Query-token transport should never exist in shipped server/web code.
scan_pattern "Query-token transport present in app source" '\?token=' src/apps/daemon src/apps/web

if [[ "${FAILED}" -ne 0 ]]; then
  echo "Security scan failed."
  exit 1
fi

echo "Security scan passed."
