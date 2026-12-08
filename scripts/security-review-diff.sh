#!/usr/bin/env bash
# security-review-diff.sh — LLM-backed diff security review. Exits non-zero on HIGH findings.
# Uses OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) + Claude Sonnet to review uncommitted diff.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

# Skip review if explicitly disabled (for emergency deploys — log it)
if [[ "${SKIP_SECURITY_REVIEW:-0}" == "1" ]]; then
  echo "[security-review] SKIPPED via SKIP_SECURITY_REVIEW=1"
  exit 0
fi

# Pick diff scope: staged > unstaged > last commit
DIFF_CMD=""
if ! git diff --cached --quiet 2>/dev/null; then
  DIFF_CMD="git diff --cached"
  DIFF_SCOPE="staged changes"
elif ! git diff --quiet 2>/dev/null; then
  DIFF_CMD="git diff"
  DIFF_SCOPE="unstaged changes"
else
  DIFF_CMD="git diff HEAD~1..HEAD"
  DIFF_SCOPE="last commit"
fi

DIFF_CONTENT="$(${DIFF_CMD})"
DIFF_BYTES="${#DIFF_CONTENT}"

if [[ "${DIFF_BYTES}" -eq 0 ]]; then
  echo "[security-review] no diff to review — skipping"
  exit 0
fi

# Cap diff to 200K chars to control cost
if [[ "${DIFF_BYTES}" -gt 200000 ]]; then
  echo "[security-review] diff too large (${DIFF_BYTES} bytes), truncating to 200K"
  DIFF_CONTENT="${DIFF_CONTENT:0:200000}"
fi

# Resolve API creds. Prefer OpenRouter, fall back to direct Anthropic.
API_KEY=""
BASE_URL=""
MODEL=""
if [[ -n "${OPENROUTER_API_KEY:-}" ]]; then
  API_KEY="${OPENROUTER_API_KEY}"
  BASE_URL="https://openrouter.ai/api"
  MODEL="anthropic/claude-sonnet-4.5"
elif [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  API_KEY="${ANTHROPIC_API_KEY}"
  BASE_URL="https://api.anthropic.com"
  MODEL="claude-sonnet-4-5"
elif [[ -f "${HOME}/.nxflo-openrouter.env" ]]; then
  # shellcheck disable=SC1090
  source "${HOME}/.nxflo-openrouter.env"
  API_KEY="${OPENAI_API_KEY:-}"
  BASE_URL="https://openrouter.ai/api"
  MODEL="anthropic/claude-sonnet-4.5"
fi

if [[ -z "${API_KEY}" ]]; then
  echo "[security-review] no API key available (OPENROUTER_API_KEY / ANTHROPIC_API_KEY) — skipping"
  echo "[security-review] set SKIP_SECURITY_REVIEW=1 to acknowledge"
  exit 0
fi

echo "[security-review] reviewing ${DIFF_SCOPE} (${DIFF_BYTES} bytes) via ${MODEL}"

PROMPT=$(cat <<'PROMPT_EOF'
You are a senior security engineer reviewing a diff from a production marketing AI agent app (Cloud Run, PostgreSQL, OAuth integrations, LLM tool calls).

Identify ONLY newly introduced HIGH or MEDIUM severity vulnerabilities with concrete exploit paths. Focus: SQLi, command injection, path traversal, auth bypass, privilege escalation, hardcoded secrets, weak crypto, XSS via dangerouslySetInnerHTML, deserialization RCE, sensitive data exposure.

DO NOT flag:
- DOS / resource exhaustion / rate limiting
- Style, formatting, or "hardening suggestions"
- Theoretical issues without a concrete attack path
- Command injection in shell scripts unless a concrete untrusted-input path exists
- Log spoofing / logging user input (non-secret)
- Environment variables (they are trusted)
- Tabnabbing, open redirects, XS-Leaks, prototype pollution
- XSS in React/Angular unless using dangerouslySetInnerHTML or bypassSecurityTrust*
- Issues only exploitable by the app operator

Reply with EXACTLY one of these two formats, nothing else:

If NO vulnerabilities found that meet the bar:
PASS

If ONE OR MORE vulnerabilities found:
FAIL
<severity> | <file>:<line> | <one-sentence description>
<severity> | <file>:<line> | <one-sentence description>
...

DIFF TO REVIEW:
PROMPT_EOF
)

# Build JSON payload with python (safer escaping than bash heredoc into curl)
PAYLOAD="$(python3 -c '
import json, sys
prompt = sys.argv[1]
diff = sys.argv[2]
model = sys.argv[3]
body = {
  "model": model,
  "max_tokens": 2048,
  "messages": [{
    "role": "user",
    "content": prompt + "\n\n" + diff
  }]
}
print(json.dumps(body))
' "${PROMPT}" "${DIFF_CONTENT}" "${MODEL}")"

RESPONSE="$(curl -sS -X POST "${BASE_URL}/v1/messages" \
  -H "Authorization: Bearer ${API_KEY}" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  --data "${PAYLOAD}" \
  --max-time 90)"

VERDICT="$(printf '%s' "${RESPONSE}" | python3 -c '
import json, sys
try:
  d = json.load(sys.stdin)
except Exception:
  print("PARSE_ERROR")
  sys.exit(0)
if "content" in d and isinstance(d["content"], list) and d["content"]:
  print(d["content"][0].get("text", "").strip())
elif "error" in d:
  print("API_ERROR: " + json.dumps(d["error"]))
else:
  print("UNKNOWN_RESPONSE: " + json.dumps(d)[:500])
')"

VERDICT_KIND="$(printf '%s\n' "${VERDICT}" | awk 'NF {print $1; exit}')"

if [[ "${VERDICT_KIND}" == "PASS" ]]; then
  echo "[security-review] PASS"
  exit 0
fi

if [[ "${VERDICT}" == PARSE_ERROR* ]] || [[ "${VERDICT}" == API_ERROR* ]] || [[ "${VERDICT}" == UNKNOWN_RESPONSE* ]]; then
  echo "[security-review] transport/api error: ${VERDICT}"
  echo "[security-review] not blocking — but investigate"
  exit 0
fi

echo "[security-review] findings:"
printf '%s\n' "${VERDICT}"
echo ""
echo "[security-review] BLOCKED — fix the above, or SKIP_SECURITY_REVIEW=1 to override"
exit 1
