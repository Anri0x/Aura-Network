# Phase 0 — Target Modular Architecture Proposal (Python 3.10+ Stdlib Only)

> **Proposal Only**: Per Phase 0 **AUDIT ONLY** rules, this document defines the target architecture for future phases and has **not** been implemented.  
> **Constraints Enforced**: Python 3.10+ Standard Library only · Zero `pip` or `npm` packages · Zero cloud/telemetry · Localhost-only (`127.0.0.1`) · Windows 10/11 & Linux parity · Preserve all existing features and 8-page frontend.

---

## 1. Architectural Principles

1. **Strict Separation of OS Mechanics from Analysis**: No business logic, scoring, or HTTP routing inside platform OS modules; no `ctypes` or `netsh`/`nmcli` subprocess calls inside analyzers or HTTP handlers.
2. **Truthful Provenance on Every Metric**: Every measurement carries `source` (`"os_driver" | "os_percentage" | "active_probe" | "estimated" | "unavailable"`) so the UI never presents derived estimates as raw hardware readings.
3. **Thread-Safe Snapshot Store + Single-Flight Active Probes**: Background collectors publish immutable snapshot dataclasses guarded by `threading.RLock`; expensive scans (`/api/devices`, `/api/speedtest`, `/api/gaming/bufferbloat`, `/api/cameras/scan`) share a rate-limited coordinator (`SingleFlight`) preventing overlapping self-DoS.
4. **Shared UI Shell**: Consolidate `index.html` and the 7 secondary pages onto one shared `shell.js` navigation/i18n/theme/polling controller, eliminating duplicated UI logic and keeping `i18n.js` parity automatic.

---

## 2. Target Package Layout

```text
wifi_monitor/
├── __main__.py                 # CLI entry point, arg parsing, SIGINT/SIGTERM lifecycle
├── config.py                   # Typed configuration (host=127.0.0.1, port, intervals, data_dir)
│
├── core/
│   ├── models.py               # @dataclass schemas (MetricsSnapshot, Device, WifiAp, DiagnosticVerdict)
│   ├── bus.py                  # Thread-safe StateStore (RLock) + SingleFlight task coordinator
│   ├── net_utils.py            # Unified tcp_probe_ms, calc_latency_stats, IP/MAC validators (deduplicated!)
│   └── scheduler.py            # Controlled background loops with backoff & clean Event.wait shutdown
│
├── platform/                   # Platform Adapters (OS abstraction behind Protocol interface)
│   ├── base.py                 # PlatformAdapter Protocol (wifi, interfaces, arp, dns, firewall, proxy, ble, procs)
│   ├── windows.py              # Win32 ctypes (proper struct definitions/asserts), wlanapi, netsh, WinRT BLE
│   ├── linux.py                # /proc/net/*, ip/ss, nmcli + iw scan fallback, resolvectl, ufw/nft, BlueZ D-Bus/scan
│   └── fallback.py             # Safe degraded adapter when running headless / hardware-unavailable
│
├── collectors/                 # Active & Passive Network Collectors (OS-agnostic)
│   ├── metrics_collector.py    # Interface rate delta, signal provenance, gateway ping, prox history
│   ├── lan_scanner.py          # Subnet-aware discovery (reads true prefix, ARP, SSDP NoRedirect, NBNS, TCP probes)
│   ├── oui_db.py               # IEEE oui.csv + offline BUILTIN_OUI loader (optional user-triggered update)
│   ├── wifi_scanner.py         # 2.4/5/6 GHz AP normalization + overlapping width calculation
│   ├── speed_runner.py         # Multi-server download/upload + latency + optional ISP metadata
│   └── camera_prober.py        # ONVIF WS-Discovery, RTSP OPTIONS, safe non-redirect HTTP banner probe
│
├── analyzers/                  # Pure Functions (100% unit-testable without hardware/network!)
│   ├── radio_math.py           # Canonical log-distance path loss & heatmap IDW (single source of truth)
│   ├── device_classifier.py    # Deterministic device fingerprinting & confidence scoring
│   ├── channel_optimizer.py    # Co-channel & adjacent-channel overlap scoring, clean channel recommendations
│   ├── camera_heuristics.py    # LAN + off-network AP + BLE tracker risk classification
│   └── isp_sla.py              # Uptime %, outage fault isolation, contracted SLA compliance math
│
├── security/
│   ├── network_audit.py        # Wi-Fi encryption, firewall, proxy, DNS integrity, ARP spoof, risky open ports
│   └── http_guard.py           # Host header validation, CSRF token/header check, strict CSP/nosniff headers,
│                               # custom SSL/HTTP NoRedirect opener, safe raster bgImage & IPv4 validation
│
├── diagnostics/
│   ├── doctor.py               # 6-layer diagnostic aggregator (calls collectors + analyzers cleanly)
│   ├── gaming.py               # Jitter, readiness profiles, EU region RTT, Bufferbloat grading
│   └── dns_bench.py            # RFC 1035 UDP wire builder, timing engine, safely escaped CLI command formatter
│
├── storage/
│   ├── json_store.py           # Atomic write (tempfile + fsync + os.replace) + 0o600 perms + corrupt recovery
│   └── recorder.py             # Ring-buffer history (17,280 pts) & Outage FSM state persistence
│
├── reporting/
│   ├── csv_export.py           # Streaming /api/history.csv builder
│   └── qr_encoder.py           # Refactored qrcode_gen.py (pure-Python ISO/IEC 18004 SVG + Wi-Fi payload escaping)
│
├── api/
│   ├── router.py               # Declarative HTTP route table (GET=read-only; POST+CSRF=scans/mutations)
│   ├── static_server.py        # Strict allowlisted static asset server + MIME types + security headers
│   └── server.py               # ThreadingHTTPServer bound strictly to 127.0.0.1 + shutdown coordination
│
├── static/                     # Frontend SPA / Multi-page assets
│   ├── *.html                  # All 8 pages loading unified shell.js
│   ├── shell.js, app.js, ...   # Strict esc() on all dynamic strings; idle/visibility-aware canvas RAF
│   └── style.css, pages.css    # Dead v4/v6 CSS pruned; print rules maintained
│
└── tests/                      # Pure unittest suite (unit + offline OS fixtures + loopback HTTP + security tests)
```

