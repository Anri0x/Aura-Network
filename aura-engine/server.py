"""Wi-Fi Monitor Localhost HTTP Server & OS Platform Collectors.

Python 3.10+ standard library only — zero pip/npm packages, zero cloud/telemetry.
Compatible with Windows 10/11 and Linux.
"""

from __future__ import annotations

import concurrent.futures
import copy
import ctypes
import ctypes.wintypes
import http.server
import ipaddress
import json
import os
import platform
import re
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import extras
import features

HERE = Path(__file__).resolve().parent
IS_WIN = sys.platform == "win32"

DEFAULT_PORT = int(os.environ.get("WIFI_MONITOR_PORT", "3456") or "3456")
BIND_HOST = "127.0.0.1"

STATE_LOCK = threading.RLock()
SCAN_LOCK = threading.Lock()
SPEED_LOCK = threading.Lock()
HTTP_SCAN_LOCK = threading.Lock()
HTTP_SPEED_LOCK = threading.Lock()
CAMERA_LOCK = threading.Lock()
BUFFERBLOAT_LOCK = threading.Lock()
DOCTOR_LOCK = threading.Lock()
DNS_LOCK = threading.Lock()
STOP_EVENT = threading.Event()
POOL = concurrent.futures.ThreadPoolExecutor(max_workers=64, thread_name_prefix="wm")

RECORDER = extras.Recorder(persist=True)

METRICS: dict[str, Any] = {"booting": True}
_NET_CACHE: dict[str, Any] = {}
_NET_REFRESH_LOCK = threading.RLock()
_NET_CACHE_TS = 0.0
_SECURITY_ENV_LOCK = threading.Lock()
_SECURITY_ENV_CACHE: dict[str, Any] = {"t": 0.0, "dns": None, "fw": None}
_LAST_DEVICES: list[dict[str, Any]] = []
_PROX_HIST: list[tuple[float, int, float, int]] = []
_PING_CACHE: dict[str, Any] = {"t": 0.0, "val": None}
_LAST_SAMPLE: dict[str, Any] = {"t": 0.0, "rx": 0, "tx": 0}
_WIFI_SCAN_CACHE: dict[str, Any] = {"t": 0.0, "res": None}

KNOWN_DEVS_FILE = HERE / "devices_known.json"

SAFE_STATIC: dict[str, str] = {
    "/": "index.html",
    "/index.html": "index.html",
    "/doctor": "doctor.html",
    "/doctor.html": "doctor.html",
    "/isp-report": "isp-report.html",
    "/isp-report.html": "isp-report.html",
    "/heatmap": "heatmap.html",
    "/heatmap.html": "heatmap.html",
    "/wifi-qr": "wifi-qr.html",
    "/wifi-qr.html": "wifi-qr.html",
    "/gaming": "gaming.html",
    "/gaming.html": "gaming.html",
    "/dns": "dns.html",
    "/dns.html": "dns.html",
    "/cameras": "cameras.html",
    "/cameras.html": "cameras.html",
    "/style.css": "style.css",
    "/pages.css": "pages.css",
    "/i18n.js": "i18n.js",
    "/shell.js": "shell.js",
    "/app.js": "app.js",
    "/doctor.js": "doctor.js",
    "/isp-report.js": "isp-report.js",
    "/heatmap.js": "heatmap.js",
    "/wifi-qr.js": "wifi-qr.js",
    "/gaming.js": "gaming.js",
    "/dns.js": "dns.js",
    "/cameras.js": "cameras.js",
}

MIME_MAP = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
}

PROBE_PORTS = [
    21, 22, 23, 53, 80, 139, 443, 445, 515, 548, 554, 631,
    1935, 3000, 3389, 5000, 5555, 5900, 8000, 8001, 8002, 8008,
    8009, 8060, 8080, 8081, 8443, 8899, 9100, 34567, 37777, 62078,
]


# --------------------------------------------------------------------------- OS Helpers & Collectors
def _run(cmd: list[str], timeout: float = 4.0) -> str:
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="ignore")
        return res.stdout or ""
    except Exception:
        return ""


def _parse_netsh_interfaces(out: str) -> dict[str, Any]:
    d: dict[str, Any] = {}
    if not out:
        return d

    def grab(pats: list[str]) -> str:
        for pat in pats:
            m = re.search(pat, out, re.I | re.M)
            if m:
                return m.group(1).strip()
        return ""

    d["ssid"] = grab([r"^\s*SSID\s*:\s*(.+)$", r"^\s*Identifiant SSID\s*:\s*(.+)$"])
    d["bssid"] = grab([r"^\s*(?:AP\s+)?BSSID\s*:\s*([0-9a-f:-]+)$"]).upper()
    d["radio"] = grab([r"^\s*(?:Radio type|Type de radio|Funktyp|Тип радіо)\s*:\s*(.+)$"])
    d["auth"] = grab([r"^\s*(?:Authentication|Authentification|Authentifizierung|Автентифікація)\s*:\s*(.+)$"])
    ch_s = grab([r"^\s*(?:Channel|Canal|Kanal|Канал)\s*:\s*(\d+)"])
    if ch_s:
        d["channel"] = int(ch_s)
    sig_s = grab([r"^\s*(?:Signal|Сигнал)\s*:\s*(\d+)\s*%"])
    if sig_s:
        d["signalPct"] = max(0, min(100, int(sig_s)))
    rx_s = grab([r"^\s*(?:Receive rate \(Mbps\)|Vitesse de r[eé]ception|Швидкість приймання)\s*:\s*([\d.]+)"])
    tx_s = grab([r"^\s*(?:Transmit rate \(Mbps\)|Vitesse de transmission|Швидкість передавання)\s*:\s*([\d.]+)"])
    if rx_s:
        d["linkRx"] = float(rx_s)
    if tx_s:
        d["linkTx"] = float(tx_s)
    d["locationBlocked"] = bool(re.search(r"location permission|emplacement|Standort|розташуван", out, re.I))
    return d


def _parse_netsh_networks_bssid(out: str) -> list[dict[str, Any]]:
    nets: list[dict[str, Any]] = []
    cur_ssid = ""
    cur_auth = ""
    cur_bssid = ""
    cur_sig = 0
    cur_ch = 0

    def flush() -> None:
        nonlocal cur_bssid, cur_sig, cur_ch
        if cur_bssid:
            nets.append({
                "ssid": cur_ssid,
                "bssid": cur_bssid.upper(),
                "auth": cur_auth or "WPA2",
                "signal": max(0, min(100, cur_sig)),
                "channel": cur_ch,
            })
            cur_bssid = ""
            cur_sig = 0
            cur_ch = 0

    for raw in out.splitlines():
        line = raw.strip()
        if not line:
            continue
        m_ssid = re.match(r"^SSID\s+\d+\s*:\s*(.*)$", line, re.I)
        if m_ssid:
            flush()
            cur_ssid = m_ssid.group(1).strip()
            cur_auth = ""
            continue
        m_auth = re.match(r"^(?:Authentication|Authentification|Authentifizierung|Автентифікація)\s*:\s*(.+)$", line, re.I)
        if m_auth:
            cur_auth = m_auth.group(1).strip()
            continue
        m_bssid = re.match(r"^BSSID\s+\d+\s*:\s*([0-9a-f:.-]+)$", line, re.I)
        if m_bssid:
            flush()
            cur_bssid = m_bssid.group(1).replace("-", ":").strip()
            continue
        m_sig = re.match(r"^(?:Signal|Сигнал)\s*:\s*(\d+)\s*%$", line, re.I)
        if m_sig:
            cur_sig = int(m_sig.group(1))
            continue
        m_ch = re.match(r"^(?:Channel|Canal|Kanal|Канал)\s*:\s*(\d+)$", line, re.I)
        if m_ch:
            cur_ch = int(m_ch.group(1))
            continue
    flush()
    return nets


