#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "========================================================"
echo "  Aura (Voice AI Companion + Full 8-Tool Network Suite)"
echo "========================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 20+ is required. Install Node.js first."
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1 && ! command -v python >/dev/null 2>&1; then
  echo "[WARN] Python 3.10+ not found. Install via: sudo apt install -y python3 iw network-manager iproute2 bluez"
fi

if [ ! -d "node_modules" ]; then
  echo "[1/3] Installing Node dependencies..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "[2/3] Building production frontend..."
  npm run build
fi

if [ "${1:-}" = "--with-llm" ]; then
  if command -v ollama >/dev/null 2>&1; then
    echo "[LLM] Pulling local Ollama model llama3.2..."
    ollama pull llama3.2
  else
    echo "[LLM] Ollama not installed. Install via: curl -fsSL https://ollama.com/install.sh | sh"
  fi
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  cp .env.example .env
fi

export PORT="${PORT:-8000}"
export NODE_ENV="production"

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
echo "[3/3] Starting Aura on http://127.0.0.1:${PORT}"
if [ -n "$LAN_IP" ]; then
  echo "      Mobile LAN URL: http://${LAN_IP}:${PORT}"
  echo "      (If ufw is enabled: sudo ufw allow ${PORT}/tcp)"
fi
echo "      (Aura Python engine starts automatically on 127.0.0.1:3456)"

exec npx tsx server.ts
