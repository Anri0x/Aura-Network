# Wi-Fi Spectrum Monitor — Hardening, Cross-Platform & Verification Walkthrough

## Summary of Implemented Work

### Core Files
- **Backend (Python 3.10+ stdlib only)**: `server.py`, `extras.py`, `features.py`, `qrcode_gen.py`
- **Container Preview Adapter (Node.js)**: `server.js`, `lib/network.js`, `lib/features.js` *(excluded from Python CD distribution zip)*
- **Frontend (Vanilla JS/HTML/CSS)**: `index.html`, `doctor.html`, `isp-report.html`, `heatmap.html`, `wifi-qr.html`, `gaming.html`, `dns.html`, `cameras.html`, `app.js`, `shell.js`, `i18n.js`, `style.css`, `pages.css`, plus 7 page controllers
- **CI/CD & Tests**: `.github/workflows/ci.yml`, `tests/test_features.py`, `tests/test_frontend_and_http.py`, `tests/test_qrcode.py`

### Security, Reliability & Platform Remediations Completed
| Area | File(s) | Fix Applied |
|---|---|---|
| **SEC-01 (DOM XSS)** | `app.js` (`renderChannels`) | Wrapped `ch.bestOpen` rendered text in `esc(...)` before DOM insertion. |
| **SEC-02 & SEC-03 (GET Credentials / CSRF)** | `server.py`, `server.js`, `app.js`, `wifi-qr.js`, `doctor.js`, `gaming.js`, `dns.js`, `cameras.js` | Moved `/api/wifi-credentials`, `/api/devices`, `/api/speedtest`, `/api/doctor`, `/api/gaming/bufferbloat`, `/api/dns/benchmark`, `/api/cameras/scan` strictly to `POST` with `X-Requested-With: wifi-monitor`; `GET` returns `405`. Added single-flight concurrency locks returning `429 scan_in_progress` on duplicate concurrent triggers. |
| **SEC-04 (DNS CLI Command Injection)** | `features.py`, `lib/features.js` | Strict `IPv4Address` validation + adapter character filtering + PowerShell (`''`) and POSIX (`'\''`) quote escaping in switch snippets. |
| **SEC-05 & SEC-08 (Host, Bind & Headers)** | `server.py`, `server.js` | Strict `127.0.0.1` loopback bind + `Host` allowlist (`403`) in Python; `CSP`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN`. |
| **SEC-06 (SSDP / HTTP Redirect SSRF)** | `extras.py`, `features.py` | Added `NoRedirectHandler` in `safe_http_get_text` and HTTP camera banner probes with scheme, host match, and bounded read sizes. |
| **SEC-07 (SVG Upload in Heatmap)** | `features.py`, `lib/features.js`, `heatmap.js` | Rejected `data:image/svg+xml` (`400`) server- and client-side; allowed only PNG/JPEG/WEBP base64 payloads. |
| **SEC-10 & SEC-11 (Static Allowlist & Atomic JSON)** | `server.py`, `server.js`, `extras.py` | Allowlisted static routes (`SAFE_STATIC`), blocked source/audit docs, wrote JSON files atomically (`tempfile` + `fsync` + `os.replace`) with `0o600` permissions, added `SIGTERM` flush. |
| **Mock Removal & Data Honesty** | `lib/network.js`, `lib/features.js`, `app.js`, `heatmap.js`, `wifi-qr.js` | Removed all fabricated Wi-Fi SSIDs, sine-wave traffic, seeded history, hardcoded `'ok'` checks, fake LAN/BLE lists, and default RSSI/SSID fallbacks; reports `unavailable` / `—` cleanly when hardware radio is absent. |
| **Cross-Platform Parity & Upgrades** | `server.py`, `features.py`, `extras.py`, `lib/network.js`, `lib/features.js` | Added Linux `iw dev <iface> scan` fallback, `ufw`/`nft`/`firewall-cmd` audit, env proxy check, `resolvectl` upstream DNS parsing, active Linux `bluetoothctl` BLE discovery + RSSI parser, Windows `Get-NetAdapterStatistics` counters, `/22`–`/30` subnet-aware host discovery, `::ffff:127.*` loopback connection filtering, and multi-stream Bufferbloat load saturation. |
| **Localization (`EN` / `KA` / `UK`)** | `i18n.js`, `isp-report.js`, `features.py`, `server.py`, `README.md` | Purged all Russian strings (enforced by automated test), implemented full Ukrainian (`uk`) translation across all keys, and added Ukrainian Windows `netsh` parsing. |

---

## Verification Ledger

- **Executed & Verified Locally (Linux x64 container):**
  - `python3 -m py_compile server.py extras.py features.py qrcode_gen.py` → Exit `0`
  - `node --check` on all 13 root JS + `lib/*.js` files → Exit `0`
  - `python3 -m unittest discover -s tests -v` → **29 / 29 tests PASS**, covering offline Windows/Linux parsers (`netsh` EN/UK, `nmcli`, `iw`, `resolvectl`, `bluetoothctl`), `/23` & `/16` subnet enumeration, IPv4-mapped loopback filtering, pure-Python QR encoder, CSRF/`405`/`429` single-flight/Host rebinding/SSRF/SVG-rejection, 12-thread HTTP concurrency stress testing, 3-way `EN`/`KA`/`UK` key parity, zero mock data, and zero Russian characters across code and docs.
  - `npm run build` / `lint` and live port `3000` preview checks.
- **Statically Verified / Ready for Real Hardware Joint Testing:**
  - Native Windows `10`/`11` execution paths (`wlanapi.dll`, `netsh`, `SendARP`, `Get-NetAdapterStatistics`, WinRT BLE watcher) and physical Linux wireless/BLE hardware (`iw`, `nmcli`, `bluetoothctl scan`, ONVIF/RTSP cameras) cannot run inside a headless cloud container and are ready for joint desktop/laptop testing via the checklist in `README.md` and `.github/workflows/ci.yml` (`windows-latest` + `ubuntu-latest`).