def _parse_nmcli_wifi(out: str) -> list[dict[str, Any]]:
    nets: list[dict[str, Any]] = []
    for line in out.splitlines():
        if not line.strip():
            continue
        # nmcli escapes colons inside fields as \:
        parts = re.split(r"(?<!\\):", line)
        if len(parts) < 5:
            continue
        ssid = parts[0].replace("\\:", ":").strip()
        bssid = parts[1].replace("\\:", ":").strip().upper()
        try:
            sig = max(0, min(100, int(parts[2].strip())))
        except ValueError:
            sig = 0
        try:
            ch = int(parts[3].strip())
        except ValueError:
            ch = 0
        auth = parts[4].replace("\\:", ":").strip() or "Open"
        if bssid:
            nets.append({"ssid": ssid, "bssid": bssid, "signal": sig, "channel": ch, "auth": "Open" if auth in ("--", "") else auth})
    return nets


def _freq_to_channel(freq_mhz: int) -> int:
    if 2412 <= freq_mhz <= 2472:
        return (freq_mhz - 2407) // 5
    if freq_mhz == 2484:
        return 14
    if 5180 <= freq_mhz <= 5885:
        return (freq_mhz - 5000) // 5
    return 0


def _parse_iw_scan(out: str) -> list[dict[str, Any]]:
    nets: list[dict[str, Any]] = []
    cur: dict[str, Any] = {}

    def flush() -> None:
        if cur.get("bssid"):
            rssi = float(cur.get("rssi", -80.0))
            pct = max(0, min(100, round((rssi + 100.0) * 2.0)))
            nets.append({
                "ssid": cur.get("ssid", ""),
                "bssid": cur["bssid"].upper(),
                "signal": pct,
                "channel": cur.get("channel") or _freq_to_channel(int(cur.get("freq", 0))),
                "auth": cur.get("auth", "Open"),
            })

    for raw in out.splitlines():
        line = raw.strip()
        m_bss = re.match(r"^BSS\s+([0-9a-f:]{17})", line, re.I)
        if m_bss:
            flush()
            cur = {"bssid": m_bss.group(1), "auth": "Open"}
            continue
        if not cur:
            continue
        if line.startswith("SSID:"):
            cur["ssid"] = line[5:].strip()
        elif line.startswith("freq:"):
            try:
                cur["freq"] = int(float(line.split(":", 1)[1].strip()))
            except ValueError:
                pass
        elif line.startswith("signal:"):
            m = re.search(r"(-?\d+(?:\.\d+)?)", line)
            if m:
                cur["rssi"] = float(m.group(1))
        elif "RSN:" in line or "WPA:" in line:
            cur["auth"] = "WPA2"
        elif line.startswith("* primary channel:"):
            try:
                cur["channel"] = int(line.split(":", 1)[1].strip())
            except ValueError:
                pass
    flush()
    return nets


def _trigger_windows_wlan_scan() -> None:
    if not IS_WIN:
        return
    try:
        wlanapi = ctypes.windll.wlanapi
        neg = ctypes.wintypes.DWORD()
        handle = ctypes.wintypes.HANDLE()
        if wlanapi.WlanOpenHandle(2, None, ctypes.byref(neg), ctypes.byref(handle)) != 0:
            return
        try:
            class GUID(ctypes.Structure):
                _fields_ = [
                    ("Data1", ctypes.c_uint32),
                    ("Data2", ctypes.c_uint16),
                    ("Data3", ctypes.c_uint16),
                    ("Data4", ctypes.c_ubyte * 8),
                ]

            class WLAN_INTERFACE_INFO(ctypes.Structure):
                _fields_ = [
                    ("InterfaceGuid", GUID),
                    ("strInterfaceDescription", ctypes.c_wchar * 256),
                    ("isState", ctypes.c_uint32),
                ]

            class WLAN_INTERFACE_INFO_LIST(ctypes.Structure):
                _fields_ = [
                    ("dwNumberOfItems", ctypes.wintypes.DWORD),
                    ("dwIndex", ctypes.wintypes.DWORD),
                    ("InterfaceInfo", WLAN_INTERFACE_INFO * 1),
                ]

            p_list = ctypes.POINTER(WLAN_INTERFACE_INFO_LIST)()
            if wlanapi.WlanEnumInterfaces(handle, None, ctypes.byref(p_list)) == 0 and p_list:
                try:
                    if p_list.contents.dwNumberOfItems > 0:
                        guid = p_list.contents.InterfaceInfo[0].InterfaceGuid
                        wlanapi.WlanScan(handle, ctypes.byref(guid), None, None, None)
                        time.sleep(1.2)
                finally:
                    wlanapi.WlanFreeMemory(p_list)
        finally:
            wlanapi.WlanCloseHandle(handle, None)
    except Exception:
        pass


def get_linux_wireless() -> dict[str, Any]:
    out: dict[str, Any] = {}
    p = Path("/proc/net/wireless")
    if p.exists():
        try:
            lines = p.read_text(encoding="utf-8", errors="ignore").splitlines()[2:]
            for line in lines:
                if ":" not in line:
                    continue
                iface, rest = line.split(":", 1)
                cols = rest.split()
                if len(cols) >= 3:
                    out["iface"] = iface.strip()
                    level = float(cols[2].rstrip("."))
                    if level < 0:
                        out["rssi"] = round(level)
                        out["signalPct"] = max(0, min(100, round((level + 100.0) * 2.0)))
                    else:
                        out["signalPct"] = max(0, min(100, round(level)))
                        out["rssi"] = round(out["signalPct"] / 2.0 - 100.0)
                    out["signalSource"] = "os_driver"
                    break
        except Exception:
            pass
    if out.get("iface"):
        iw_out = _run(["iw", "dev", out["iface"], "link"], timeout=2.0)
        if iw_out:
            m_ssid = re.search(r"SSID:\s*(.+)", iw_out)
            m_bss = re.search(r"Connected to\s+([0-9a-f:]{17})", iw_out, re.I)
            m_freq = re.search(r"freq:\s*(\d+)", iw_out)
            m_sig = re.search(r"signal:\s*(-?\d+)", iw_out)
            m_rx = re.search(r"rx bitrate:\s*([\d.]+)", iw_out)
            m_tx = re.search(r"tx bitrate:\s*([\d.]+)", iw_out)
            if m_ssid:
                out["ssid"] = m_ssid.group(1).strip()
            if m_bss:
                out["bssid"] = m_bss.group(1).upper()
            if m_freq:
                ch = _freq_to_channel(int(m_freq.group(1)))
                out["channel"] = ch
                out["band"] = "5 GHz" if ch > 14 else "2.4 GHz"
            if m_sig:
                out["rssi"] = int(m_sig.group(1))
                out["signalPct"] = max(0, min(100, round((out["rssi"] + 100.0) * 2.0)))
                out["signalSource"] = "os_driver"
            if m_rx:
                out["linkRx"] = float(m_rx.group(1))
            if m_tx:
                out["linkTx"] = float(m_tx.group(1))
    return out


