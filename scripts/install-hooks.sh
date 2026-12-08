#!/usr/bin/env bash
# Install repo git hooks into .git/hooks/. Idempotent.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
HOOKS_DIR="${REPO_ROOT}/.git/hooks"

if [[ ! -d "${HOOKS_DIR}" ]]; then
  echo "✗ .git/hooks not found. Run from inside a git repo." >&2
  exit 1
fi

install_hook() {
  local name="$1"
  local source="${SCRIPT_DIR}/${name}-hook.sh"
  local target="${HOOKS_DIR}/${name}"

  if [[ ! -f "${source}" ]]; then
    echo "  - ${name}: source not found at ${source}, skipping"
    return 0
  fi

  cat > "${target}" <<EOF
#!/usr/bin/env bash
# Auto-installed by scripts/install-hooks.sh. Edit ${source} instead.
exec "${source}" "\$@"
EOF
  chmod +x "${target}"
  echo "  ✓ ${name} → ${target}"
}

echo "▶ Installing git hooks"
install_hook "commit-msg"
echo "▶ Done. Hooks active."
