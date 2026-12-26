# Aura Network Intelligence (`wifi-spectrum-monitor`)

A lightweight, zero-dependency, local-first **Wi-Fi Radar, Spectrum Analyzer, LAN Device & Security Monitor** for **Windows 10/11** and **Linux**, built with **Python 3.10+** (standard library only) and vanilla **HTML / CSS / JS**.

Runs locally on `http://127.0.0.1:3456` — no cloud account, no telemetry, no `pip install`, no external Python runtime dependencies.

---

## Key Capabilities & 8-Page Tool Suite

### Live Dashboard (`/`)
- **Live Wi-Fi Radar & Proximity Tracker:** 1-second updates showing signal (`%` / `dBm` when a Wi-Fi radio is present), log-distance path-loss estimation to your router, live movement status (*Moving closer / Moving away / Steady*), 30-second distance sparkline, room-environment presets, and 1-meter calibration.
- **Full-Width Animated Wi-Fi Spectrum Analyzer (2.4 GHz & 5 GHz):** Triggers a real hardware radio scan (`wlanapi.WlanScan` + `netsh` on Windows; `nmcli` with `iw dev <iface> scan` fallback on Linux), plots overlapping channels for nearby APs, excludes your own BSSID/SSID from neighbor interference, recommends clean channels, and flags open (password-free) networks.
- **LAN Device Discovery & Fingerprinting:** Native Layer-2 `SendARP` (Windows) / UDP probe + `/proc/net/arp` + `ip neigh` (Linux), subnet-aware host enumeration (supports `/22`–`/30` subnets completely and active `/24` around host on `/16`), SSDP/UPnP discovery (`NoRedirectHandler`), reverse DNS, 27-port TCP probing, IEEE OUI vendor lookup (`oui.csv` + `BUILTIN_OUI`), custom labels (**Mine / Suspicious**), and **Wake-on-LAN**.
- **Cross-Platform Security Audit:** Checks Wi-Fi encryption (`WPA2/WPA3`), firewall status (`netsh advfirewall` on Windows; `ufw` / `nft` / `firewall-cmd` on Linux), proxy hijacks (`winreg` on Windows; `HTTP_PROXY`/`HTTPS_PROXY` env on Linux), DNS resolver integrity (`resolvectl` + `/etc/resolv.conf`), ARP spoofing (duplicate gateway MAC), and risky open LAN ports (`Telnet`, `FTP`, `ADB`, `RDP`, `VNC`).
- **Traffic, 24h History & Outage Log:** Real interface counters (`/proc/net/dev` on Linux; `Get-NetAdapterStatistics` on Windows), active outbound TCP connections grouped by process (loopback `127.*`, `::1`, and `::ffff:127.*` filtered out), 24-hour signal & ping history with **CSV export**, and automatic outage FSM persistence.
- **Multi-Server Speed Test:** Measures download, upload, latency, and public IP/ISP metadata across independent HTTPS endpoints.