def refresh_net_info() -> dict[str, Any]:
    global _NET_CACHE_TS
    with _NET_REFRESH_LOCK:
        info: dict[str, Any] = {
            "name": "",
            "desc": "",
            "status": "Down",
            "mac": "",
            "ip": "",
            "gateway": "",
            "subnet": "",
            "prefixLen": 24,
            "wifi": False,
            "ssid": "",
            "bssid": "",
            "auth": "",
            "vpn": "",
        }
        if IS_WIN:
            ps = _run([
                "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                "Get-NetIPConfiguration | Where-Object {$_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway} | Select-Object -First 1 | "
                "ForEach-Object { @{iface=$_.InterfaceAlias;desc=$_.InterfaceDescription;mac=$_.NetAdapter.MacAddress;ip=$_.IPv4Address.IPAddress;"
                "prefix=$_.IPv4Address.PrefixLength;gw=$_.IPv4DefaultGateway.NextHop} | ConvertTo-Json -Compress }",
            ], timeout=4.0)
            try:
                if ps.strip():
                    d = json.loads(ps.strip())
                    info["name"] = d.get("iface") or ""
                    info["desc"] = d.get("desc") or info["name"]
                    info["mac"] = str(d.get("mac") or "").replace("-", ":").upper()
                    info["ip"] = d.get("ip") or ""
                    info["prefixLen"] = int(d.get("prefix") or 24)
                    info["gateway"] = d.get("gw") or ""
                    info["status"] = "Up" if info["ip"] else "Down"
            except Exception:
                pass
            wlan = _parse_netsh_interfaces(_run(["netsh", "wlan", "show", "interfaces"], timeout=2.5))
            if wlan.get("ssid") or wlan.get("bssid"):
                info["wifi"] = True
                info["ssid"] = wlan.get("ssid") or ""
                info["bssid"] = wlan.get("bssid") or ""
                info["auth"] = wlan.get("auth") or ""
        else:
            rt = _run(["ip", "-4", "route", "show", "default"], timeout=2.0)
            m_rt = re.search(r"default via (\S+) dev (\S+)", rt)
            if m_rt:
                info["gateway"] = m_rt.group(1)
                info["name"] = m_rt.group(2)
                info["desc"] = m_rt.group(2)
                info["status"] = "Up"
                addr_out = _run(["ip", "-4", "-o", "addr", "show", "dev", info["name"]], timeout=2.0)
                m_ip = re.search(r"inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)", addr_out)
                if m_ip:
                    info["ip"] = m_ip.group(1)
                    info["prefixLen"] = int(m_ip.group(2))
                link_out = _run(["ip", "link", "show", "dev", info["name"]], timeout=2.0)
                m_mac = re.search(r"link/ether\s+([0-9a-f:]{17})", link_out, re.I)
                if m_mac:
                    info["mac"] = m_mac.group(1).upper()
            lw = get_linux_wireless()
            if lw.get("iface") and (lw["iface"] == info["name"] or not info["name"]):
                info["wifi"] = True
                info["ssid"] = lw.get("ssid") or ""
                info["bssid"] = lw.get("bssid") or ""
                info["name"] = info["name"] or lw["iface"]

        if info["ip"]:
            try:
                net = ipaddress.IPv4Network(f"{info['ip']}/{info['prefixLen']}", strict=False)
                info["subnet"] = str(net)
            except ValueError:
                pass

        with STATE_LOCK:
            _NET_CACHE.clear()
            _NET_CACHE.update(info)
            _NET_CACHE_TS = time.monotonic()
            return copy.deepcopy(_NET_CACHE)


def get_net_info() -> dict[str, Any]:
    with STATE_LOCK:
        if _NET_CACHE:
            return copy.deepcopy(_NET_CACHE)
    with _NET_REFRESH_LOCK:
        with STATE_LOCK:
            if _NET_CACHE:
                return copy.deepcopy(_NET_CACHE)
        return refresh_net_info()


def _get_security_env(ttl: float = 10.0) -> tuple[list[str], tuple[str, str]]:
    now = time.monotonic()
    with _SECURITY_ENV_LOCK:
        cached_dns = _SECURITY_ENV_CACHE.get("dns")
        cached_fw = _SECURITY_ENV_CACHE.get("fw")
        if cached_dns is not None and cached_fw is not None and (now - float(_SECURITY_ENV_CACHE.get("t") or 0.0)) < ttl:
            return list(cached_dns), cached_fw
        dns = features.detect_system_dns()
        fw = extras.inspect_firewall_status()
        _SECURITY_ENV_CACHE["t"] = time.monotonic()
        _SECURITY_ENV_CACHE["dns"] = list(dns)
        _SECURITY_ENV_CACHE["fw"] = fw
        return list(dns), fw


def _read_counters(iface: str) -> tuple[int, int, int, int] | None:
    if not IS_WIN:
        p = Path("/proc/net/dev")
        if not p.exists():
            return None
        try:
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines()[2:]:
                if ":" not in line:
                    continue
                name, rest = line.split(":", 1)
                if name.strip() == iface or (not iface and name.strip() != "lo"):
                    cols = rest.split()
                    if len(cols) >= 10:
                        return int(cols[0]), int(cols[1]), int(cols[8]), int(cols[9])
        except Exception:
            pass
        return None

    ps = _run([
        "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
        "Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,ReceivedUnicastPackets,SentBytes,OutboundUnicastPackets | ConvertTo-Json -Compress",
    ], timeout=2.5)
    try:
        if ps.strip():
            rows = json.loads(ps.strip())
            if isinstance(rows, dict):
                rows = [rows]
            target = next(
                (r for r in rows if iface and str(r.get("Name") or "").lower() == iface.lower()),
                rows[0] if rows else None,
            )
            if target:
                return (
                    int(target.get("ReceivedBytes") or 0),
                    int(target.get("ReceivedUnicastPackets") or 0),
                    int(target.get("SentBytes") or 0),
                    int(target.get("OutboundUnicastPackets") or 0),
                )
    except Exception:
        pass
    return None


def _is_loopback_addr(addr: str) -> bool:
    clean = (addr or "").strip().strip("[]").lower()
    return clean == "::1" or clean.startswith("127.") or clean.startswith("::ffff:127.")


