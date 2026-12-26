# Phase 0 — Complete Repository & Technical Audit Report

**Project**: Wi-Fi Monitor / Aura Network Intelligence (`Anri0x/wifi-spectrum-monitor` / `Anri0x/aura-network-intelligence`)  
**Phase 0 Mode**: Historical Baseline Inspection Report + Post-Remediation Resolution Notes  
**Target Standard**: Python 3.10+ Standard Library Only, Zero External Dependencies (`pip`), Zero Cloud/Telemetry, Localhost-Only (`127.0.0.1`), Windows 10/11 & Linux  

---

## 1. Executive Summary & Post-Remediation State

This report preserves the original Phase 0 baseline findings alongside their post-remediation resolutions:
1. **Canonical Python 3.10+ Stdlib Backend (`server.py`, `features.py`, `extras.py`, `qrcode_gen.py`)**: Restored, hardened (`STATE_LOCK`/`SCAN_LOCK`/`SPEED_LOCK` + HTTP `429` single-flight locks, atomic `os.replace` `0o600` persistence, `SIGTERM` shutdown, `NoRedirectHandler` SSRF protection, Linux `iw`/`ufw`/`nft`/`resolvectl`/`bluetoothctl` active scan, `/22`–`/30` subnet support), and tested (`29/29 unittest` tests).
2. **AI Studio Preview Runtime (`server.js`, `lib/network.js`, `lib/features.js`)**: Stripped of all mock/simulated telemetry (`Aura-Home-5G`, synthetic waves, fake LAN/BLE devices) so preview reflects honest OS data only; excluded from `.github/workflows/ci.yml` CD release ZIP.
3. **Resolved Phase 0 Findings**: `SEC-01`..`SEC-11`, Russian-to-Ukrainian localization (`EN`/`KA`/`UK` 100% key parity), RAF idle/hidden pause, deduplicated `extras.tcp_probe_ms` / `extras.estimate_distance`, and shared `/api/heatmap` `config` constants.
4. **Remaining Optional Long-Term Work**: Package split into a nested `wifi_monitor/` folder and unifying `index.html`/`app.js` topbar onto `shell.js` were deliberately kept flat so `python server.py`, `start.bat`, `start.sh`, and existing CI bundle layout work seamlessly out of the box. Live Windows 10/11 & physical Wi-Fi/BLE hardware execution awaits joint desktop testing.

---

## 2. Complete Repository Inventory

