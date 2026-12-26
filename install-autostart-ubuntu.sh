#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVICE_DIR="${HOME}/.config/systemd/user"
SERVICE_FILE="${SERVICE_DIR}/aura.service"

if [ "${1:-}" = "--uninstall" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now aura.service 2>/dev/null || true
  fi
  rm -f "$SERVICE_FILE"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload || true
  fi
  echo "[Aura] Removed user autostart service."
  exit 0
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "[ERROR] systemd is required for automatic login startup on Ubuntu."
  exit 1
fi

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "[ERROR] Node.js 20+ is required before enabling autostart."
  exit 1
fi

mkdir -p "$SERVICE_DIR"
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Aura Voice AI & Local Network Guardian
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=/usr/bin/env bash "${APP_DIR}/start-ubuntu.sh"
Restart=on-failure
RestartSec=5
Environment=PORT=8000
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
EOF

chmod +x "${APP_DIR}/start-ubuntu.sh"
systemctl --user daemon-reload
systemctl --user enable --now aura.service
echo "[Aura] Autostart enabled via ${SERVICE_FILE}"
echo "       Status:    systemctl --user status aura.service"
echo "       Logs:      journalctl --user -u aura.service -f"
echo "       Uninstall: ./install-autostart-ubuntu.sh --uninstall"