def _read_connections() -> list[dict[str, Any]]:
    conns: list[dict[str, Any]] = []
    if IS_WIN:
        ps = _run([
            "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
            "Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue | Select-Object -First 20 | "
            "ForEach-Object { $p=(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName; "
            "@{LocalPort=[string]$_.LocalPort;RemoteAddress=$_.RemoteAddress;RemotePort=[string]$_.RemotePort;Process=($p ? $p : 'system')} } | ConvertTo-Json -Compress",
        ], timeout=3.0)
        try:
            if ps.strip():
                parsed = json.loads(ps.strip())
                if isinstance(parsed, dict):
                    parsed = [parsed]
                return [c for c in parsed if not _is_loopback_addr(str(c.get("RemoteAddress") or ""))][:20]
        except Exception:
            pass
        return conns

    ss_out = _run(["ss", "-tnp", "state", "established"], timeout=2.0)
    for line in ss_out.splitlines()[1:]:
        cols = line.split()
        if len(cols) < 4:
            continue
        loc, rem = cols[2], cols[3]
        if ":" not in loc or ":" not in rem:
            continue
        lport = loc.rsplit(":", 1)[-1]
        raddr, rport = rem.rsplit(":", 1)
        m_proc = re.search(r'"([^"]+)"', " ".join(cols[4:]))
        proc = m_proc.group(1) if m_proc else "system"
        if _is_loopback_addr(raddr):
            continue
        conns.append({"LocalPort": lport, "RemoteAddress": raddr.strip("[]"), "RemotePort": rport, "Process": proc})
    return conns[:20]


def ping_ms(host: str) -> int | None:
    if not host:
        return None
    cmd = ["ping", "-n", "1", "-w", "900", host] if IS_WIN else ["ping", "-c", "2", "-W", "1", host]
    out = _run(cmd, timeout=2.2)
    times = [float(x) for x in re.findall(r"(?:time|temps|Zeit)[=<]\s*([\d.]+)\s*ms", out, re.I)]
    if times:
        return max(1, round(min(times)))
    for port in (80, 443, 53):
        ms = extras.tcp_probe_ms(host, port, 0.5)
        if ms is not None:
            return round(ms)
    return None


def probe_gateway_series(gateway: str, count: int = 4) -> dict[str, Any]:
    samples: list[float | None] = []
    if gateway:
        cmd = ["ping", "-n", str(count), "-w", "900", gateway] if IS_WIN else ["ping", "-c", str(count), "-i", "0.2", "-W", "1", gateway]
        out = _run(cmd, timeout=3.5)
        samples = [float(x) for x in re.findall(r"(?:time|temps|Zeit)[=<]\s*([\d.]+)\s*ms", out, re.I)]
        if not samples:
            for _ in range(count):
                ms = None
                for p in (80, 443, 53):
                    ms = extras.tcp_probe_ms(gateway, p, 0.35)
                    if ms is not None:
                        break
                samples.append(ms)
    return extras.calc_latency_stats(samples, count)


def probe_host_series(host: str, port: int = 443, count: int = 5, timeout: float = 1.1, pause: float = 0.05) -> dict[str, Any]:
    samples: list[float | None] = []
    for i in range(count):
        ms = extras.tcp_probe_ms(host, port, timeout)
        if ms is None and port == 443:
            ms = extras.https_probe_ms(f"https://{host}/", timeout)
        samples.append(ms)
        if i + 1 < count and pause > 0:
            time.sleep(pause)
    res = extras.calc_latency_stats(samples, count)
    res["resolvedIp"] = host
    return res


def sample_metrics() -> dict[str, Any]:
    info = get_net_info()
    now = time.time()
    is_win_wlan: dict[str, Any] = {}
    lw: dict[str, Any] = {}
    if IS_WIN:
        is_win_wlan = _parse_netsh_interfaces(_run(["netsh", "wlan", "show", "interfaces"], timeout=2.0))
    else:
        lw = get_linux_wireless()

    sig_pct = is_win_wlan.get("signalPct") if IS_WIN else lw.get("signalPct")
    rssi = lw.get("rssi") if not IS_WIN else (round(sig_pct / 2.0 - 100.0) if sig_pct is not None else None)
    sig_source = "os_pct" if (IS_WIN and sig_pct is not None) else lw.get("signalSource", "unavailable")
    link_rx = is_win_wlan.get("linkRx") or lw.get("linkRx") or 0
    link_tx = is_win_wlan.get("linkTx") or lw.get("linkTx") or 0
    channel = is_win_wlan.get("channel") or lw.get("channel")
    band = ("5 GHz" if channel and channel > 14 else ("2.4 GHz" if channel else lw.get("band", "")))

    if rssi is None and (link_rx or link_tx):
        sig_pct, rssi = extras.link_speed_to_signal(float(link_rx), float(link_tx))
        sig_source = "estimated"
    elif sig_pct is None:
        sig_pct = -1
        rssi = None

    is5 = bool(channel and channel > 14)
    dist = extras.estimate_distance(rssi, is5) if rssi is not None else None

    with STATE_LOCK:
        dt = max(0.25, now - (_LAST_SAMPLE["t"] or now - 1.0))
        cnt = _read_counters(info.get("name") or "")
        rx_rate = tx_rate = 0.0
        rx_bytes = tx_bytes = rx_pkts = tx_pkts = 0
        if cnt:
            rx_bytes, rx_pkts, tx_bytes, tx_pkts = cnt
            if _LAST_SAMPLE["t"] > 0 and rx_bytes >= _LAST_SAMPLE["rx"]:
                rx_rate = (rx_bytes - _LAST_SAMPLE["rx"]) / dt
            if _LAST_SAMPLE["t"] > 0 and tx_bytes >= _LAST_SAMPLE["tx"]:
                tx_rate = (tx_bytes - _LAST_SAMPLE["tx"]) / dt
            _LAST_SAMPLE.update({"t": now, "rx": rx_bytes, "tx": tx_bytes})

        if dist is not None and rssi is not None:
            _PROX_HIST.append((now, int(rssi), float(dist), int(sig_pct)))
            if len(_PROX_HIST) > 30:
                del _PROX_HIST[:-30]

        trend, delta_m, delta_rssi = "steady", 0.0, 0.0
        if len(_PROX_HIST) >= 4:
            rec = [x for x in _PROX_HIST if now - x[0] <= 3.0]
            old = [x for x in _PROX_HIST if 3.0 < now - x[0] <= 10.0]
            if rec and old:
                delta_m = round((sum(x[2] for x in rec) / len(rec)) - (sum(x[2] for x in old) / len(old)), 1)
                delta_rssi = round((sum(x[1] for x in rec) / len(rec)) - (sum(x[1] for x in old) / len(old)), 1)
                if delta_m <= -0.3 or delta_rssi >= 1.5:
                    trend = "closer"
                elif delta_m >= 0.3 or delta_rssi <= -1.5:
                    trend = "away"
        prox_series = [x[2] for x in _PROX_HIST]

    with STATE_LOCK:
        need_ping = (now - _PING_CACHE["t"]) >= 2.5
    if need_ping and info.get("gateway"):
        p_val = ping_ms(info["gateway"])
        with STATE_LOCK:
            _PING_CACHE["t"] = now
            _PING_CACHE["val"] = p_val

    with STATE_LOCK:
        ping_val = _PING_CACHE["val"]
        conns = _read_connections()
        snap = {
            "ts": int(now * 1000),
            "os": "Windows" if IS_WIN else platform.system(),
            "python": f"Python {platform.python_version()}",
            "adapter": info.get("desc") or info.get("name") or "No Adapter",
            "iface": info.get("name") or "",
            "status": info.get("status") or "Down",
            "isWifi": bool(info.get("wifi") or is_win_wlan.get("ssid")),
            "ip": info.get("ip") or "",
            "gateway": info.get("gateway") or "",
            "mac": info.get("mac") or "",
            "ssid": is_win_wlan.get("ssid") or lw.get("ssid") or info.get("ssid") or "",
            "bssid": is_win_wlan.get("bssid") or lw.get("bssid") or info.get("bssid") or "",
            "band": band,
            "channel": channel,
            "radio": is_win_wlan.get("radio") or ("802.11" if (info.get("wifi") or lw.get("ssid")) else ""),
            "signalPct": sig_pct,
            "rssi": rssi,
            "signalSource": sig_source,
            "locationBlocked": bool(is_win_wlan.get("locationBlocked")),
            "distance": dist,
            "is5Ghz": is5,
            "linkRx": link_rx,
            "linkTx": link_tx,
            "ping": ping_val,
            "vpn": info.get("vpn") or "",
            "proximity": {"trend": trend, "deltaM": delta_m, "deltaRssi": delta_rssi, "series": prox_series},
            "traffic": {"rxBytes": rx_bytes, "txBytes": tx_bytes, "rxRate": round(rx_rate), "txRate": round(tx_rate), "rxPackets": rx_pkts, "txPackets": tx_pkts},
            "connections": conns,
        }
        METRICS.clear()
        METRICS.update(snap)
        return copy.deepcopy(METRICS)