### 2.1 Currently Present Workspace Files
| File / Directory | Role | Lines | Dependencies |
|---|---|---|---|
| `index.html` | Main dashboard shell (KPIs, Radar, Traffic, Connection/Speed, Devices, Channels, Security, History, Outages, Rooms, Connections) | 302 | `style.css`, `pages.css`, `i18n.js`, `app.js` |
| `doctor.html` | Smart Network Doctor UI shell | ~110 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `doctor.js` |
| `isp-report.html` | ISP Evidence & SLA Report UI shell (printable) | ~160 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `isp-report.js` |
| `heatmap.html` | Interactive Floorplan Heatmap UI shell | ~150 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `heatmap.js` |
| `wifi-qr.html` | Guest Wi-Fi QR Code Studio UI shell (printable) | ~130 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `wifi-qr.js` |
| `gaming.html` | Gaming & Video-Call Stability / Bufferbloat UI shell | ~140 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `gaming.js` |
| `dns.html` | DNS Benchmark UI shell | ~110 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `dns.js` |
| `cameras.html` | Hidden Camera, Radio & BLE Scanner UI shell | ~180 | `style.css`, `pages.css`, `i18n.js`, `shell.js`, `cameras.js` |
| `app.js` | Dashboard controller, canvas Radar, Traffic & Spectrum charts, polling, scanning, WoL, Room bookmarks, custom shell bootstrap | 1,084 | `I18N`, `LANGS`, `/api/*` |
| `shell.js` | Shared header/nav/theme/i18n/toast/API client exported via `window.WM` for the 7 secondary HTML pages | 253 | `I18N`, `LANGS`, `/api/metrics`, `/api/info` |
| `i18n.js` | English (`en`) and Georgian (`ka`) localization dictionaries (620 keys each) | 1,105 | None |
| `doctor.js` | Smart Doctor frontend controller | 124 | `window.WM`, `/api/doctor*` |
| `isp-report.js` | ISP Evidence Report & localized support complaint generator | 226 | `window.WM`, `/api/isp-report*` |
| `heatmap.js` | Interactive canvas floorplan editor, IDW RF field renderer, PNG export | 492 | `window.WM`, `/api/heatmap` |
| `wifi-qr.js` | Wi-Fi QR card preview, PNG rasterizer, print controller | 127 | `window.WM`, `/api/wifi-credentials`, `/api/wifi-qr` |
| `gaming.js` | Live jitter chart (`1.8s` polling), EU region pings, Bufferbloat test UI | 218 | `window.WM`, `/api/gaming/*` |
| `dns.js` | DNS benchmark runner, bar visualizer, OS CLI snippet copier | 115 | `window.WM`, `/api/dns/benchmark` |
| `cameras.js` | Hidden camera LAN/radio/BLE UI, Web Audio Geiger tracker (`1.4s` polling) | 286 | `window.WM`, `/api/cameras/*` |
| `style.css` | Core dark/light theme variables, dashboard layout, radar, spectrum & device table styles | 578 | None |
| `pages.css` | Navigation bar & secondary page layout, print media rules | 586 | `style.css` vars |
| `.github/workflows/ci.yml` | GitHub Actions workflow (`ubuntu-latest` + `windows-latest` on Python 3.10/3.12, `unittest`) | ~55 | GitHub Actions |
| `README.md` | Feature & architecture documentation (English + Georgian sections) | ~260 | — |
| `LICENSE` | MIT License (2026) | 22 | — |
| `.gitignore` | Ignores local JSON stores (`history.json`, `heatmap.json`, etc.) & Python caches | 23 | — |
| `server.js` *(migrated)* | Node.js Express server replacing `server.py` for preview runtime | 282 | `express`, `lib/network.js`, `lib/features.js` |
| `lib/network.js` *(migrated)* | Node.js port of `server.py` + `extras.py` (with headless container simulation fallback) | 919 | Node stdlib (`dgram`, `net`, `os`, `fs`, `child_process`) |
| `lib/features.js` *(migrated)* | Node.js port of `features.py` using `qrcode` npm package instead of `qrcode_gen.py` | 1,385 | `qrcode`, `lib/network.js` |
| `package.json` / `.env.example` / `metadata.json` *(migrated)* | Node runtime manifest & AI Studio metadata | — | `express`, `qrcode` |

### 2.2 Original Python Modules Audited Prior to Container Migration
| Original File | Role | Lines | Dependencies |
|---|---|---|---|
| `server.py` | Monolithic stdlib `ThreadingHTTPServer`, Windows `ctypes` (`iphlpapi`, `wlanapi`, `wininet`), Linux `/proc`/`nmcli`/`ip` collectors, ARP/port scanner, speed test, HTTP router | 1,132 | `extras`, `features`, Python stdlib |
| `extras.py` | OUI IEEE parser (`oui.csv` + `BUILTIN_OUI`), device classification heuristic, risky-port audit, Windows security audit (`netsh`/Registry/`iphlpapi`), `Recorder` (`history.json`, `events.json`), speed test targets | 551 | `features` (indirectly via callers), stdlib |
| `features.py` | Features 1–7 backend: DNS UDP wire builder, Smart Doctor 6-layer diagnosis, ISP report & SLA engine, Heatmap math & JSON persistence, Wi-Fi credential extraction & QR SVG, Gaming jitter & Bufferbloat, Hidden Camera / ONVIF / RTSP / BLE scanner | 1,996 | `qrcode_gen`, stdlib (plus runtime helpers passed from `server.py`) |
| `qrcode_gen.py` | Pure-Python ISO/IEC 18004 QR Code encoder (Byte mode, GF(256) Reed-Solomon, 8 mask penalty scorer, SVG path renderer) | 418 | Python stdlib only |
| `tests/test_frontend_and_http.py` | HTTP route/CSRF/HTML parity/i18n/JSON integration tests against live `ThreadingHTTPServer` | 220 | `server`, `features` |
| `tests/test_features.py`, `tests/test_qrcode.py`, `start.bat`, `start.sh` | **Not readable in full** prior to container migration cleanup; noted as an audit coverage gap | Unverified | — |

---

## 3. Module Dependencies & Coupling Analysis