---

## 3. How Key Audit Findings Are Resolved in This Design

| Audit Issue | Architectural Resolution |
|---|---|
| **SEC-01 (`bestOpen.ssid` XSS)** | Strict `esc()` enforcement + Content-Security-Policy blocking inline scripts in `static_server.py`. |
| **SEC-02 & SEC-03 (GET exposes creds & runs scans)** | `router.py` enforces **POST + CSRF header (`X-Requested-With` / per-boot token)** for `/api/wifi-credentials`, `/api/speedtest`, `/api/devices` trigger, `/api/gaming/bufferbloat`, `/api/cameras/scan`, `/api/doctor`. GET strictly returns cached state or read-only status. |
| **SEC-04 (DNS CLI injection)** | `dns_bench.py` validates adapter/profile names via strict character allowlist + shell/PS escaping. |
| **SEC-06 (SSDP Redirect SSRF)** | `http_guard.NoRedirectHandler` prevents HTTP redirects inside `ssdp_discover` and `camera_prober`. |
| **Duplication (`tcp_probe`, `radio_math`)** | One `core.net_utils.tcp_probe_ms` and one `analyzers.radio_math`; expose heatmap config constants via `/api/heatmap` so `heatmap.js` reads parameters instead of hardcoding duplicates. |
| **Threading Races & Crash Data Loss** | `StateStore` with `RLock` + `storage.json_store` atomic writes (`os.replace` + `0o600`), plus `SIGTERM`/`SIGINT` flush handler calling `Recorder.save()` and `ThreadPoolExecutor.shutdown()`. |
| **OS Asymmetry (Windows vs Linux)** | `platform.linux` adds `iw` AP scan fallback, `ufw`/`nft`/`firewall-cmd` inspection, `ENV` proxy checks, `resolvectl` upstream DNS parsing, and honest `unavailable` BLE state instead of pretending paired BlueZ cache is an active beacon scan. Windows adds `ctypes.sizeof` checks on `MIB_IF_ROW2` and explicit `wlanapi.dll` numeric APIs over locale-sensitive `netsh` parsing. |

---

## 4. Implementation Status (Phases 1–4)

1. **Phase 1 — Security & Stability Baseline — COMPLETED**:
   - Patched **SEC-01..SEC-11** (`esc()` XSS fix, `POST` + CSRF for `/api/wifi-credentials` & active scans, HTTP `429` single-flight concurrency locks, `NoRedirectHandler` SSRF defense, raster-only `bgImage` check, sanitized DNS CLI generation, HTTP security headers, `0o600` atomic JSON writes via `os.replace`, `SIGTERM` graceful flush).
   - Restored canonical Python 3.10+ stdlib backend (`server.py`, `extras.py`, `features.py`, `qrcode_gen.py`) with `STATE_LOCK` thread synchronization and removed all mock/fake data from Node container preview.
2. **Phase 2 — Core Deduplication & Frontend Polish — COMPLETED IN-PLACE (Flat Layout Preserved)**:
   - Consolidated `extras.tcp_probe_ms`, `extras.estimate_distance`, and `/api/heatmap` `config` constants; paused idle/hidden RAF animation; handled `null` RSSI gracefully across Radar & Rooms.
   - Kept flat module filenames (`server.py`, `extras.py`, `features.py`, `qrcode_gen.py`, `index.html`, `app.js`, `shell.js`) for zero-setup execution via `start.bat`/`start.sh` and CD ZIP packaging; splitting into `wifi_monitor/` subpackages remains optional future refactoring.
3. **Phase 3 — Cross-Platform Parity & Truthful Telemetry — COMPLETED**:
   - Added Linux `iw` scan fallback, `ufw`/`nft`/`firewall-cmd` firewall audit, proxy env check, `resolvectl` upstream DNS parsing, active `bluetoothctl scan` + `info` RSSI parsing, `/22`–`/30` subnet-aware discovery, `::ffff:127.*` loopback filter, multi-stream Bufferbloat saturation, and Windows `Get-NetAdapterStatistics` + Ukrainian `netsh`/UI support (`EN`/`KA`/`UK`).
4. **Phase 4 — Automated Test Suite & CI Hardening — COMPLETED**:
   - Rebuilt `tests/` (29 passing tests: offline EN/UK/Linux parsers, QR encoder, security regression suite, 12-thread HTTP concurrency stress test, 3-way i18n parity, anti-mock & anti-Russian checks) and `.github/workflows/ci.yml`.