def scan_wifi_networks(force: bool = False) -> dict[str, Any]:
    now = time.time()
    with STATE_LOCK:
        if not force and _WIFI_SCAN_CACHE["res"] and (now - _WIFI_SCAN_CACHE["t"]) < 8.0:
            return copy.deepcopy(_WIFI_SCAN_CACHE["res"])
        cur = copy.deepcopy(METRICS)

    our_ssid = (cur.get("ssid") or "").strip().lower()
    our_bssid = (cur.get("bssid") or "").upper()
    our_ch = cur.get("channel")
    raw_nets: list[dict[str, Any]] = []
    blocked = False

    if IS_WIN:
        _trigger_windows_wlan_scan()
        out = _run(["netsh", "wlan", "show", "networks", "mode=bssid"], timeout=4.0)
        if re.search(r"location permission|emplacement|Standort|розташуван", out, re.I):
            blocked = True
        raw_nets = _parse_netsh_networks_bssid(out)
    else:
        nm_out = _run(["nmcli", "-t", "-f", "SSID,BSSID,SIGNAL,CHAN,SECURITY", "dev", "wifi", "list"], timeout=6.0)
        if nm_out.strip():
            raw_nets = _parse_nmcli_wifi(nm_out)
        else:
            iface = cur.get("iface") or ""
            if iface:
                iw_out = _run(["iw", "dev", iface, "scan"], timeout=6.0)
                raw_nets = _parse_iw_scan(iw_out)

    cleaned: list[dict[str, Any]] = []
    for n in raw_nets:
        bssid = (n.get("bssid") or "").upper()
        ssid = n.get("ssid") or ""
        ch = int(n.get("channel") or 0)
        is_ours = bool((our_bssid and bssid == our_bssid) or (our_ssid and ssid.lower() == our_ssid and (not our_ch or ch == our_ch)))
        band = "5" if ch > 14 else "2.4"
        overlaps = False
        if not is_ours and our_ch:
            if band == "2.4" and our_ch <= 14:
                overlaps = abs(ch - our_ch) <= 3
            elif band == "5" and our_ch > 14:
                overlaps = ch == our_ch
        auth_l = str(n.get("auth") or "").lower()
        is_open = auth_l in ("open", "none", "--", "")
        cleaned.append({**n, "isOpen": is_open, "band": band, "isOurs": is_ours, "overlapsUs": overlaps})

    cleaned.sort(key=lambda x: (not x["isOurs"], -x["signal"]))
    neighbors = [n for n in cleaned if not n["isOurs"]]
    scores24: dict[int, float] = {c: 0.0 for c in range(1, 14)}
    counts24: dict[int, int] = {c: 0 for c in range(1, 14)}
    counts5: dict[int, int] = {c: 0 for c in (36, 40, 44, 48, 149, 153, 157, 161)}

    for n in neighbors:
        ch = n["channel"]
        if ch <= 14:
            if ch in counts24:
                counts24[ch] += 1
            for c in range(1, 14):
                scores24[c] += n["signal"] * max(0.0, 1.0 - abs(c - ch) / 4.5)
        elif ch in counts5:
            counts5[ch] += 1

    rec24 = our_ch if (our_ch and our_ch <= 14 and scores24.get(our_ch, 1) == 0) else min((1, 6, 11), key=lambda c: scores24[c])
    rec5 = our_ch if (our_ch and our_ch in counts5 and counts5[our_ch] == 0) else min(counts5, key=lambda c: counts5[c])
    open_nets = [n for n in cleaned if n["isOpen"] and not n["isOurs"]]
    free24 = sorted([c for c, cnt in counts24.items() if cnt == 0], key=lambda c: scores24[c])[:4]
    free5 = [c for c, cnt in counts5.items() if cnt == 0]

    res = {
        "blocked": blocked,
        "networks": cleaned,
        "neighborCount": len(neighbors),
        "overlappingCount": sum(1 for n in neighbors if n["overlapsUs"]),
        "openCount": len(open_nets),
        "bestOpen": open_nets[0] if open_nets else None,
        "free24": free24,
        "free5": free5,
        "scores24": {str(k): round(v) for k, v in scores24.items()},
        "counts24": {str(k): v for k, v in counts24.items()},
        "counts5": {str(k): v for k, v in counts5.items()},
        "rec24": rec24,
        "rec5": rec5,
        "ours": {"channel": our_ch, "ssid": cur.get("ssid") or "", "signal": cur.get("signalPct"), "band": "5" if (our_ch or 0) > 14 else "2.4"},
    }
    with STATE_LOCK:
        _WIFI_SCAN_CACHE["t"] = time.time()
        _WIFI_SCAN_CACHE["res"] = res
    return copy.deepcopy(res)


