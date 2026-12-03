#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

find_node() {
  if [ -n "${USAGE_MONITOR_NODE_BIN:-}" ] && [ -x "${USAGE_MONITOR_NODE_BIN}" ]; then
    echo "${USAGE_MONITOR_NODE_BIN}"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  if [ -d "${HOME}/.nvm/versions/node" ]; then
    local nvm_node
    nvm_node="$(ls -d "${HOME}/.nvm/versions/node/"*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
    if [ -n "${nvm_node}" ] && [ -x "${nvm_node}" ]; then
      echo "${nvm_node}"
      return
    fi
  fi
  for candidate in \
    "${HOME}/.fnm/current/bin/node" \
    "${HOME}/.volta/bin/node" \
    "${HOME}/.asdf/shims/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /usr/bin/node; do
    if [ -x "${candidate}" ]; then
      echo "${candidate}"
      return
    fi
  done
  echo "Error: node (>=18) not found in PATH or standard locations" >&2
  exit 1
}

NODE_BIN="$(find_node)"
exec "${NODE_BIN}" "${PLUGIN_ROOT}/server/index.mjs" "$@"