### 3.1 Dependency Graph (Original Python Codebase)
```text
server.py ──▶ extras.py (BUILTIN_OUI, load_oui, classify_device, security_findings,
│                        run_security_audit, Recorder, DOWNLOAD_SOURCES, ...)
└──▶ features.py ──▶ qrcode_gen.py (render_qr_svg)
         ▲
         └── features.py injects/expects helpers from server.py arguments &
             imports Win/Linux subprocesses directly (duplicating network logic)
```
- **Circular Dependency Risk**: `server.py` imports `extras` and `features`, while `features.py` takes `recorder`, `tcp_probe_ms`, `probe_gateway_series`, `scan_wifi_networks`, `vendor_of` as runtime arguments or function defaults to avoid an explicit `import server` cycle—an awkward inversion that creates brittle positional/dict contracts between `server.py` and `features.py`.
- **UI Duplication**: `index.html` + `app.js` manually implements the topbar, navigation bar, dropdown, theme toggle, i18n engine, and `/api/metrics` polling, whereas the 7 secondary HTML pages use `shell.js`. Any change to navigation, languages, or header widgets must be maintained in **two places** (`app.js` and `shell.js`).

### 3.2 Duplicated Functionality
1. **TCP Latency Probing (3 separate implementations in Python)**:
   - `server.py:tcp_latency` (~L436)
   - `extras.py:tcp_ok` (~L150)
   - `features.py:tcp_probe_ms` (~L50)
2. **Distance Estimation Math (3 implementations)**:
   - `server.py:estimate_distance` (hardcodes `n=3.0`)
   - `features.py:track_wifi_bssid` (hardcodes `n=3.0`, clamps `[0.4, 40.0]`)
   - `app.js:calcDistance` (uses user-calibrated `calRef` and `envN`, clamps `[0.5, 60.0]`)
   As a result, server-recorded history/heatmap distances can disagree with the Dashboard Radar distance.
3. **Heatmap RF Field & Wall Attenuation Math (2 implementations)**:
   - `features.py` (`_segments_intersect`, `_wall_attenuation_between`, `_predict_rssi_from_source`, `_estimate_field_rssi`, L889–949) computes sidebar stats and ★/◆ optimal placement.
   - `heatmap.js` (L19–67) re-implements the exact same geometry, constants (`48.0 px/m`, `-36.0 dBm`, `WALL_LOSS`), and IDW formula in JavaScript to paint the canvas. Drift between Python and JS constants would silently desynchronize canvas colors from reported dead-zone percentages.
4. **Port Lists & Probing**:
   - `server.py:PROBE_PORTS` (27 ports) vs `features.py:CAMERA_PORTS` (overlapping on `80, 554, 8080, 8081`). Running `/api/cameras/scan` invokes `scan_devices()` and then re-probes camera/HTTP/RTSP ports sequentially per candidate.

### 3.3 Dead Code & Stale Artifacts
- **Python `server.py:speed_test`**: Computes `up_server` (`server.py:899, 908`) and sets it, but never includes `up_server` in the JSON response payload (`server.py:913–914`).
- **Localization Keys (`i18n.js`)**: `speed.medianNote`, `speed.uploadVia`, and `speed.noUpload` exist in both `en` and `ka` dictionaries but are never referenced in `app.js` or `isp-report.js`.
- **Dead CSS Rules (`style.css`)**:
  - `.prox-grid`, `.prox-stage`, `.router-node`, `.radar-ring`, `.prox-track`, `.prox-fill`, `.prox-you`, `.prox-scale` (lines 422–439) belong to an older v4 linear proximity bar replaced by `#radarCanvas`.
  - `.bars-chart`, `.bar-col`, `.ch-advice` (lines 352–361, 516–529) belong to an older v6 channel bar chart replaced by `#specCanvas`.
- **Migrated Footer Copy Bug (`i18n.js:168` + `server.js:73`)**: `i18n.js` hardcodes `'Python ${py}'`, causing the Node.js preview footer to render `Linux · Python Node 22.24.0 · Local`.

---

## 4. Performance & Reliability Audit (Task 6)