def _ssdp_discover(timeout: float = 1.2) -> dict[str, str]:
    msg = b"M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n"
    locs: dict[str, str] = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.settimeout(timeout)
    try:
        sock.sendto(msg, ("239.255.255.250", 1900))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, addr = sock.recvfrom(2048)
                ip = addr[0]
                m = re.search(r"^LOCATION:\s*(\S+)", data.decode("utf-8", errors="ignore"), re.I | re.M)
                if m and ip not in locs:
                    locs[ip] = m.group(1).strip()
            except socket.timeout:
                break
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except OSError:
            pass

    names: dict[str, str] = {}
    for ip, loc in list(locs.items())[:20]:
        xml = extras.safe_http_get_text(loc, expected_host=ip, timeout=1.0, max_bytes=16384)
        if xml:
            m_fn = re.search(r"<friendlyName>([^<]+)</friendlyName>", xml, re.I)
            if m_fn:
                names[ip] = m_fn.group(1).strip()[:60]
    return names


def _compute_scan_hosts(subnet_str: str, my_ip: str, gw_ip: str = "") -> tuple[ipaddress.IPv4Network, list[str]]:
    try:
        net = ipaddress.IPv4Network(subnet_str or f"{my_ip}/24", strict=False)
    except ValueError:
        net = ipaddress.IPv4Network(f"{my_ip}/24", strict=False)

    if net.num_addresses <= 1026:
        hosts = [str(h) for h in net.hosts()]
    else:
        local_24 = ipaddress.IPv4Network(f"{my_ip}/24", strict=False)
        hosts = [str(h) for h in local_24.hosts()]
        if gw_ip and extras.is_valid_ipv4(gw_ip) and gw_ip not in hosts:
            hosts.insert(0, gw_ip)
    return net, hosts


def scan_devices() -> dict[str, Any]:
    with SCAN_LOCK:
        started = time.perf_counter()
        info = get_net_info()
        my_ip = info.get("ip") or ""
        gw_ip = info.get("gateway") or ""
        if not my_ip:
            return {"devices": [], "error": "no_ip"}

        net, hosts = _compute_scan_hosts(info.get("subnet") or "", my_ip, gw_ip)

        def _poke(target_ip: str) -> None:
            if IS_WIN:
                try:
                    iphlp = ctypes.windll.iphlpapi
                    dest = struct.unpack("<I", socket.inet_aton(target_ip))[0]
                    mac_buf = (ctypes.c_ubyte * 6)()
                    mac_len = ctypes.c_ulong(6)
                    iphlp.SendARP(dest, 0, mac_buf, ctypes.byref(mac_len))
                    return
                except Exception:
                    pass
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                s.sendto(b"\x00", (target_ip, 9))
            except OSError:
                pass
            finally:
                s.close()

        list(POOL.map(_poke, hosts))
        time.sleep(0.25)

        arp_map: dict[str, str] = {}
        if IS_WIN:
            arp_out = _run(["arp", "-a"], timeout=2.0)
            for m in re.finditer(r"(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f-]{17})", arp_out, re.I):
                arp_map[m.group(1)] = m.group(2).replace("-", ":").upper()
        else:
            p_arp = Path("/proc/net/arp")
            if p_arp.exists():
                for line in p_arp.read_text(encoding="utf-8", errors="ignore").splitlines()[1:]:
                    cols = line.split()
                    if len(cols) >= 4 and cols[3] != "00:00:00:00:00:00":
                        arp_map[cols[0]] = cols[3].upper()
            neigh_out = _run(["ip", "-4", "neigh", "show"], timeout=1.5)
            for m in re.finditer(r"^(\d+\.\d+\.\d+\.\d+)\s+dev\s+\S+\s+lladdr\s+([0-9a-f:]{17})", neigh_out, re.I | re.M):
                arp_map.setdefault(m.group(1), m.group(2).upper())

        if my_ip and info.get("mac"):
            arp_map[my_ip] = info["mac"]

        ssdp_names = _ssdp_discover(1.0)
        devices: list[dict[str, Any]] = []

        def _inspect(ip: str, mac: str) -> dict[str, Any]:
            role = "self" if ip == my_ip else ("router" if ip == gw_ip else "device")
            hostname = ""
            try:
                hostname = socket.gethostbyaddr(ip)[0]
            except OSError:
                pass
            open_ports = [p for p, ms in zip(PROBE_PORTS, [extras.tcp_probe_ms(ip, p, 0.25) for p in PROBE_PORTS]) if ms is not None] if role != "self" else []
            vendor = extras.vendor_of(mac)
            d = {
                "ip": ip,
                "mac": mac,
                "role": role,
                "vendor": vendor,
                "private": extras.is_private_mac(mac),
                "hostname": hostname,
                "nbname": "",
                "ssdp": ssdp_names.get(ip, ""),
                "ports": open_ports,
            }
            kind, sub, conf, ev = extras.classify_device(d)
            d.update({
                "kind": kind,
                "sub": sub,
                "confidence": conf,
                "evidence": ev,
                "name": ssdp_names.get(ip) or hostname or vendor or "",
            })
            return d

        futures = [POOL.submit(_inspect, ip, mac) for ip, mac in arp_map.items() if ipaddress.IPv4Address(ip) in net]
        for fut in futures:
            try:
                devices.append(fut.result())
            except Exception:
                pass

        devices.sort(key=lambda d: (0 if d["role"] == "router" else (1 if d["role"] == "self" else 2), tuple(int(x) for x in d["ip"].split("."))))
        with STATE_LOCK:
            _LAST_DEVICES.clear()
            _LAST_DEVICES.extend(devices)

        return {
            "devices": devices,
            "seconds": round(time.perf_counter() - started, 1),
            "lanBlocked": False,
            "vpn": info.get("vpn") or "",
            "subnet": str(net),
            "oui": extras.oui_meta(),
            "security": extras.security_findings(devices),
        }


def send_wol(mac: str) -> None:
    hex_s = re.sub(r"[^0-9a-fA-F]", "", mac or "")
    if len(hex_s) != 12:
        raise ValueError("Invalid MAC address")
    pkt = b"\xff" * 6 + bytes.fromhex(hex_s) * 16
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(pkt, ("255.255.255.255", 9))
    finally:
        sock.close()


def detect_isp() -> dict[str, str]:
    for url in ("https://ipwho.is/", "https://ipinfo.io/json"):
        txt = extras.safe_http_get_text(url, timeout=3.0, max_bytes=16384)
        if not txt:
            continue
        try:
            d = json.loads(txt)
            ip = d.get("ip") or ""
            isp = ((d.get("connection") or {}).get("isp")) or d.get("org") or ""
            city = d.get("city") or ""
            country = d.get("country_code") or d.get("country") or ""
            if ip or isp:
                return {"ip": ip, "isp": isp, "loc": ", ".join(x for x in (city, country) if x)}
        except Exception:
            pass
    return {"ip": "", "isp": "", "loc": ""}


def _timed_download(url: str, max_s: float = 3.5, max_bytes: int = 20_000_000) -> float:
    req = urllib.request.Request(url, headers={"User-Agent": "WiFi-Monitor/3.0"})
    with urllib.request.urlopen(req, timeout=max_s + 1.5) as resp:
        warmed = False
        start = time.perf_counter()
        total = 0
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            if not warmed:
                warmed = True
                start = time.perf_counter()
                continue
            total += len(chunk)
            if (time.perf_counter() - start) >= max_s or total >= max_bytes:
                break
    elapsed = max(0.05, time.perf_counter() - start)
    if total < 100_000:
        raise ValueError("Too little data")
    return round((total * 8) / elapsed / 1e5, 1)