### Dedicated Diagnostics Pages
- **`/doctor` — Smart Network Doctor:** 1-click 6-layer diagnosis isolating Wi-Fi signal, router reachability, neighbor channel congestion, ISP packet loss, DNS latency, and local bandwidth hogs.
- **`/isp-report` — ISP Evidence & SLA Report:** Distinguishes upstream ISP drops (while your router stayed reachable) from local Wi-Fi issues, audits speed vs. contracted plan, and exports printable PDF (`window.print()`) / ready-to-send support text.
- **`/heatmap` — Interactive Floorplan Wi-Fi Heatmap:** Draw walls/rooms or upload raster apartment blueprints (`PNG` / `JPEG` / `WEBP` only — `SVG` blocked), walk around pinning live `dBm` readings, and compute optimal router (`★`) and mesh repeater (`◆`) placement using shared backend/frontend attenuation math.
- **`/wifi-qr` — Guest Wi-Fi QR Code Studio:** Loads saved OS Wi-Fi profiles locally (`POST` + CSRF) across Windows (`EN`/`FR`/`DE`/`ES`/`UK`/`KA` `netsh` + `WlanProfile` XML) and Linux (`nmcli`), and generates scannable ISO/IEC 18004 QR cards (`qrcode_gen.py` SVG, Canvas PNG, Print).
- **`/gaming` — Gaming & Video-Call Stability Center:** Live TCP/443 jitter & packet-loss stream, EU gaming/cloud/voice region matrix, and **Multi-Stream Bufferbloat (`A+` to `F`)** grading under concurrent download/upload saturation.
- **`/dns` — DNS Speed Benchmark:** Raw RFC 1035 UDP port-53 timing across Cloudflare, Google, Quad9, AdGuard, OpenDNS, and your active OS/ISP resolver (`resolvectl` upstream detection) with shell-escaped 1-click switch commands.
- **`/cameras` — Hidden Camera & BLE Scanner:** 3-layer sweep across the connected LAN (ONVIF WS-Discovery, RTSP `OPTIONS`, Dahua/Hikvision ports, non-redirecting HTTP banners), off-network Wi-Fi radio spectrum (hidden close-range SSIDs + Hot/Cold Geiger tracker), and nearby Bluetooth LE beacons (Windows WinRT `BluetoothLEAdvertisementWatcher` + Linux active `bluetoothctl scan` + RSSI inspection).
- **Responsive UI, Dark/Light Theme & Trilingual (`EN` / `ქართული` / `Українська`).**

---

## Real Telemetry vs. Estimations (Honesty Standard)

| Measurement Category | Real OS / Hardware Source | Derived / Estimated Logic | Behavior Without Wi-Fi / BLE Radio |
|---|---|---|---|
| **Interface Counters, IPs, Connections, Ping, Speed, DNS, Bufferbloat** | `/proc/net/dev`, `ip`/`ss`, `Get-NetAdapterStatistics`, ICMP/TCP/443, RFC 1035 UDP/53 | SLA % & game readiness tier thresholds | 100% real metrics on wired Ethernet or Linux servers |
| **Wi-Fi Signal & Spectrum** | Windows `wlanapi` + `netsh` (`Signal %`); Linux `/proc/net/wireless`, `iw link`, `nmcli`, `iw scan` | Fallback PHY-rate logarithmic RSSI estimate only when OS hides RSSI; bell-curve channel visualizer | Reports `unavailable` / `—` (never fabricates fake Wi-Fi APs) |
| **Distance, Radar & Heatmap** | Live RSSI at pinned floorplan spots | Log-distance path loss (`m`), deterministic radar blip placement, IDW wall-loss heatmap grid | Distance displays `—` when RSSI is unavailable |
| **Hidden Camera & BLE Scanner** | Real ONVIF UDP `3702`, RTSP `554`, HTTP banner, WinRT BLE watcher, Linux BlueZ active `bluetoothctl` scan + `info` RSSI | Suspect device/vendor/SSID scoring | Reports `bluez_unavailable` / `winrt_unavailable` cleanly when radio is missing/off |

---

## Security & Reliability Architecture

