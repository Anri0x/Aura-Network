"""Analyzers, unified network probes, cross-platform security audit, and atomic JSON storage.

Python 3.10+ standard library only — zero pip dependencies.
"""

from __future__ import annotations

import csv
import ipaddress
import json
import math
import os
import re
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
OUI_FILE = HERE / "oui.csv"
HISTORY_FILE = HERE / "history.json"
EVENTS_FILE = HERE / "events.json"

IS_WIN = sys.platform == "win32"

BUILTIN_OUI: dict[str, str] = {
    "B4B024": "TP-Link", "50C7BF": "TP-Link", "D80D17": "TP-Link", "68FF7B": "TP-Link",
    "704F57": "TP-Link", "B0BE76": "TP-Link", "98DAC4": "TP-Link",
    "D0C24E": "Samsung Electronics", "AC5F3E": "Samsung Electronics",
    "3C5AB4": "Google", "F4F5D8": "Google",
    "A483E7": "Apple", "F01898": "Apple", "28CFE9": "Apple",
    "DCA632": "Raspberry Pi", "B827EB": "Raspberry Pi", "E45F01": "Raspberry Pi",
    "64CC2E": "Xiaomi", "482CA0": "Xiaomi",
    "7C10C9": "ASUSTek", "04D4C4": "ASUSTek",
    "005056": "VMware", "080027": "VirtualBox",
    "18B430": "Nest Labs",
    "E8ABFA": "Shenzhen Reolink", "C056E3": "Hikvision", "3C1E04": "Dahua Technology",
    "1C1B0D": "Hewlett Packard",
    "30AE7B": "Espressif", "240AC4": "Espressif",
}

DOWNLOAD_SOURCES = [
    ("Cloudflare", "https://speed.cloudflare.com/__down?bytes=15000000"),
    ("Hetzner", "https://fsn1-speed.hetzner.com/100MB.bin"),
    ("OVH", "https://proof.ovh.net/files/100Mb.dat"),
]
UPLOAD_TARGETS = [
    ("Cloudflare", "https://speed.cloudflare.com/__up"),
]
LATENCY_TARGETS = [("1.1.1.1", 443), ("8.8.8.8", 443), ("9.9.9.9", 443)]

_OUI_LOCK = threading.RLock()
_OUI_DB: dict[str, str] = dict(BUILTIN_OUI)
_OUI_META: dict[str, Any] = {"source": "builtin", "count": len(BUILTIN_OUI)}