def speed_test() -> dict[str, Any]:
    with SPEED_LOCK:
        sources: list[dict[str, Any]] = []
        speeds: list[float] = []
        for name, url in extras.DOWNLOAD_SOURCES:
            try:
                mbps = _timed_download(url)
                sources.append({"name": name, "ok": True, "mbps": mbps})
                speeds.append(mbps)
            except Exception as err:
                sources.append({"name": name, "ok": False, "error": str(err)[:80]})
            if len(speeds) >= 2:
                break

        latencies = [
            round(ms)
            for host, port in extras.LATENCY_TARGETS
            for ms in [extras.tcp_probe_ms(host, port, 1.5) or extras.https_probe_ms(f"https://{host}/", 1.5)]
            if ms is not None
        ]
        if not speeds:
            info = get_net_info()
            return {
                "ok": False,
                "sources": sources,
                "latency": min(latencies) if latencies else None,
                "diag": {
                    "adapter": bool(info.get("ip")),
                    "vpn": info.get("vpn") or "",
                    "gateway": ping_ms(info.get("gateway") or "") is not None,
                    "dns": bool(latencies),
                    "tcp": bool(latencies),
                },
            }

        speeds.sort()
        down = speeds[len(speeds) // 2] if len(speeds) % 2 else max(speeds)
        up = None
        up_server = ""
        payload = b"a" * 1_000_000
        for name, url in extras.UPLOAD_TARGETS:
            try:
                t0 = time.perf_counter()
                req = urllib.request.Request(url, data=payload, method="POST", headers={"Content-Type": "application/octet-stream", "User-Agent": "WiFi-Monitor/3.0"})
                with urllib.request.urlopen(req, timeout=6.0) as resp:
                    resp.read(1024)
                up = round((len(payload) * 8) / max(0.05, time.perf_counter() - t0) / 1e5, 1)
                up_server = name
                break
            except Exception:
                pass

        latencies.sort()
        return {
            "ok": True,
            "down": down,
            "up": up,
            "upServer": up_server,
            "isp": detect_isp(),
            "latency": latencies[len(latencies) // 2] if latencies else None,
            "sources": sources,
        }


# --------------------------------------------------------------------------- HTTP Request Handler & Guard
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_port: int = DEFAULT_PORT

    def log_message(self, format: str, *args: Any) -> None:
        return

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        allowed = {"127.0.0.1", "localhost", "[::1]", "::1"}
        if host in allowed:
            return True
        if ":" in host and not host.startswith("["):
            h_only, p_str = host.rsplit(":", 1)
            return h_only in ("127.0.0.1", "localhost") and p_str.isdigit()
        if host.startswith("[::1]:"):
            return host.split("]:", 1)[1].isdigit()
        return False

    def _csrf_ok(self) -> bool:
        return (self.headers.get("X-Requested-With") or "").strip() == "wifi-monitor"

    def _security_headers(self) -> dict[str, str]:
        return {
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "X-Frame-Options": "SAMEORIGIN",
            "Content-Security-Policy": (
                "default-src 'self'; img-src 'self' data: blob:; "
                "style-src 'self' 'unsafe-inline'; connect-src 'self'; "
                "object-src 'none'; base-uri 'self'"
            ),
        }

    def _send(self, code: int, body: bytes, ctype: str = "application/json; charset=utf-8", extra: dict[str, str] | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if code >= 400:
            self.close_connection = True
            self.send_header("Connection", "close")
        for k, v in self._security_headers().items():
            self.send_header(k, v)
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        try:
            self.end_headers()
            self.wfile.write(body)
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True

    def _json(self, code: int, obj: Any) -> None:
        self._send(code, json.dumps(obj).encode("utf-8"))

    def _read_json_body(self, max_len: int = 3_500_000) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            raise ValueError("Invalid Content-Length")
        if length < 0 or length > max_len:
            raise ValueError("Payload too large")
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("JSON body must be an object")
        return data

    def do_GET(self) -> None:
        if not self._host_ok():
            return self._json(403, {"ok": False, "error": "invalid_host"})

        parsed = urllib.parse.urlparse(self.path)
        req_path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query)

        # Explicitly reject GET on sensitive credential / heavy mutation endpoints (SEC-02 / SEC-03)
        if req_path in (
            "/api/wifi-credentials",
            "/api/devices",
            "/api/speedtest",
            "/api/doctor",
            "/api/gaming/bufferbloat",
            "/api/dns/benchmark",
            "/api/cameras/scan",
        ):
            return self._json(405, {"ok": False, "error": "use_post_with_csrf"})

        if req_path == "/api/info":
            return self._json(200, {
                "os": "Windows" if IS_WIN else platform.system(),
                "python": platform.python_version(),
                "oui": extras.oui_meta(),
            })
        if req_path == "/api/metrics":
            with STATE_LOCK:
                snap = copy.deepcopy(METRICS)
            return self._json(200, snap)
        if req_path == "/api/history":
            rng = (qs.get("range") or ["1h"])[0]
            hrs = {"1h": 1, "6h": 6, "24h": 24}.get(rng, 1)
            return self._json(200, {"points": RECORDER.series(hrs), "hours": hrs})
        if req_path == "/api/history.csv":
            csv_bytes = RECORDER.csv_text().encode("utf-8")
            return self._send(200, csv_bytes, "text/csv; charset=utf-8", {"Content-Disposition": 'attachment; filename="wifi-history.csv"'})
        if req_path == "/api/events":
            return self._json(200, {"events": RECORDER.recent_events()})
        if req_path == "/api/channels":
            return self._json(200, scan_wifi_networks(force=False))
        if req_path == "/api/security":
            with STATE_LOCK:
                devs = copy.deepcopy(_LAST_DEVICES)
            net_info = get_net_info()
            dns_servers, fw_status = _get_security_env()
            return self._json(200, extras.run_security_audit(net_info, devs, dns_servers, fw_status=fw_status))
        if req_path == "/api/doctor/history":
            return self._json(200, {"history": features.get_doctor_history()})
        if req_path == "/api/isp-report":
            with STATE_LOCK:
                snap = copy.deepcopy(METRICS)
            return self._json(200, features.build_isp_report(RECORDER, snap))
        if req_path == "/api/heatmap":
            return self._json(200, features.load_heatmap())
        if req_path == "/api/gaming/live":
            info = get_net_info()
            return self._json(200, features.probe_live_jitter(info.get("gateway") or "", probe_host_series, probe_gateway_series))
        if req_path == "/api/gaming/regions":
            return self._json(200, features.probe_gaming_regions(probe_host_series))
        if req_path == "/api/cameras/track":
            bssid = (qs.get("bssid") or [""])[0]
            return self._json(200, features.track_wifi_bssid(bssid, lambda: scan_wifi_networks(force=True)))

        if req_path in SAFE_STATIC:
            fpath = HERE / SAFE_STATIC[req_path]
            if fpath.is_file():
                ctype = MIME_MAP.get(fpath.suffix.lower(), "application/octet-stream")
                return self._send(200, fpath.read_bytes(), ctype, {"Cache-Control": "no-cache"})
        return self._send(404, b"Not Found", "text/plain; charset=utf-8")

    def _drain_small_body(self, limit: int = 16384) -> None:
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return
        if 0 < length <= limit:
            try:
                self.rfile.read(length)
            except OSError:
                pass

    def do_POST(self) -> None:
        if not self._host_ok():
            self._drain_small_body()
            return self._json(403, {"ok": False, "error": "invalid_host"})
        if not self._csrf_ok():
            self._drain_small_body()
            return self._json(403, {"ok": False, "error": "forbidden"})

        parsed = urllib.parse.urlparse(self.path)
        req_path = parsed.path.rstrip("/") or "/"
        qs = urllib.parse.parse_qs(parsed.query)

        try:
            body = self._read_json_body()
        except ValueError as err:
            return self._json(400, {"ok": False, "error": str(err)})

        try:
            if req_path == "/api/wol":
                send_wol(str(body.get("mac") or ""))
                return self._json(200, {"ok": True})
            if req_path == "/api/open-location":
                if IS_WIN:
                    try:
                        os.startfile("ms-settings:privacy-location")  # type: ignore[attr-defined]
                    except Exception:
                        pass
                return self._json(200, {"ok": True})
            if req_path == "/api/isp-report/profile":
                features.save_isp_profile(body)
                with STATE_LOCK:
                    snap = copy.deepcopy(METRICS)
                return self._json(200, features.build_isp_report(RECORDER, snap))
            if req_path == "/api/isp-report/verify":
                with STATE_LOCK:
                    snap = copy.deepcopy(METRICS)
                gw_stats = probe_gateway_series(snap.get("gateway") or "", 4)
                ext_stats = probe_host_series("1.1.1.1", 443, 5, 1.1, 0.04)
                sp = speed_test()
                features.record_speed_run(sp)
                return self._json(200, features.build_isp_report(RECORDER, snap, {"gateway": gw_stats, "internet": ext_stats, "speed": sp}))
            if req_path == "/api/heatmap":
                return self._json(200, features.save_heatmap(body))
            if req_path == "/api/wifi-qr":
                return self._json(200, features.generate_wifi_qr(body.get("ssid", ""), body.get("password", ""), body.get("auth", "WPA"), bool(body.get("hidden", False))))
            if req_path == "/api/wifi-credentials":
                with STATE_LOCK:
                    ssid = METRICS.get("ssid") or ""
                return self._json(200, features.get_wifi_credentials(ssid))
            if req_path == "/api/devices":
                if not HTTP_SCAN_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    return self._json(200, scan_devices())
                finally:
                    HTTP_SCAN_LOCK.release()
            if req_path == "/api/speedtest":
                if not HTTP_SPEED_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    res = speed_test()
                    features.record_speed_run(res)
                    return self._json(200, res)
                finally:
                    HTTP_SPEED_LOCK.release()
            if req_path == "/api/doctor":
                if not DOCTOR_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    with STATE_LOCK:
                        snap = copy.deepcopy(METRICS)
                    return self._json(200, features.run_doctor(snap, probe_gateway_series, probe_host_series, lambda: scan_wifi_networks(force=True)))
                finally:
                    DOCTOR_LOCK.release()
            if req_path == "/api/gaming/bufferbloat":
                if not BUFFERBLOAT_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    return self._json(200, features.run_bufferbloat_test(extras.DOWNLOAD_SOURCES, extras.UPLOAD_TARGETS, probe_host_series))
                finally:
                    BUFFERBLOAT_LOCK.release()
            if req_path == "/api/dns/benchmark":
                if not DNS_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    custom = str(body.get("custom") or (qs.get("custom") or [""])[0] or "")
                    with STATE_LOCK:
                        iface = METRICS.get("iface") or "Wi-Fi"
                    return self._json(200, features.run_dns_benchmark(iface, custom))
                finally:
                    DNS_LOCK.release()
            if req_path == "/api/cameras/scan":
                if not CAMERA_LOCK.acquire(blocking=False):
                    return self._json(429, {"ok": False, "error": "scan_in_progress"})
                try:
                    with STATE_LOCK:
                        snap = copy.deepcopy(METRICS)
                    devs = scan_devices()
                    return self._json(200, features.scan_hidden_cameras(devs, snap, lambda: scan_wifi_networks(force=True)))
                finally:
                    CAMERA_LOCK.release()
        except ValueError as err:
            return self._json(400, {"ok": False, "error": str(err)})
        except Exception as err:
            return self._json(500, {"ok": False, "error": str(err)})

        return self._json(404, {"ok": False, "error": "not_found"})


# --------------------------------------------------------------------------- Background Collectors & Entrypoint
def _netinfo_loop() -> None:
    while not STOP_EVENT.wait(15.0):
        try:
            refresh_net_info()
        except Exception:
            pass


def _metrics_loop() -> None:
    last_rec = 0.0
    while not STOP_EVENT.is_set():
        try:
            snap = sample_metrics()
            now = time.time()
            if (now - last_rec) >= 5.0:
                last_rec = now
                inet_ok = extras.tcp_probe_ms("1.1.1.1", 443, 0.9) is not None
                RECORDER.record_sample(
                    int(snap.get("signalPct") or 0),
                    snap.get("ping"),
                    float((snap.get("traffic") or {}).get("rxRate") or 0.0),
                    float((snap.get("traffic") or {}).get("txRate") or 0.0),
                    inet_ok,
                )
        except Exception:
            pass
        STOP_EVENT.wait(1.0)


class LocalServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def create_server(port: int = DEFAULT_PORT) -> LocalServer:
    Handler.server_port = port
    return LocalServer((BIND_HOST, port), Handler)


def main() -> None:
    extras.load_oui()
    refresh_net_info()
    sample_metrics()

    threading.Thread(target=_netinfo_loop, daemon=True, name="netinfo").start()
    threading.Thread(target=_metrics_loop, daemon=True, name="metrics").start()

    httpd = create_server(DEFAULT_PORT)

    def _shutdown(signum: int, _frame: Any) -> None:
        STOP_EVENT.set()
        RECORDER.stop()
        POOL.shutdown(wait=False)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    for sig in (signal.SIGINT, getattr(signal, "SIGTERM", signal.SIGINT)):
        try:
            signal.signal(sig, _shutdown)
        except Exception:
            pass

    print(f"Wi-Fi Monitor -> http://{BIND_HOST}:{DEFAULT_PORT}", flush=True)
    try:
        httpd.serve_forever()
    finally:
        STOP_EVENT.set()
        RECORDER.stop()
        httpd.server_close()
        POOL.shutdown(wait=False)


if __name__ == "__main__":
    main()