| Area | Original Python Codebase Behavior | Migrated Node.js Behavior | Risk & Impact |
|---|---|---|---|
| **Background Threads / Loops** | `metrics_loop` (~1s), `netinfo_loop` (~15s), and `Recorder._loop` (5s) run in daemon `threading.Thread`s catching bare `Exception` silently. | Single-threaded event loop with `setInterval` (900ms, 15s, 5s); `fs.readFileSync` and `execFileAsync` run on/off loop. | **Medium (Python)**: Silent failures mask broken collectors; no health backoff. **High (Python)**: Unsynchronized cross-thread dictionary reads/writes. |
| **Thread Safety & Race Conditions** | Module-level globals (`METRICS`, `_net_cache`, `_pid_cache`, `_conn_cache`, `_wlan_cache`, `_last`, `_prox_hist`, `_ping_cache`, `Recorder.history`, `Recorder.events`) are read and mutated concurrently by background threads + HTTP worker threads without `threading.Lock` (except `SCAN_LOCK` in `server.py`). | Single-threaded JS execution avoids memory races, though concurrent async `sampleMetrics()` invocations triggered by `/api/metrics` + `setInterval` can interleave `lastRxTotal` updates. | **High (Python)**: Non-atomic `list`/`dict` iteration while mutating (`RuntimeError: dictionary changed size during iteration`) or torn reads of `METRICS`/`_last`. |
| **Concurrent Scans & Pool Exhaustion** | Global `POOL = ThreadPoolExecutor(max_workers=96)` handles 254 ARP probes + `N×27` TCP port probes. Long blocking subprocesses (`netsh`, `powershell`, `speed_test` 30MB HTTP streams) run inside `ThreadingHTTPServer` request threads with no concurrency cap. | Sequential/bounded `Promise` resolution, simulated LAN devices, real `fetch` speed/bufferbloat tests without rate limiting. | **High**: Repeated clicks on `/api/speedtest`, `/api/gaming/bufferbloat`, or `/api/cameras/scan` spawn overlapping saturating downloads/scans, causing CPU/socket spikes and self-inflicted DoS. |
| **CPU & Memory Usage** | `Recorder` retains up to `17,280` tuples (`24h` @ 5s) in RAM; `/api/heatmap` keeps up to `2.6 MB` base64 `bgImage` string in `heatmap.json` and reloads/dumps JSON synchronously. Frontend runs continuous 60 FPS `requestAnimationFrame(radarLoop)` (`drawRadar` + `drawSpectrum`) allocating gradients and measuring DOM bounding rects every frame (`prepCanvas` resets `canvas.width`, forcing GPU texture reallocation at 60Hz!). | Identical 60 FPS `prepCanvas` resize churn on frontend; `lib/features.js` keeps `heatmapState` (`bgImage` up to 2.6MB) in RAM. | **Medium**: Frontend `canvas.width = rect.width * dpr` inside a 60 FPS RAF loop (`app.js:414` via `drawRadar`/`drawSpectrum`) wastes significant browser CPU/GPU battery even when idle or tab-hidden (`document.hidden` is not checked!). |
| **Disk Growth & JSON Integrity** | `Recorder.save()` writes entire `history.json` (`17,280` rows ≈ 1.2–1.8 MB) every 120s without atomic temp-file + `os.replace()`. Same for `events.json`, `heatmap.json`, `doctor_history.json`, `isp_profile.json`, `speed_history.json`. Crash during `open(..., 'w')` corrupts/truncates JSON files to 0 bytes. | In-memory ephemeral state only (does not persist to disk across restarts). | **High (Python)**: Power loss or `SIGINT` mid-write truncates history/heatmap JSON; empty-catch returns default state and discards user data. |
| **Timeouts & Socket Leaks** | `timed_download` wraps `urllib.request.urlopen` cleanly, `ping_ms` passes `timeout=2..4` to `subprocess.run`, `onvif_ws_discover` sets `sock.settimeout(1.4)`. However, `ssdp_discover` `urlopen` can hang if headers stall or redirect slowly; `powershell` BLE probe in `features.py` uses `timeout=7` without killing child PowerShell processes on timeout failure (`subprocess.run` on Windows does not always kill grandchild processes). | `AbortController` timers cleared in `finally` blocks (`lib/network.js`, `lib/features.js`); UDP `dgram` sockets closed on error/timeout. | **Medium**: Subprocess zombies or lingering sockets under unstable networks on Windows. |
| **Graceful Shutdown** | `server.py` catches `KeyboardInterrupt`, calls `httpd.server_close()` and `RECORDER.save()`. Does not register `SIGTERM` handler (so `kill`/service stop loses up to 120s of buffered history) and does not call `POOL.shutdown(wait=False)`. | `app.listen(...)` without `SIGTERM`/`SIGINT` cleanup hooks. | **Medium**: Unsaved data on service stop; lingering executor threads. |
