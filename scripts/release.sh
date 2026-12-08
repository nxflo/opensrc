#!/usr/bin/env bash
# release.sh — bump version from Conventional Commits, write CHANGELOG, tag.
# Intended to run after a successful deploy.
#
# Bump rules (since last tag):
#   BREAKING CHANGE: footer OR `<type>(scope)!:` → major
#   any feat:                                     → minor
#   otherwise                                     → patch
#
# Safe to run multiple times per day — writes a changelog entry each bump.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

# Skip if there's nothing to release or caller set SKIP_RELEASE=1
if [[ "${SKIP_RELEASE:-0}" == "1" ]]; then
  echo "[release] skipped via SKIP_RELEASE=1"
  exit 0
fi

# Resolve last tag (fall back to initial commit)
LAST_TAG="$(git describe --tags --abbrev=0 2>/dev/null || true)"
if [[ -z "${LAST_TAG}" ]]; then
  RANGE_ARG=""
  LAST_TAG_DISPLAY="(initial)"
else
  RANGE_ARG="${LAST_TAG}..HEAD"
  LAST_TAG_DISPLAY="${LAST_TAG}"
fi

COMMITS="$(git log --no-merges --pretty=format:'%H%x09%s%x09%b%x1e' ${RANGE_ARG})"
if [[ -z "${COMMITS}" ]]; then
  echo "[release] no commits since ${LAST_TAG_DISPLAY} — skipping"
  exit 0
fi

# Classify bump
BUMP="patch"
HAS_FEAT="0"
HAS_BREAKING="0"
while IFS= read -r -d $'\x1e' entry; do
  [[ -z "${entry}" ]] && continue
  subject="$(printf '%s' "${entry}" | cut -f2)"
  body="$(printf '%s' "${entry}" | cut -f3)"
  if [[ "${subject}" =~ ^[a-z]+\([^\)]+\)!: ]] || [[ "${body}" == *"BREAKING CHANGE"* ]]; then
    HAS_BREAKING="1"
  fi
  if [[ "${subject}" =~ ^feat\( ]]; then
    HAS_FEAT="1"
  fi
done <<< "${COMMITS}"

if [[ "${HAS_BREAKING}" == "1" ]]; then
  BUMP="major"
elif [[ "${HAS_FEAT}" == "1" ]]; then
  BUMP="minor"
fi

# Read current version from package.json and the highest repo tag. Use the
# higher value so branch/tag drift cannot create a backwards release number.
PACKAGE_VERSION="$(node -e "console.log(require('./package.json').version.match(/^\\d+\\.\\d+\\.\\d+/)?.[0] ?? '0.0.0')")"
HIGHEST_TAG_VERSION="$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -n1 | sed 's/^v//' || true)"
CURRENT_VERSION="$(PACKAGE_VERSION="${PACKAGE_VERSION}" HIGHEST_TAG_VERSION="${HIGHEST_TAG_VERSION}" node -e "
const parse = value => String(value || '0.0.0').split('.').map(Number);
const compare = (a, b) => {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
};
const packageVersion = process.env.PACKAGE_VERSION;
const highestTagVersion = process.env.HIGHEST_TAG_VERSION;
const base = compare(parse(packageVersion), parse(highestTagVersion)) >= 0
  ? packageVersion
  : highestTagVersion;
console.log(base);
")"
NEXT_VERSION="$(BUMP="${BUMP}" CURRENT_VERSION="${CURRENT_VERSION}" node -e "
const [M,m,p] = process.env.CURRENT_VERSION.split('.').map(Number);
const bump = process.env.BUMP;
let next;
if (bump === 'major') next = [M+1, 0, 0];
else if (bump === 'minor') next = [M, m+1, 0];
else next = [M, m, p+1];
console.log(next.join('.'));
")"

while git rev-parse -q --verify "refs/tags/v${NEXT_VERSION}" >/dev/null; do
  echo "[release] tag v${NEXT_VERSION} already exists — bumping patch to avoid retagging"
  NEXT_VERSION="$(CURRENT="${NEXT_VERSION}" node -e "
const [M,m,p] = process.env.CURRENT.split('.').map(Number);
console.log([M, m, p + 1].join('.'));
")"
done

echo "[release] ${LAST_TAG_DISPLAY} → v${NEXT_VERSION} (${BUMP})"

# Write CHANGELOG entry
TODAY="$(date -u +"%Y-%m-%d")"
TMP_ENTRY="$(mktemp)"
{
  echo ""
  echo "## v${NEXT_VERSION} — ${TODAY}"
  echo ""
  # Group by type
  for TYPE in feat fix sec perf refactor chore docs test build ci; do
    LINES="$(printf '%s\n' "${COMMITS}" | tr '\x1e' '\n' | awk -F'\t' -v type="${TYPE}" '
      $2 ~ "^"type"\\(" { sub("^"type"\\(","("); print "- " $2 }
    ')"
    if [[ -n "${LINES}" ]]; then
      case "${TYPE}" in
        feat) H="Features";;
        fix) H="Fixes";;
        sec) H="Security";;
        perf) H="Performance";;
        refactor) H="Refactor";;
        chore) H="Chore";;
        docs) H="Docs";;
        test) H="Tests";;
        build) H="Build";;
        ci) H="CI";;
      esac
      echo "### ${H}"
      echo ""
      echo "${LINES}"
      echo ""
    fi
  done
} > "${TMP_ENTRY}"

# Prepend after the first-level heading (create file if missing)
if [[ ! -f CHANGELOG.md ]]; then
  printf '# Changelog\n' > CHANGELOG.md
fi
HEADING_LINE="$(grep -n '^# ' CHANGELOG.md | head -n1 | cut -d: -f1)"
HEADING_LINE="${HEADING_LINE:-1}"
{
  head -n "${HEADING_LINE}" CHANGELOG.md
  cat "${TMP_ENTRY}"
  tail -n +"$((HEADING_LINE + 1))" CHANGELOG.md
} > CHANGELOG.md.new
mv CHANGELOG.md.new CHANGELOG.md
rm -f "${TMP_ENTRY}"

# Bump package.json (no npm needed — use node)
node -e "
const fs=require('fs');
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
pkg.version='${NEXT_VERSION}';
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
"

# Commit + tag
git add CHANGELOG.md package.json
git commit -m "chore(root): release v${NEXT_VERSION}" --no-verify
git tag -a "v${NEXT_VERSION}" -m "Release v${NEXT_VERSION}"

echo "[release] tagged v${NEXT_VERSION}. push with: git push && git push --tags"
