#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/usage-monitor"

echo "Installing Antigravity Usage Monitor to ${TARGET_DIR} ..."
mkdir -p "${TARGET_DIR}"

rsync -a \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude '.data' \
  --exclude '.DS_Store' \
  "${SCRIPT_DIR}/" "${TARGET_DIR}/"

chmod +x "${TARGET_DIR}/bin/server.sh"

cd "${TARGET_DIR}"
if [ -f "ui/dist/app.html" ]; then
  npm install --omit=dev --no-audit --no-fund
else
  npm install --no-audit --no-fund
  npm run build:ui
fi

echo ""
echo "Done! Usage Monitor is installed at ${TARGET_DIR}."
echo "Open it in Antigravity via Side Pane '+' -> Usage Monitor, or Left Sidebar -> Usage Monitor."
