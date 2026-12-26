#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3.10+ is required." >&2
  exit 1
fi

PORT="${WIFI_MONITOR_PORT:-3456}"
echo "Starting Wi-Fi Monitor on http://127.0.0.1:${PORT} ..."

if command -v xdg-open >/dev/null 2>&1; then
  (sleep 1 && xdg-open "http://127.0.0.1:${PORT}" >/dev/null 2>&1) &
fi

exec python3 server.py
