# Aura

**Local-first Wi-Fi & LAN Network Intelligence powered by a Voice AI Companion — built for Windows 10/11, Linux / Ubuntu, and secure mobile LAN access.**

Aura unifies the **100% original Python `aura-engine/`** (8 real-time network diagnostic tools + 30 unit tests) with a **voice-first 2.5D AI companion** (English & Georgian `ქართული`, Gemini API or local offline Ollama LLM) behind a **rotating one-time 6-digit PIN & QR code mobile pairing guard**.

---

## Features

### 1. Voice-First Opening Companion
- Opens directly into the clean animated 2.5D ceramic robot companion with English / Georgian (`ქართული`) speech recognition, voice synthesis, and subtle sound chimes.
- Say or type any network task in Georgian or English and Aura opens the corresponding live visual panel directly inside the companion workspace:
  - *"გახსენი Wi-Fi რადარი"* / *"Open Wi-Fi radar"*
  - *"გაუშვი დოქტორი"* / *"Run network doctor"*
  - *"DNS ტესტი გაუშვი"* / *"DNS benchmark"*
  - *"შეამოწმე ფარული კამერები"* / *"Check hidden cameras"*
  - *"ბინის რუკა"* / *"Floorplan heatmap"*
  - *"გეიმინგი და bufferbloat"* / *"Gaming jitter"*
  - *"ISP რეპორტი"* / *"ISP SLA report"*
  - *"მობილურის QR"* / *"Pair my phone"*
- Dual LLM support: **Gemini API** (server-side via `GEMINI_API_KEY`) or fully local offline **Ollama** (`llama3.2`).

### 2. Full Original Python Engine (`aura-engine/`)
Every original Python file and all 8 diagnostic pages are preserved intact and supervised automatically on `127.0.0.1:3456`:
1. **`/aura` — Live Wi-Fi Radar & Spectrum Analyzer:** 1-second RSSI/distance tracking, 2.4/5 GHz spectrum, LAN ARP discovery, OUI vendors, Wake-on-LAN, security audit, and speed test.
2. **`/doctor` — Smart 6-Layer Network Doctor:** Isolates Wi-Fi, router, neighbor congestion, ISP packet loss, DNS latency, and local hogs.
3. **`/isp-report` — ISP Evidence & SLA Report:** Outage timeline, contracted speed comparison, and printable PDF export.
4. **`/heatmap` — Interactive Floorplan Wi-Fi Heatmap:** Draw walls, pin real `dBm` measurements, and compute optimal router/repeater spots (raster uploads only; SVG blocked).
5. **`/wifi-qr` — Guest Wi-Fi QR Code Studio:** Local QR generator for saved OS Wi-Fi profiles (Windows & Linux).
6. **`/gaming` — Gaming & Video-Call Stability Center:** Live TCP/443 jitter, EU region matrix, and multi-stream Bufferbloat (`A+` to `F`).
7. **`/dns` — DNS Speed Benchmark:** Raw RFC 1035 UDP/53 timing across Cloudflare, Google, Quad9, AdGuard, and OpenDNS.
8. **`/cameras` — Hidden Camera & BLE Scanner:** ONVIF WS-Discovery, RTSP probe, hidden close-range SSID sweep, and Bluetooth LE beacon RSSI tracking.

### 3. Secure One-Time PIN & QR Code Mobile Pairing
- When Aura runs on your computer, phones on the same Wi-Fi open `http://<LAN-IP>:8000` and **must verify a single-use 6-digit PIN** (or scan the host's QR code) before accessing the companion or any Aura tool.
- PIN and QR tokens **rotate automatically immediately after a single pairing** and expire every 5 minutes.
- Per-IP brute-force protection locks guessing after 5 failed attempts (60s window).
- Host desktop shows active paired phones with **1-click Revoke**.
- Aura's Python engine remains strictly bound to `127.0.0.1:3456`; all LAN access flows through the authenticated Express gateway.

---

## Quick Start

### Prerequisites
- **Node.js 20+**
- **Python 3.10+** (standard library only — zero `pip install` needed)
- Optional: **Ollama** for fully offline local LLM responses

### Ubuntu / Linux
```bash
chmod +x start-ubuntu.sh
./start-ubuntu.sh

# Optional: pull local Ollama model automatically
./start-ubuntu.sh --with-llm

# If ufw firewall is enabled, allow LAN mobile access:
sudo ufw allow 8000/tcp
```
Recommended Linux tools for full Wi-Fi/BLE hardware telemetry:
```bash
sudo apt update && sudo apt install -y python3 iw network-manager iproute2 bluez
```

### Windows 10 / 11
Double-click **`start-windows.bat`**, or run in PowerShell / Command Prompt:
```powershell
start-windows.bat

# Optional: pull local Ollama model automatically
start-windows.bat --with-llm
```

### Environment Configuration
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
| Variable | Purpose | Default |
|---|---|---|
| `GEMINI_API_KEY` | Optional server-side Gemini AI key | *(unset)* |
| `PORT` | Unified web & mobile LAN port | `3000` (`8000` in launchers) |
| `OLLAMA_URL` | Local Ollama endpoint | `http://127.0.0.1:11434` |
| `OLLAMA_DEFAULT_MODEL` | Default local model name | `llama3.2` |
| `LOCAL_TTS_URL` | Optional local OpenAI-compatible TTS endpoint | *(unset)* |
| `REQUIRE_LOCALHOST_PIN` | Require one-time PIN on `127.0.0.1` too | `false` |

> **Mobile microphone note:** Browsers block mic input over plain `http://<LAN-IP>`. On Android Chrome, enable `chrome://flags/#unsafely-treat-insecure-origin-as-secure` for your LAN URL, or place Aura behind a local HTTPS tunnel (e.g., `cloudflared`).

---

## Testing & CI/CD

Run all checks locally:
```bash
npm run lint         # TypeScript typecheck
npm test             # Node pairing, security & action-routing tests
npm run test:python  # All 30 original Aura Python unit, i18n & HTTP tests
npm run build        # Production Vite frontend build
```

GitHub Actions (`.github/workflows/ci.yml`) runs this entire matrix on **`ubuntu-latest`** and **`windows-latest`** (Node 20 & 22 + Python 3.11) and packages **`aura-bundle.zip`** on every push or release tag (`v*`).

---

## License

Licensed under the [MIT License](LICENSE).
