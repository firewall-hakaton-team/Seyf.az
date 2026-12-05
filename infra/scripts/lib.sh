# Shared helpers for infra/scripts (sourced, not executed).
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# env_get NAME: one value from .env without sourcing it (no shell evaluation)
env_get() {
  local line
  line="$(grep -E "^$1=" "$ROOT/.env" | tail -n 1)" || { echo "$1 missing from .env" >&2; return 1; }
  printf '%s' "${line#*=}"
}

compose() { docker compose --project-directory "$ROOT" "$@"; }

# shell_quote VALUE: single-quoted for safe use in a generated script
shell_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