# --------------------------------------------------------------------------- Atomic JSON Storage
def atomic_write_json(path: Path, data: Any) -> None:
    """Write JSON atomically via temp file + fsync + os.replace with restrictive permissions."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.stem}_", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        if not IS_WIN:
            try:
                os.chmod(tmp_name, 0o600)
            except OSError:
                pass
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, separators=(",", ":"))
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp_path, path)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def safe_read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        text = path.read_text(encoding="utf-8")
        if not text.strip():
            return default
        return json.loads(text)
    except Exception:
        return default


# --------------------------------------------------------------------------- Unified Network Probes & Radio Math
class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block automatic HTTP redirects to prevent SSRF pivots during local probes."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, f"Redirect blocked ({code})", headers, fp)


NO_REDIRECT_OPENER = urllib.request.build_opener(NoRedirectHandler())


def safe_http_get_text(url: str, expected_host: str = "", timeout: float = 1.5, max_bytes: int = 32768) -> str:
    parsed = urllib.request.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return ""
    if expected_host and parsed.hostname != expected_host:
        return ""
    req = urllib.request.Request(url, headers={"User-Agent": "WiFi-Monitor/3.0"})
    try:
        with NO_REDIRECT_OPENER.open(req, timeout=timeout) as resp:
            raw = resp.read(max_bytes)
            return raw.decode("utf-8", errors="ignore")
    except Exception:
        return ""


def is_valid_ipv4(value: str) -> bool:
    try:
        ipaddress.IPv4Address(str(value).strip())
        return True
    except ValueError:
        return False


def tcp_probe_ms(host: str, port: int = 443, timeout: float = 1.1) -> float | None:
    if not host:
        return None
    t0 = time.perf_counter()
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        err = sock.connect_ex((host, int(port)))
        elapsed = max(0.5, round((time.perf_counter() - t0) * 1000.0, 1))
        # Connection refused proves host IP stack answered cleanly
        if err == 0 or err in (111, 61, 10061):
            return elapsed
        return None
    except OSError:
        return None
    finally:
        try:
            sock.close()
        except OSError:
            pass


def https_probe_ms(url: str, timeout: float = 1.5) -> float | None:
    t0 = time.perf_counter()
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "WiFi-Monitor/3.0"})
    ctx = ssl.create_default_context()
    try:
        with NO_REDIRECT_OPENER.open(req, timeout=timeout) as resp:
            _ = resp.status
        return max(1.0, round((time.perf_counter() - t0) * 1000.0, 1))
    except urllib.error.HTTPError:
        return max(1.0, round((time.perf_counter() - t0) * 1000.0, 1))
    except Exception:
        return None


def calc_latency_stats(samples_ms: list[float | None], total_sent: int) -> dict[str, Any]:
    valid = [float(x) for x in samples_ms if x is not None and x >= 0]
    sent = max(1, int(total_sent))
    loss_pct = round(((sent - len(valid)) * 1000.0) / sent) / 10.0
    if not valid:
        return {
            "sent": sent,
            "received": 0,
            "lossPct": 100.0,
            "minMs": None,
            "avgMs": None,
            "maxMs": None,
            "jitterMs": None,
            "samples": [],
        }
    diffs = [abs(valid[i] - valid[i - 1]) for i in range(1, len(valid))]
    jitter = round(sum(diffs) / len(diffs), 1) if diffs else 0.0
    avg = round(sum(valid) / len(valid), 1)
    return {
        "sent": sent,
        "received": len(valid),
        "lossPct": loss_pct,
        "minMs": round(min(valid), 1),
        "avgMs": avg,
        "maxMs": round(max(valid), 1),
        "jitterMs": jitter,
        "samples": [round(v, 1) for v in valid],
    }


def estimate_distance(rssi: int | float, is_5ghz: bool, env_n: float = 3.0, cal_ref: float | None = None) -> float:
    ref = cal_ref if cal_ref is not None else (-47.0 if is_5ghz else -40.0)
    n = max(1.5, min(6.0, float(env_n)))
    d = 10 ** ((ref - float(rssi)) / (10.0 * n))
    return round(max(0.5, min(60.0, d)), 1)


def link_speed_to_signal(rx_mbps: float, tx_mbps: float) -> tuple[int, int]:
    eff = max(1.0, (rx_mbps * 0.6 + tx_mbps * 0.4) if (rx_mbps and tx_mbps) else max(rx_mbps or 0.0, tx_mbps or 0.0, 1.0))
    ratio = max(0.0, min(1.0, (math.log10(eff) - math.log10(6.0)) / (math.log10(433.0) - math.log10(6.0))))
    pct = round(12 + ratio * 86)
    rssi = round(-88 + ratio * 48)
    return pct, rssi


# --------------------------------------------------------------------------- IEEE OUI Vendor Database
def load_oui() -> dict[str, Any]:
    with _OUI_LOCK:
        if OUI_FILE.exists():
            try:
                loaded: dict[str, str] = {}
                with OUI_FILE.open("r", encoding="utf-8", errors="ignore") as fh:
                    reader = csv.reader(fh)
                    for row in reader:
                        if len(row) >= 3:
                            prefix = re.sub(r"[^0-9A-Fa-f]", "", row[1]).upper()[:6]
                            org = row[2].strip()
                            if len(prefix) == 6 and org:
                                loaded[prefix] = org
                if loaded:
                    _OUI_DB.clear()
                    _OUI_DB.update(BUILTIN_OUI)
                    _OUI_DB.update(loaded)
                    _OUI_META["source"] = "IEEE"
                    _OUI_META["count"] = len(_OUI_DB)
                    return dict(_OUI_META)
            except Exception:
                pass
        _OUI_META["source"] = "builtin"
        _OUI_META["count"] = len(_OUI_DB)
        return dict(_OUI_META)


def oui_meta() -> dict[str, Any]:
    with _OUI_LOCK:
        return dict(_OUI_META)


def vendor_of(mac: str) -> str:
    clean = re.sub(r"[^0-9A-Fa-f]", "", mac or "").upper()[:6]
    if len(clean) < 6:
        return ""
    with _OUI_LOCK:
        return _OUI_DB.get(clean, "")


def is_private_mac(mac: str) -> bool:
    try:
        first = int(re.split(r"[:-]", mac)[0], 16)
        return bool(first & 0x02)
    except Exception:
        return False


# --------------------------------------------------------------------------- Device Classifier & Security Engine
def classify_device(d: dict[str, Any]) -> tuple[str, str, str, list[str]]:
    ports = set(d.get("ports") or [])
    vendor = (d.get("vendor") or "").lower()
    text = " ".join([d.get("hostname") or "", d.get("nbname") or "", d.get("vendor") or "", d.get("ssdp") or ""]).lower()

    def has(*words: str) -> bool:
        return any(w in text for w in words)

    def vend(*brands: str) -> bool:
        return any(b in vendor for b in brands)

    if d.get("role") == "self":
        return "pc", "laptop", "high", ["self"]
    if d.get("role") == "router":
        return "router", "router", "high", ["gateway"]
    if 62078 in ports:
        return "phone", ("tablet" if "ipad" in text else "iphone"), "high", ["port_ios"]
    if 8001 in ports or 8002 in ports:
        return "tv", "tv", "high", ["port_samsung_tv"]
    if 3000 in ports or 3001 in ports:
        if "webos" in text or "lg" in vendor:
            return "tv", "tv", "high", ["port_lg_tv"]
    if 8060 in ports:
        return "tv", "streamer", "high", ["port_roku"]
    if 9100 in ports or 631 in ports or 515 in ports or has("printer", "laserjet", "epson", "canon"):
        return "printer", "printer", "high", ["port_printer"]
    if 554 in ports or 8554 in ports or 37777 in ports or vend("hikvision", "dahua", "reolink", "axis") or has("camera", "ipcam"):
        return "camera", "camera", "medium", ["port_camera"]
    if 8008 in ports or 8009 in ports:
        return "tv", "streamer", "medium", ["port_cast"]
    if has("macbook", "imac"):
        return "pc", "mac", "high", ["kw_mac"]
    if has("iphone"):
        return "phone", "iphone", "high", ["kw_phone"]
    if has("ipad", "tablet", "tab "):
        return "phone", "tablet", "medium", ["kw_tablet"]
    if has("playstation", "xbox", "nintendo", "switch") or vend("nintendo", "sony interactive"):
        return "console", "console", "high", ["port_console"]
    if 445 in ports or 139 in ports:
        if vend("synology", "qnap", "western digital") or has("nas", "diskstation"):
            return "nas", "nas", "high", ["nas"]
        return "pc", "desktop", "medium", ["smb"]
    if vend("raspberry pi"):
        return "pc", "pi", "high", ["pi"]
    if vend("espressif", "tuya", "shelly") or has("plug", "bulb", "switch", "smart"):
        return "iot", ("bulb" if "bulb" in text else "plug"), "medium", ["vendor_iot"]
    if vend("sonos", "bose"):
        return "speaker", "speaker", "high", ["kw_speaker"]
    if vend("apple"):
        return "phone", "iphone", "low", ["vendor_apple"]
    if vend("samsung"):
        return "unknown", "unknown", "low", ["vendor_ambiguous"]
    if is_private_mac(d.get("mac") or ""):
        return "phone", "phone", "low", ["private_mac"]
    if not ports and d.get("remembered"):
        return d.get("kind", "unknown"), d.get("sub", "unknown"), "low", ["remembered"]
    return "unknown", "unknown", "low", ["nothing_open"]


def security_findings(devices: list[dict[str, Any]]) -> list[dict[str, Any]]:
    risk_ports = {
        23: ("telnet", "high"),
        5555: ("adb", "high"),
        21: ("ftp", "medium"),
        3389: ("rdp", "medium"),
        5900: ("vnc", "medium"),
    }
    findings: list[dict[str, Any]] = []
    for d in devices:
        ports = d.get("ports") or []
        label = d.get("name") or d.get("vendor") or d.get("ip") or ""
        for port, (code, sev) in risk_ports.items():
            if port in ports:
                findings.append({"ip": d.get("ip", ""), "name": label, "code": code, "severity": sev, "port": port})
        if d.get("role") == "router" and 80 in ports and 443 not in ports:
            findings.append({"ip": d.get("ip", ""), "name": label, "code": "router_http", "severity": "low", "port": 80})
    order = {"high": 0, "medium": 1, "low": 2}
    findings.sort(key=lambda x: order.get(x["severity"], 9))
    return findings


def _run_short(cmd: list[str], timeout: float = 2.0) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="ignore")
        return res.stdout or ""
    except Exception:
        return ""


def inspect_firewall_status() -> tuple[str, str]:
    if IS_WIN:
        out = _run_short(["netsh", "advfirewall", "show", "allprofiles", "state"], timeout=2.5)
        if not out:
            return "warn", "Unavailable"
        # Look for ON/OFF across locales
        if re.search(r"\bOFF\b|\bINACTIF\b|\bAUS\b|\bDESACTIVADO\b", out, re.I):
            return "bad", "One or more profiles OFF"
        if re.search(r"\bON\b|\bACTIF\b|\bEIN\b|\bACTIVADO\b", out, re.I):
            return "ok", "All profiles active"
        return "warn", "Status unrecognized"

    # Linux firewall parity: ufw -> nft -> firewall-cmd
    ufw = _run_short(["ufw", "status"], timeout=1.5)
    if ufw:
        if re.search(r"Status:\s*active", ufw, re.I):
            return "ok", "ufw active"
        if re.search(r"Status:\s*inactive", ufw, re.I):
            return "warn", "ufw inactive"
    fwd = _run_short(["firewall-cmd", "--state"], timeout=1.5).strip()
    if fwd == "running":
        return "ok", "firewalld running"
    nft = _run_short(["nft", "list", "tables"], timeout=1.5).strip()
    if nft:
        return "ok", "nftables active"
    return "warn", "No active Linux firewall detected (unprivileged or disabled)"


def inspect_proxy_status() -> tuple[str, str]:
    if IS_WIN:
        try:
            import winreg  # type: ignore

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings") as k:
                enabled, _ = winreg.QueryValueEx(k, "ProxyEnable")
                pac = ""
                try:
                    pac, _ = winreg.QueryValueEx(k, "AutoConfigURL")
                except FileNotFoundError:
                    pass
                if enabled:
                    srv = ""
                    try:
                        srv, _ = winreg.QueryValueEx(k, "ProxyServer")
                    except FileNotFoundError:
                        pass
                    return "warn", f"Proxy enabled ({srv or 'configured'})"
                if pac:
                    return "warn", f"PAC script ({pac[:48]})"
                return "ok", "Direct"
        except Exception:
            return "warn", "Registry check unavailable"

    env_proxies = [f"{k}={os.environ[k]}" for k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy") if os.environ.get(k)]
    if env_proxies:
        return "warn", f"Env proxy: {', '.join(env_proxies[:2])}"
    return "ok", "Direct"


def inspect_wifi_encryption(auth: str = "") -> tuple[str, str]:
    a = (auth or "").upper()
    if not a:
        return "warn", "Unknown / Wired"
    if "OPEN" in a or "NONE" in a or "WEP" in a:
        return "bad", f"Weak/Open ({auth})"
    if "WPA3" in a or "WPA2" in a or "RSN" in a or "CCMP" in a:
        return "ok", auth
    return "warn", auth


def run_security_audit(
    net_info: dict[str, Any],
    devices: list[dict[str, Any]],
    dns_servers: list[str] | None = None,
    fw_status: tuple[str, str] | None = None,
) -> dict[str, Any]:
    gw = (net_info or {}).get("gateway") or ""
    gw_dev = next((d for d in devices if d.get("ip") == gw), None)
    gw_mac = (gw_dev or {}).get("mac") or ""
    dup_ips = [d.get("ip", "") for d in devices if gw_mac and d.get("mac") == gw_mac and d.get("ip") != gw]

    findings = security_findings(devices)
    high_med = [f for f in findings if f["severity"] in ("high", "medium")]

    enc_st, enc_det = inspect_wifi_encryption(str((net_info or {}).get("auth") or ""))
    if not (net_info or {}).get("wifi"):
        enc_st, enc_det = "ok", "Wired Ethernet"
    fw_st, fw_det = fw_status if fw_status is not None else inspect_firewall_status()
    px_st, px_det = inspect_proxy_status()

    dns_list = dns_servers or []
    dns_det = ", ".join(dns_list[:3]) if dns_list else "System default"

    checks = [
        {"id": "wifi_enc", "status": enc_st, "detail": enc_det},
        {"id": "firewall", "status": fw_st, "detail": fw_det},
        {"id": "proxy", "status": px_st, "detail": px_det},
        {"id": "dns", "status": "ok", "detail": dns_det},
        {"id": "arp", "status": "bad" if dup_ips else "ok", "detail": ", ".join(dup_ips) if dup_ips else (gw_mac or "Clean")},
        {
            "id": "ports",
            "status": "bad" if high_med else "ok",
            "detail": ", ".join(f"{f['ip']}:{f['port']} ({f['code']})" for f in high_med) if high_med else "0",
        },
    ]
    return {"checks": checks, "findings": findings, "ts": int(time.time() * 1000)}


# --------------------------------------------------------------------------- History & Outage Recorder (Thread-safe + Atomic)
def _downsample(points: list[list[Any]], target: int) -> list[list[Any]]:
    if len(points) <= target:
        return points
    size = len(points) / target
    out: list[list[Any]] = []
    for i in range(target):
        chunk = points[int(i * size) : int((i + 1) * size)]
        if not chunk:
            continue
        pings = [c[2] for c in chunk if c[2] >= 0]
        out.append([
            chunk[-1][0],
            round(sum(c[1] for c in chunk) / len(chunk)),
            round(sum(pings) / len(pings)) if pings else -1,
            round(sum(c[3] for c in chunk) / len(chunk)),
            round(sum(c[4] for c in chunk) / len(chunk)),
            min(c[5] for c in chunk),
        ])
    return out


class Recorder:
    def __init__(self, persist: bool = True) -> None:
        self._lock = threading.RLock()
        self._persist = persist
        self.history: list[list[Any]] = []
        self.events: list[dict[str, Any]] = []
        self._last_state: str = "ok"
        self._last_save: float = time.time()
        self._stop_evt = threading.Event()
        if persist:
            self.load()

    def load(self) -> None:
        h = safe_read_json(HISTORY_FILE, [])
        e = safe_read_json(EVENTS_FILE, [])
        with self._lock:
            if isinstance(h, list):
                self.history = [p for p in h if isinstance(p, list) and len(p) >= 6][-17280:]
            if isinstance(e, list):
                self.events = [ev for ev in e if isinstance(ev, dict)][-200:]

    def save(self) -> None:
        if not self._persist:
            return
        with self._lock:
            hist_copy = list(self.history[-17280:])
            ev_copy = list(self.events[-200:])
        atomic_write_json(HISTORY_FILE, hist_copy)
        atomic_write_json(EVENTS_FILE, ev_copy)
        with self._lock:
            self._last_save = time.time()

    def record_sample(self, signal_pct: int, ping_ms: int | None, rx_rate: float, tx_rate: float, internet_ok: bool) -> None:
        now_ms = int(time.time() * 1000)
        with self._lock:
            self.history.append([
                now_ms,
                max(0, int(signal_pct)),
                int(ping_ms) if ping_ms is not None else -1,
                int(max(0.0, rx_rate)),
                int(max(0.0, tx_rate)),
                1 if internet_ok else 0,
            ])
            if len(self.history) > 17280:
                self.history = self.history[-17280:]

            if ping_ms is None and not internet_ok:
                kind = "gateway"
            elif ping_ms is not None and not internet_ok:
                kind = "internet"
            elif ping_ms is None and internet_ok:
                kind = "lan"
            else:
                kind = "ok"

            if kind != self._last_state:
                if self.events and self.events[-1].get("end") is None:
                    self.events[-1]["end"] = now_ms
                if kind != "ok":
                    self.events.append({"kind": kind, "start": now_ms, "end": None})
                    self.events = self.events[-200:]
                self._last_state = kind

            if self._persist and (time.time() - self._last_save) >= 120:
                self._last_save = time.time()
                need_save = True
            else:
                need_save = False
        if need_save:
            try:
                self.save()
            except Exception:
                pass

    def series(self, hours: int = 1) -> list[list[Any]]:
        cutoff = int((time.time() - hours * 3600) * 1000)
        with self._lock:
            pts = [list(p) for p in self.history if p[0] >= cutoff]
        return _downsample(pts, 240)

    def csv_text(self) -> str:
        rows = ["time,signal_pct,router_ping_ms,download_bytes_per_s,upload_bytes_per_s,internet_ok"]
        with self._lock:
            snap = list(self.history)
        for p in snap:
            iso = time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(p[0] / 1000.0))
            rows.append(f"{iso},{p[1]},{'' if p[2] < 0 else p[2]},{p[3]},{p[4]},{p[5]}")
        return "\n".join(rows)

    def recent_events(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(e) for e in reversed(self.events[-50:])]

    def stop(self) -> None:
        self._stop_evt.set()
        try:
            self.save()
        except Exception:
            pass