- **Localhost & DNS-Rebinding Guard:** Python server binds strictly to `127.0.0.1:3456` and rejects non-loopback `Host` headers (`403 Forbidden`).
- **CSRF & Single-Flight Protection:** Sensitive credential retrieval (`/api/wifi-credentials`) and all active network scans (`/api/devices`, `/api/speedtest`, `/api/doctor`, `/api/gaming/bufferbloat`, `/api/dns/benchmark`, `/api/cameras/scan`) require `POST` + `X-Requested-With: wifi-monitor` (`GET` returns `405`) and enforce non-blocking single-flight locks (`429 scan_in_progress` on duplicate concurrent clicks).
- **Injection & Upload Defense:** Escaped SSID/hostname rendering (`esc()`), HTTP security headers (`CSP`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`), strict allowlisted static asset map (`SAFE_STATIC`), `NoRedirectHandler` SSRF protection on SSDP/UPnP and HTTP camera probes, shell-escaped DNS switch commands, IPv4 octet validation, and strict raster-only floorplan `bgImage` checks (SVG uploads rejected with HTTP `400`).
- **Thread-Safe Atomic Persistence:** Background collectors and `ThreadingHTTPServer` handlers synchronize via `STATE_LOCK` / `RLock`; local JSON logs (`history.json`, `events.json`, `heatmap.json`, `doctor_history.json`, `isp_profile.json`, `speed_history.json`) write atomically via `tempfile` + `fsync` + `os.replace` with `0o600` POSIX permissions and flush cleanly on `SIGINT`/`SIGTERM`.

---

## Installation & Running

### Prerequisites
- **Python 3.10+** (standard library only — zero `pip` packages needed)

### Clone the Repository
```bash
git clone https://github.com/Anri0x/aura-network-intelligence.git
cd aura-network-intelligence
```

### Windows 10 / 11
Double-click `start.bat`, or run in PowerShell / Command Prompt:
```powershell
python server.py
```
Then open **`http://127.0.0.1:3456`** in your browser.

> **Important for exact dBm & nearby Wi-Fi channels on Windows 11:**
> Open **Settings → Privacy & security → Location** and enable:
> 1. `Location services`
> 2. `Let apps access your location`
> 3. `Let desktop apps access your location`

### Linux (Ubuntu / Debian / Fedora / Arch)
1. Install recommended system tools so the monitor can inspect Wi-Fi, ARP, sockets, firewall, and BLE:
   ```bash
   # Ubuntu / Debian
   sudo apt update && sudo apt install -y python3 iw network-manager iproute2 bluez

   # Fedora
   sudo dnf install -y python3 iw NetworkManager iproute bluez

   # Arch Linux
   sudo pacman -S python iw networkmanager iproute2 bluez-utils
   ```
2. Run via launcher or directly:
   ```bash
   chmod +x start.sh
   ./start.sh
   # or:
   python3 server.py
   ```
   Open **`http://127.0.0.1:3456`** (`WIFI_MONITOR_PORT=8080 python3 server.py` for custom port).

---

## Running Automated Tests & Joint Hardware Verification Checklist

### 1. Run Automated Verification Suite (29 Tests)
```bash
python3 -m py_compile server.py extras.py features.py qrcode_gen.py
python3 -m unittest discover -s tests -v
```
Includes offline parsers (`netsh` EN/UK/FR/DE/ES/KA, `nmcli`, `iw scan`, `bluetoothctl info`, `resolvectl`), pure-Python QR encoder tests, Host/CSRF/`429` single-flight/SSRF/SVG-rejection security tests, 12-thread HTTP concurrency stress test, 3-way `EN`/`KA`/`UK` i18n key parity, and checks ensuring zero mock data or Russian strings.

### 2. Joint Field-Testing Checklist (Windows 10/11 + Linux Hosts)
When testing on real desktop/laptop hardware with a physical Wi-Fi router, LAN devices, and Bluetooth:
1. **Wi-Fi Dashboard (`/`):** Verify adapter name, real `dBm` / `%`, channel bell curves on 2.4 & 5 GHz, and channel recommendation (`rec24` / `rec5`).
2. **LAN Scan (`/`) & Security Audit:** Click **Scan devices** (`POST /api/devices`), verify devices across your active subnet (including `/23` or `/24`), confirm OUI vendors, firewall (`advfirewall` / `ufw`/`nft`), proxy, and open ports.
3. **Guest QR (`/wifi-qr`):** Click auto-load Wi-Fi credentials (`POST /api/wifi-credentials`), confirm password loads cleanly and mobile phone camera scans the generated QR code.
4. **Gaming & Bufferbloat (`/gaming`):** Run live jitter and multi-stream Bufferbloat grading (`A+`..`F`) while streaming or gaming.
5. **Camera & BLE (`/cameras`):** Run a 3-layer scan near an IP camera/smart plug and an active BLE beacon/phone to verify ONVIF/RTSP, hidden SSID Geiger tracker, and live BLE RSSI detection.

---

## Project Structure

```text
aura-network-intelligence/
├── server.py               # Stdlib HTTP server, OS metrics, SendARP/ARP scanner & speed test
├── extras.py               # OUI lookup, device classifier, security audit, atomic JSON & Recorder
├── features.py             # Smart Doctor, ISP SLA, Heatmap RF, QR, Gaming/Bufferbloat, DNS & Cameras/BLE
├── qrcode_gen.py           # Pure-Python ISO/IEC 18004 QR matrix & SVG generator
├── index.html & app.js     # Main Dashboard UI, live Radar & animated Spectrum Canvas
├── shell.js & pages.css    # Shared nav/theme/i18n/heartbeat controller across tool pages
├── i18n.js                 # Full Trilingual dictionary: English (EN), Georgian (KA), Ukrainian (UK)
├── style.css               # Responsive dark/light dashboard theme
├── doctor.* / isp-report.* / heatmap.* / wifi-qr.* / gaming.* / dns.* / cameras.*
├── tests/                  # 29 unit, parser, security, i18n parity & HTTP concurrency tests
├── PHASE_0_*.md            # Complete technical audit, security, cross-platform & architecture reports
├── walkthrough.md          # Hardening & verification summary
├── start.bat / start.sh    # Windows & Linux launch scripts
├── server.js / lib/*.js    # Optional Node.js container preview adapter (excluded from Python CD bundle)
└── .github/workflows/ci.yml# Ubuntu & Windows Python 3.10–3.12 CI + zero-dep release archive
```

---

## გაშვების ინსტრუქცია და ფუნქციები (ქართულად)

- **Windows 10/11:** ორჯერ დააკლიკეთ `start.bat`-ს ან ტერმინალში გაუშვით `python server.py` და გახსენით `http://127.0.0.1:3456`. *(ზუსტი `dBm`-სა და მეზობელი არხებისთვის ჩართეთ Windows Location პარამეტრებში სამივე გადამრთველი).*
- **Linux:** დააყენეთ `python3`, `iw`, `network-manager`, `iproute2`, `bluez`, შემდეგ გაუშვით `./start.sh` ან `python3 server.py` და გახსენით `http://127.0.0.1:3456`.
- **მხარდაჭერილი ენები:** ინგლისური (`EN`), ქართული (`ქართული`) და უკრაინული (`Українська`).
- **რეალური მონაცემები:** სისტემა არ იყენებს ყალბ/სიმულირებულ სენსორებს — Wi-Fi ან Bluetooth აპარატურის არარსებობისას აჩვენებს `—` / `unavailable`-ს. ყველა აქტიური სკანირება (`POST`) დაცულია CSRF-ით და ერთდროული გაშვების ბლოკით (`429`).
- **დამატებითი გვერდები:** `/doctor` (ჭკვიანი ექიმი), `/isp-report` (პროვაიდერის SLA რეპორტი), `/heatmap` (ბინის Wi-Fi სითბური რუკა — PNG/JPG/WEBP გეგმით), `/wifi-qr` (სტუმრის Wi-Fi QR სტუდია), `/gaming` (Jitter და მრავალნაკადიანი Bufferbloat), `/dns` (UDP `port 53` ბენჩმარკი), `/cameras` (ფარული კამერებისა და BLE სიგნალების სკანერი).

---

## Інструкція запуску та функції (Українською)

- **Windows 10/11:** двічі клацніть `start.bat` або виконайте `python server.py` і відкрийте `http://127.0.0.1:3456`. *(Для точного RSSI та сусідніх каналів увімкніть служби розташування Windows).*
- **Linux:** встановіть `python3`, `iw`, `network-manager`, `iproute2`, `bluez`, запустіть `./start.sh` або `python3 server.py` і відкрийте `http://127.0.0.1:3456`.
- **Мови інтерфейсу:** Англійська (`EN`), Грузинська (`ქართული`) та Українська (`Українська`). Підтримується також читання збережених профілів Wi-Fi з україномовної Windows (`netsh`).
- **Чесні дані та безпека:** система працює виключно на `127.0.0.1`, не надсилає телеметрію в хмару й не підміняє відсутнє радіообладнання фіктивними графіками. Усі активні сканування захищені перевіркою `Host`, `POST + X-Requested-With`, захистом від XSS/SSRF/SVG та атомарним записом локальних журналів (`0o600`).
