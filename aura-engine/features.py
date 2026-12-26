"""Dedicated feature engines (1–7) for Wi-Fi Monitor.

1. Smart Network Doctor
2. ISP Evidence & SLA Report
3. Interactive Wi-Fi Floorplan Heatmap
4. Guest Wi-Fi QR Code Studio & Local Profile Reader
5. Gaming & Video-Call Stability / Bufferbloat Center
6. Fastest DNS Benchmark (RFC 1035 UDP port-53 + OS-aware upstream DNS)
7. Hidden Camera, Off-Network Radio & BLE Beacon Scanner

Python 3.10+ standard library only (with local extras & qrcode_gen modules).
"""

from __future__ import annotations

import base64
import concurrent.futures
import copy
import html
import ipaddress
import math
import os
import random
import re
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

import extras
import qrcode_gen

HERE = Path(__file__).resolve().parent
IS_WIN = sys.platform == "win32"

DOCTOR_FILE = HERE / "doctor_history.json"
ISP_PROFILE_FILE = HERE / "isp_profile.json"
SPEED_HISTORY_FILE = HERE / "speed_history.json"
HEATMAP_FILE = HERE / "heatmap.json"

_STATE_LOCK = threading.RLock()

# --------------------------------------------------------------------------- Heatmap Constants & Math
PX_PER_METER = 48.0
TX_REF_DBM = -36.0
WALL_LOSS_DB: dict[str, float] = {
    "glass": 2.0,
    "drywall": 3.5,
    "brick": 8.0,
    "concrete": 13.0,
}
RASTER_DATA_PREFIXES = (
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/webp;base64,",
)

DEFAULT_HEATMAP: dict[str, Any] = {
    "width": 900,
    "height": 520,
    "rooms": [
        {"id": "r1", "name": "Living Room", "x": 60, "y": 60, "w": 380, "h": 240},
        {"id": "r2", "name": "Bedroom", "x": 440, "y": 60, "w": 360, "h": 240},
        {"id": "r3", "name": "Kitchen / Study", "x": 60, "y": 300, "w": 380, "h": 170},
        {"id": "r4", "name": "Balcony / Bath", "x": 440, "y": 300, "w": 360, "h": 170},
    ],
    "walls": [
        {"id": "w1", "x1": 440, "y1": 60, "x2": 440, "y2": 470, "material": "brick"},
        {"id": "w2", "x1": 60, "y1": 300, "x2": 800, "y2": 300, "material": "drywall"},
    ],
    "router": {"x": 220, "y": 170},
    "points": [],
    "bgImage": "",
}


def _ccw(ax: float, ay: float, bx: float, by: float, cx: float, cy: float) -> bool:
    return (cy - ay) * (bx - ax) > (by - ay) * (cx - ax)


def _segments_intersect(ax: float, ay: float, bx: float, by: float, cx: float, cy: float, dx: float, dy: float) -> bool:
    if max(ax, bx) < min(cx, dx) or max(cx, dx) < min(ax, bx):
        return False
    if max(ay, by) < min(cy, dy) or max(cy, dy) < min(ay, by):
        return False
    return (_ccw(ax, ay, cx, cy, dx, dy) != _ccw(bx, by, cx, cy, dx, dy)) and (
        _ccw(ax, ay, bx, by, cx, cy) != _ccw(ax, ay, bx, by, dx, dy)
    )


def _wall_attenuation_between(ax: float, ay: float, bx: float, by: float, walls: list[dict[str, Any]]) -> float:
    loss = 0.0
    for w in walls or []:
        if _segments_intersect(ax, ay, bx, by, w["x1"], w["y1"], w["x2"], w["y2"]):
            loss += WALL_LOSS_DB.get(w.get("material", "drywall"), 4.0)
    return loss


def _predict_rssi_from_source(
    sx: float,
    sy: float,
    tx: float,
    ty: float,
    walls: list[dict[str, Any]],
    px_per_meter: float = PX_PER_METER,
    tx_ref_dbm: float = TX_REF_DBM,
) -> float:
    dist_px = math.hypot(tx - sx, ty - sy)
    dist_m = max(0.6, dist_px / px_per_meter)
    free_loss = 20.0 * math.log10(dist_m) * 1.35
    w_loss = _wall_attenuation_between(sx, sy, tx, ty, walls)
    return round(max(-95.0, min(-30.0, tx_ref_dbm - free_loss - w_loss)), 1)


def _estimate_field_rssi(
    x: float,
    y: float,
    points: list[dict[str, Any]],
    router: dict[str, Any] | None,
    walls: list[dict[str, Any]],
) -> float:
    if not points and not router:
        return -65.0
    if not points and router:
        return _predict_rssi_from_source(router["x"], router["y"], x, y, walls)
    num = 0.0
    den = 0.0
    for p in points:
        d = math.hypot(x - p["x"], y - p["y"])
        if d < 6.0:
            return float(p["rssi"])
        cl = _wall_attenuation_between(p["x"], p["y"], x, y, walls)
        eff_d = d + cl * 18.0
        w = 1.0 / ((eff_d / 55.0) ** 2.1)
        num += w * (float(p["rssi"]) - cl * 0.45)
        den += w
    if router:
        num += 0.18 * _predict_rssi_from_source(router["x"], router["y"], x, y, walls)
        den += 0.18
    return round(max(-95.0, min(-30.0, num / den)), 1)


def analyze_heatmap(state: dict[str, Any]) -> dict[str, Any]:
    w = max(300, int(state.get("width") or 900))
    h = max(240, int(state.get("height") or 520))
    rooms = state.get("rooms") or []
    walls = state.get("walls") or []
    points = state.get("points") or []
    router = state.get("router")

    min_x, min_y, max_x, max_y = 60, 60, w - 60, h - 60
    if rooms:
        min_x = max(20, min(int(r["x"]) for r in rooms))
        min_y = max(20, min(int(r["y"]) for r in rooms))
        max_x = min(w - 20, max(int(r["x"] + r["w"]) for r in rooms))
        max_y = min(h - 20, max(int(r["y"] + r["h"]) for r in rooms))
    elif points:
        min_x = max(30, min(int(p["x"]) for p in points) - 60)
        min_y = max(30, min(int(p["y"]) for p in points) - 60)
        max_x = min(w - 30, max(int(p["x"]) for p in points) + 60)
        max_y = min(h - 30, max(int(p["y"]) for p in points) + 60)
    if max_x <= min_x + 40:
        min_x, max_x = 50, w - 50
    if max_y <= min_y + 40:
        min_y, max_y = 50, h - 50

    cols, rows = 16, 10
    step_x = (max_x - min_x) / cols
    step_y = (max_y - min_y) / rows
    sample_cells: list[tuple[int, int, float]] = []
    for gy in range(rows):
        cy = round(min_y + (gy + 0.5) * step_y)
        for gx in range(cols):
            cx = round(min_x + (gx + 0.5) * step_x)
            if rooms:
                inside = any(r["x"] <= cx <= r["x"] + r["w"] and r["y"] <= cy <= r["y"] + r["h"] for r in rooms)
                if not inside:
                    continue
            sample_cells.append((cx, cy, _estimate_field_rssi(cx, cy, points, router, walls)))
    if not sample_cells:
        sample_cells.append((w // 2, h // 2, -60.0))

    rssis = [c[2] for c in sample_cells]
    total = len(rssis)
    good = sum(1 for v in rssis if v >= -67.0)
    fair = sum(1 for v in rssis if -75.0 <= v < -67.0)
    dead = sum(1 for v in rssis if v < -75.0)
    dead_pct = round((dead * 1000.0) / total) / 10.0
    weakest_pt = min(points, key=lambda p: p.get("rssi", 0)) if points else None

    cand_coords = [(c[0], c[1]) for idx, c in enumerate(sample_cells) if idx % 2 == 0] or [(w // 2, h // 2)]
    eval_targets = [(c[0], c[1]) for c in sample_cells]

    best_router = None
    best_router_score = -1e9
    for rx, ry in cand_coords:
        sim = [_predict_rssi_from_source(rx, ry, tx, ty, walls) for tx, ty in eval_targets]
        sim_avg = sum(sim) / len(sim)
        sim_min = min(sim)
        sim_dead = sum(1 for v in sim if v < -75.0)
        score = sim_avg + sim_min * 0.55 - sim_dead * 1.5
        if score > best_router_score:
            best_router_score = score
            best_router = {
                "x": rx,
                "y": ry,
                "expectedAvgRssi": round(sim_avg, 1),
                "expectedDeadZonePct": round((sim_dead * 1000.0) / len(sim)) / 10.0,
            }

    opt_repeater = None
    active_router = router or best_router
    dead_cells = [c for c in sample_cells if c[2] < -73.0]
    if active_router and (dead_cells or (weakest_pt and weakest_pt.get("rssi", 0) < -72)):
        best_rep_score = -1e9
        for mx, my in cand_coords:
            bh = _predict_rssi_from_source(active_router["x"], active_router["y"], mx, my, walls)
            if bh < -69.0 or math.hypot(mx - active_router["x"], my - active_router["y"]) < 75:
                continue
            combined = [
                max(
                    _estimate_field_rssi(tx, ty, points, active_router, walls),
                    _predict_rssi_from_source(mx, my, tx, ty, walls, PX_PER_METER, -39.0),
                )
                for tx, ty in eval_targets
            ]
            new_dead = sum(1 for v in combined if v < -75.0)
            score = sum(combined) / len(combined) - new_dead * 2.0 + (bh + 70.0) * 0.25
            if score > best_rep_score:
                best_rep_score = score
                opt_repeater = {
                    "x": mx,
                    "y": my,
                    "backhaulRssi": bh,
                    "newDeadZonePct": round((new_dead * 1000.0) / len(combined)) / 10.0,
                }

    return {
        "stats": {
            "pointCount": len(points),
            "avgRssi": round(sum(rssis) / total, 1),
            "minRssi": round(min(rssis), 1),
            "maxRssi": round(max(rssis), 1),
            "goodCoveragePct": round((good * 1000.0) / total) / 10.0,
            "fairCoveragePct": round((fair * 1000.0) / total) / 10.0,
            "deadZonePct": dead_pct,
            "weakestPoint": weakest_pt,
        },
        "optimalRouter": best_router,
        "optimalRepeater": opt_repeater,
        "config": {
            "pxPerMeter": PX_PER_METER,
            "txRefDbm": TX_REF_DBM,
            "wallLoss": WALL_LOSS_DB,
        },
    }


def _validate_raster_data_uri(bg: str) -> str:
    if not bg:
        return ""
    if len(bg) > 2_600_000:
        raise ValueError("Background image exceeds 2.6 MB limit")
    low = bg.lower()
    if not any(low.startswith(pref) for pref in RASTER_DATA_PREFIXES):
        raise ValueError("Only PNG, JPEG, or WebP floorplan images are allowed")
    return bg


def load_heatmap() -> dict[str, Any]:
    with _STATE_LOCK:
        cur = extras.safe_read_json(HEATMAP_FILE, None)
        if not isinstance(cur, dict):
            cur = copy.deepcopy(DEFAULT_HEATMAP)
        return {"heatmap": cur, "analysis": analyze_heatmap(cur)}


def save_heatmap(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Invalid heatmap payload")
    with _STATE_LOCK:
        cur = extras.safe_read_json(HEATMAP_FILE, None)
        if not isinstance(cur, dict):
            cur = copy.deepcopy(DEFAULT_HEATMAP)

        for dim in ("width", "height"):
            if dim in payload:
                cur[dim] = max(240, min(2000, round(float(payload[dim] or cur[dim]))))

        if isinstance(payload.get("rooms"), list):
            cur["rooms"] = [
                {
                    "id": str(r.get("id") or f"r{i + 1}")[:24],
                    "name": str(r.get("name") or f"Room {i + 1}")[:40],
                    "x": round(float(r.get("x") or 0), 1),
                    "y": round(float(r.get("y") or 0), 1),
                    "w": max(20.0, round(float(r.get("w") or 100), 1)),
                    "h": max(20.0, round(float(r.get("h") or 100), 1)),
                }
                for i, r in enumerate(payload["rooms"][:30])
                if isinstance(r, dict)
            ]

        if isinstance(payload.get("walls"), list):
            cur["walls"] = [
                {
                    "id": str(w.get("id") or f"w{i + 1}")[:24],
                    "x1": round(float(w.get("x1") or 0), 1),
                    "y1": round(float(w.get("y1") or 0), 1),
                    "x2": round(float(w.get("x2") or 0), 1),
                    "y2": round(float(w.get("y2") or 0), 1),
                    "material": w.get("material") if w.get("material") in WALL_LOSS_DB else "drywall",
                }
                for i, w in enumerate(payload["walls"][:80])
                if isinstance(w, dict)
            ]

        if "router" in payload:
            rtr = payload.get("router")
            if isinstance(rtr, dict) and "x" in rtr and "y" in rtr:
                cur["router"] = {"x": round(float(rtr["x"]), 1), "y": round(float(rtr["y"]), 1)}
            elif rtr is None:
                cur["router"] = None

        if isinstance(payload.get("points"), list):
            cur["points"] = [
                {
                    "id": str(p.get("id") or f"p{i + 1}")[:28],
                    "x": round(float(p.get("x") or 0), 1),
                    "y": round(float(p.get("y") or 0), 1),
                    "label": str(p.get("label") or "")[:36],
                    "rssi": round(float(p.get("rssi") if p.get("rssi") is not None else -65)),
                    "signalPct": round(float(p.get("signalPct") if p.get("signalPct") is not None else 70)),
                    "ping": p.get("ping"),
                    "linkMbps": p.get("linkMbps") or 0,
                    "ts": int(p.get("ts") or time.time() * 1000),
                }
                for i, p in enumerate(payload["points"][:150])
                if isinstance(p, dict)
            ]

        if "bgImage" in payload:
            cur["bgImage"] = _validate_raster_data_uri(str(payload.get("bgImage") or ""))

        extras.atomic_write_json(HEATMAP_FILE, cur)
        return {"ok": True, "heatmap": cur, "analysis": analyze_heatmap(cur)}


# --------------------------------------------------------------------------- 4. Guest Wi-Fi QR Studio & Profile
def escape_wifi_field(val: str) -> str:
    return re.sub(r'([\\;,"/:])', lambda m: "\\" + m.group(1), str(val or ""))


def wifi_qr_payload(ssid: str, password: str = "", auth: str = "WPA", hidden: bool = False) -> str:
    auth_u = str(auth or "WPA").upper().strip()
    if auth_u in ("OPEN", "NONE", "NOPASS", ""):
        auth_norm = "nopass"
    elif "WEP" in auth_u:
        auth_norm = "WEP"
    else:
        auth_norm = "WPA"

    parts = [f"WIFI:T:{auth_norm};S:{escape_wifi_field(ssid)};"]
    if auth_norm != "nopass" and password:
        parts.append(f"P:{escape_wifi_field(password)};")
    if hidden:
        parts.append("H:true;")
    parts.append(";")
    return "".join(parts)


def generate_wifi_qr(ssid: str, password: str = "", auth: str = "WPA", hidden: bool = False) -> dict[str, Any]:
    ssid_clean = str(ssid or "").strip()
    if not ssid_clean:
        raise ValueError("SSID is required")
    if len(ssid_clean) > 64 or len(str(password or "")) > 128:
        raise ValueError("SSID or password exceeds maximum length")
    payload = wifi_qr_payload(ssid_clean, password, auth, bool(hidden))
    qr = qrcode_gen.render_qr_svg(payload)
    auth_l = str(auth or "").lower()
    norm_auth = "nopass" if auth_l in ("nopass", "open", "none") else ("WEP" if auth_l.upper() == "WEP" else "WPA")
    return {
        "ok": True,
        "ssid": ssid_clean,
        "auth": norm_auth,
        "hidden": bool(hidden),
        "payload": payload,
        "size": qr["size"],
        "matrix": qr["matrix"],
        "svg": qr["svg"],
    }


def _parse_netsh_profile_key(output: str) -> str:
    m = re.search(
        r"(?:Key Content|Contenu de la cl[eé]|Schl[uü]sselinhalt|Contenido de la clave|Вміст ключа|გასაღების შიგთავსი)\s*:\s*(.+)",
        output,
        re.I,
    )
    return m.group(1).strip() if m else ""


def _parse_wlan_profile_xml_key(xml_text: str) -> tuple[str, str]:
    auth = "WPA"
    if "<authentication>open</authentication>" in xml_text.lower():
        return "nopass", ""
    m = re.search(r"<keyMaterial>([^<]+)</keyMaterial>", xml_text)
    pw = html.unescape(m.group(1)) if m else ""
    return auth, pw


def get_wifi_credentials(current_ssid: str = "") -> dict[str, Any]:
    ssid = str(current_ssid or "").strip()
    if not ssid:
        return {"ok": False, "ssid": "", "auth": "WPA", "password": "", "hasPassword": False}

    auth = "WPA"
    pw = ""
    if IS_WIN:
        try:
            res = subprocess.run(
                ["netsh", "wlan", "show", "profile", f"name={ssid}", "key=clear"],
                capture_output=True,
                text=True,
                timeout=3,
                encoding="utf-8",
                errors="ignore",
            )
            pw = _parse_netsh_profile_key(res.stdout or "")
            if not pw and re.search(
                r"(?:Authentication|Authentification|Authentifizierung|Autenticación|Автентифікація|ავთენტიფიკაცია)\s*:\s*(?:Open|Ouvert|Offen|Abierta|Відкрита|ღია)",
                res.stdout or "",
                re.I,
            ):
                auth = "nopass"
        except Exception:
            pass
    else:
        try:
            res = subprocess.run(
                ["nmcli", "-s", "-g", "802-11-wireless-security.psk", "connection", "show", ssid],
                capture_output=True,
                text=True,
                timeout=3,
                encoding="utf-8",
                errors="ignore",
            )
            cand = (res.stdout or "").strip()
            if res.returncode == 0 and cand and cand != "--":
                pw = cand.splitlines()[0].strip()
        except Exception:
            pass

    return {"ok": True, "ssid": ssid, "auth": auth, "password": pw, "hasPassword": bool(pw)}


# --------------------------------------------------------------------------- 6. DNS Benchmark & Safe Command Formatting
PUBLIC_DNS_SERVERS = [
    {"id": "cloudflare", "name": "Cloudflare", "ip": "1.1.1.1", "secondary": "1.0.0.1", "tag": "fast_privacy"},
    {"id": "cloudflare_alt", "name": "Cloudflare Secondary", "ip": "1.0.0.1", "secondary": "1.1.1.1", "tag": "fast_privacy"},
    {"id": "google", "name": "Google Public DNS", "ip": "8.8.8.8", "secondary": "8.8.4.4", "tag": "global"},
    {"id": "quad9", "name": "Quad9 Security", "ip": "9.9.9.9", "secondary": "149.112.112.112", "tag": "malware_block"},
    {"id": "adguard", "name": "AdGuard DNS", "ip": "94.140.14.14", "secondary": "94.140.15.15", "tag": "ad_block"},
    {"id": "opendns", "name": "Cisco OpenDNS", "ip": "208.67.222.222", "secondary": "208.67.220.220", "tag": "reliable"},
    {"id": "cleanbrowsing", "name": "CleanBrowsing", "ip": "185.228.168.9", "secondary": "185.228.169.9", "tag": "family_safe"},
]
DNS_TEST_DOMAINS = ["cloudflare.com", "google.com", "github.com", "wikipedia.org", "microsoft.com", "apple.com"]


def build_dns_query(domain: str, txid: int | None = None) -> tuple[int, bytes]:
    tid = int(txid if txid is not None else random.randint(1, 65534)) & 0xFFFF
    header = struct.pack(">HHHHHH", tid, 0x0100, 1, 0, 0, 0)
    parts: list[bytes] = []
    for label in domain.rstrip(".").split("."):
        enc = label.encode("ascii")
        parts.append(bytes([len(enc)]) + enc)
    parts.append(b"\x00")
    tail = struct.pack(">HH", 1, 1)  # QTYPE=A, QCLASS=IN
    return tid, header + b"".join(parts) + tail


def dns_udp_probe(server_ip: str, domain: str = "cloudflare.com", timeout: float = 1.0) -> float | None:
    if not extras.is_valid_ipv4(server_ip):
        return None
    tid, pkt = build_dns_query(domain)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    t0 = time.perf_counter()
    try:
        sock.sendto(pkt, (server_ip, 53))
        data, _ = sock.recvfrom(1024)
        if len(data) < 12:
            return None
        r_tid, flags = struct.unpack(">HH", data[:4])
        rcode = flags & 0x0F
        if r_tid == tid and (flags & 0x8000) and rcode in (0, 3):
            return max(0.5, round((time.perf_counter() - t0) * 1000.0, 1))
        return None
    except OSError:
        return None
    finally:
        try:
            sock.close()
        except OSError:
            pass


def parse_resolvectl_dns(text: str) -> list[str]:
    found: list[str] = []
    for line in text.splitlines():
        if "DNS Servers:" in line or "Current DNS Server:" in line:
            for m in re.findall(r"\b(\d+\.\d+\.\d+\.\d+)\b", line):
                if extras.is_valid_ipv4(m) and not m.startswith("127.") and m not in found:
                    found.append(m)
    return found


def detect_system_dns() -> list[str]:
    found: list[str] = []
    if IS_WIN:
        try:
            out = subprocess.run(
                ["netsh", "interface", "ip", "show", "dnsservers"],
                capture_output=True,
                text=True,
                timeout=2.5,
                encoding="utf-8",
                errors="ignore",
            ).stdout
            for m in re.findall(r"\b(\d+\.\d+\.\d+\.\d+)\b", out or ""):
                if extras.is_valid_ipv4(m) and m not in found:
                    found.append(m)
        except Exception:
            pass
        return found[:3]

    # Linux: prefer resolvectl if /etc/resolv.conf points to systemd-resolved stub
    resolv = Path("/etc/resolv.conf")
    stub_only = False
    if resolv.exists():
        try:
            for line in resolv.read_text(encoding="utf-8", errors="ignore").splitlines():
                m = re.match(r"^\s*nameserver\s+(\S+)", line)
                if m and extras.is_valid_ipv4(m.group(1)):
                    ip = m.group(1)
                    if ip == "127.0.0.53":
                        stub_only = True
                    elif ip not in found:
                        found.append(ip)
        except Exception:
            pass
    if stub_only or not found:
        try:
            out = subprocess.run(
                ["resolvectl", "status"],
                capture_output=True,
                text=True,
                timeout=2.0,
                encoding="utf-8",
                errors="ignore",
            ).stdout
            for ip in parse_resolvectl_dns(out or ""):
                if ip not in found:
                    found.append(ip)
        except Exception:
            pass
    if not found and stub_only:
        found.append("127.0.0.53")
    return found[:3]


def format_safe_dns_commands(iface_name: str, primary_ip: str, secondary_ip: str = "") -> dict[str, str]:
    if not extras.is_valid_ipv4(primary_ip):
        return {}
    if secondary_ip and not extras.is_valid_ipv4(secondary_ip):
        secondary_ip = ""

    # Strictly strip unsafe shell/PowerShell characters
    safe_iface = re.sub(r"[^A-Za-z0-9 _.-]", "", iface_name or "").strip() or "Wi-Fi"
    ps_iface = safe_iface.replace("'", "''")
    sh_iface = safe_iface.replace("'", "'\\''")
    dns_pair = f"{primary_ip} {secondary_ip}".strip()
    ps_addrs = f"'{primary_ip}','{secondary_ip}'" if secondary_ip else f"'{primary_ip}'"

    return {
        "windows": f"Set-DnsClientServerAddress -InterfaceAlias '{ps_iface}' -ServerAddresses ({ps_addrs})",
        "windowsReset": f"Set-DnsClientServerAddress -InterfaceAlias '{ps_iface}' -ResetServerAddresses",
        "linux": f"nmcli connection modify '{sh_iface}' ipv4.dns '{dns_pair}' && nmcli connection up '{sh_iface}'",
    }


def run_dns_benchmark(iface_name: str = "Wi-Fi", custom_dns: str = "") -> dict[str, Any]:
    sys_dns = detect_system_dns()
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()

    for idx, ip in enumerate(sys_dns[:2]):
        seen.add(ip)
        candidates.append({
            "id": f"system_{idx + 1}",
            "name": "Current System / ISP DNS" if idx == 0 else "System Secondary DNS",
            "ip": ip,
            "secondary": sys_dns[1] if (idx == 0 and len(sys_dns) > 1) else "",
            "tag": "current",
            "isCurrent": True,
        })

    c_trim = (custom_dns or "").strip()
    if c_trim:
        if not extras.is_valid_ipv4(c_trim):
            raise ValueError("Invalid custom DNS IPv4 address")
        if c_trim not in seen:
            seen.add(c_trim)
            candidates.append({
                "id": "custom",
                "name": f"Custom DNS ({c_trim})",
                "ip": c_trim,
                "secondary": "",
                "tag": "custom",
                "isCurrent": c_trim in sys_dns,
            })

    for srv in PUBLIC_DNS_SERVERS:
        if srv["ip"] in seen:
            for c in candidates:
                if c["ip"] == srv["ip"]:
                    c["name"] = f"{srv['name']} (Current)"
                    c["secondary"] = srv["secondary"]
                    c["tag"] = srv["tag"]
            continue
        seen.add(srv["ip"])
        candidates.append({**srv, "isCurrent": srv["ip"] in sys_dns})

    uncached = f"bench-{int(time.time()) % 1000000}.cloudflare.com"
    domains = [*DNS_TEST_DOMAINS, uncached]

    def probe_server(srv: dict[str, Any]) -> dict[str, Any]:
        samples = [dns_udp_probe(srv["ip"], dom, 0.9) for dom in domains]
        valid = sorted(x for x in samples if x is not None)
        if not valid:
            return {**srv, "ok": False, "avgMs": None, "medianMs": None, "minMs": None, "maxMs": None, "p95Ms": None, "successPct": 0.0, "samples": []}
        avg_ms = round(sum(valid) / len(valid), 1)
        mid = len(valid) // 2
        median_ms = valid[mid] if len(valid) % 2 else round((valid[mid - 1] + valid[mid]) / 2.0, 1)
        p95_idx = min(len(valid) - 1, max(0, math.ceil(len(valid) * 0.95) - 1))
        return {
            **srv,
            "ok": True,
            "avgMs": avg_ms,
            "medianMs": median_ms,
            "minMs": valid[0],
            "maxMs": valid[-1],
            "p95Ms": valid[p95_idx],
            "successPct": round((len(valid) * 1000.0) / len(domains)) / 10.0,
            "samples": valid,
        }

    with concurrent.futures.ThreadPoolExecutor(max_workers=len(candidates) or 1) as ex:
        results = list(ex.map(probe_server, candidates))

    results.sort(key=lambda r: (not r["ok"], r["avgMs"] if r["avgMs"] is not None else 99999.0))
    for i, r in enumerate(results):
        r["rank"] = (i + 1) if r["ok"] else None

    winner = next((r for r in results if r["ok"]), None)
    cur_res = next((r for r in results if r["isCurrent"] and r["ok"]), None)
    speedup_ms = 0.0
    speedup_pct = 0.0
    if winner and cur_res and cur_res["avgMs"] and winner["ip"] != cur_res["ip"]:
        speedup_ms = round(max(0.0, cur_res["avgMs"] - winner["avgMs"]), 1)
        if cur_res["avgMs"] > 0:
            speedup_pct = round((speedup_ms * 1000.0) / cur_res["avgMs"]) / 10.0

    commands = format_safe_dns_commands(iface_name, winner["ip"], winner.get("secondary", "")) if winner else {}
    return {
        "ts": int(time.time() * 1000),
        "iface": iface_name,
        "systemDns": sys_dns,
        "domainsTested": len(domains),
        "winner": winner,
        "current": cur_res,
        "speedupMs": speedup_ms,
        "speedupPct": speedup_pct,
        "commands": commands,
        "results": results,
    }


# --------------------------------------------------------------------------- 1. Smart Network Doctor
def classify_doctor(snap: dict[str, Any]) -> dict[str, Any]:
    layers: list[dict[str, Any]] = []
    actions: list[dict[str, Any]] = []
    penalties = 0

    connected = snap.get("status") == "Up" and bool(snap.get("ip"))
    is_wifi = bool(snap.get("isWifi"))
    sig_pct = snap.get("signalPct") if snap.get("signalPct") is not None else -1
    rssi = snap.get("rssi") if snap.get("rssi") is not None else -70
    band = snap.get("band") or ""
    channel = snap.get("channel")
    link_rx = snap.get("linkRx") or 0
    vpn = snap.get("vpn") or ""

    gw = snap.get("gatewayStats") or {}
    isp = snap.get("internetStats") or {}
    dns_s = snap.get("dnsStats") or {}
    ch = snap.get("channelStats") or {}
    apps = snap.get("appStats") or {}

    if not connected:
        layers.append({"id": "wifi", "status": "bad", "code": "disconnected", "metric": "Offline"})
        actions.append({"code": "reconnect_wifi", "priority": "high", "params": {}})
        return {"healthScore": 0, "severity": "bad", "verdictCode": "no_connection", "verdictParams": {}, "layers": layers, "actions": actions}

    if is_wifi:
        if sig_pct < 42 or (rssi is not None and rssi <= -76):
            layers.append({"id": "wifi", "status": "bad", "code": "weak_signal", "metric": f"{sig_pct}% ({rssi} dBm)"})
            penalties += 35
            actions.append({"code": "move_closer_router", "priority": "high", "params": {"rssi": rssi, "pct": sig_pct}})
        elif sig_pct < 62 or (rssi is not None and rssi <= -68):
            layers.append({"id": "wifi", "status": "warn", "code": "fair_signal", "metric": f"{sig_pct}% ({rssi} dBm)"})
            penalties += 14
            actions.append({"code": "check_walls_5ghz", "priority": "medium", "params": {"rssi": rssi, "band": band}})
        else:
            layers.append({"id": "wifi", "status": "ok", "code": "strong_signal", "metric": f"{sig_pct}% ({rssi} dBm · {link_rx} Mbps)"})
    else:
        layers.append({"id": "wifi", "status": "ok", "code": "wired_link", "metric": f"Ethernet ({link_rx} Mbps)"})

    gw_loss = gw.get("lossPct", 100.0)
    gw_avg = gw.get("avgMs")
    gw_jit = gw.get("jitterMs") or 0.0
    if gw_avg is None or gw_loss >= 50:
        if vpn and isp.get("avgMs") is not None:
            layers.append({"id": "router", "status": "warn", "code": "vpn_blocks_lan", "metric": f"VPN ({vpn})"})
            penalties += 10
            actions.append({"code": "enable_vpn_lan", "priority": "medium", "params": {"vpn": vpn}})
        else:
            layers.append({"id": "router", "status": "bad", "code": "router_unreachable", "metric": f"{gw_loss}% loss"})
            penalties += 45
            actions.append({"code": "reboot_router", "priority": "high", "params": {}})
    elif gw_avg > 35 or gw_jit > 20 or gw_loss > 0:
        layers.append({"id": "router", "status": "warn", "code": "router_jitter", "metric": f"{gw_avg} ms (jitter {gw_jit} ms · loss {gw_loss}%)"})
        penalties += 20
        actions.append({"code": "stabilize_local_wifi", "priority": "high", "params": {"ms": gw_avg, "jitter": gw_jit}})
    else:
        layers.append({"id": "router", "status": "ok", "code": "router_fast", "metric": f"{gw_avg} ms (jitter {gw_jit} ms)"})

    overlaps = ch.get("overlappingCount") or 0
    rec_ch = ch.get("rec5") if (channel and channel > 14) else ch.get("rec24")
    if is_wifi and overlaps >= 4 and rec_ch and rec_ch != channel:
        layers.append({"id": "channel", "status": "warn", "code": "crowded_channel", "metric": f"Ch {channel} · {overlaps} overlapping"})
        penalties += 15
        actions.append({"code": "switch_wifi_channel", "priority": "medium", "params": {"current": channel, "recommended": rec_ch, "overlaps": overlaps}})
    elif is_wifi and channel and channel <= 14 and (ch.get("free5") or []):
        layers.append({"id": "channel", "status": "ok", "code": "on_24ghz_5ghz_free", "metric": f"2.4 GHz Ch {channel} ({overlaps} overlap)"})
        if sig_pct >= 65:
            actions.append({"code": "use_5ghz_band", "priority": "low", "params": {"rec5": ch.get("rec5") or 36}})
    else:
        layers.append({"id": "channel", "status": "ok", "code": "clean_channel", "metric": f"Ch {channel or 'Auto'} ({overlaps} overlap)"})

    isp_loss = isp.get("lossPct", 100.0)
    isp_avg = isp.get("avgMs")
    isp_jit = isp.get("jitterMs") or 0.0
    if isp_avg is None or isp_loss >= 40:
        layers.append({"id": "isp", "status": "bad", "code": "isp_down", "metric": f"{isp_loss}% loss"})
        penalties += 50
        actions.append({"code": "contact_isp_outage", "priority": "high", "params": {"loss": isp_loss}})
    elif isp_loss >= 5:
        layers.append({"id": "isp", "status": "bad", "code": "isp_packet_loss", "metric": f"{isp_avg} ms · {isp_loss}% loss"})
        penalties += 35
        actions.append({"code": "contact_isp_loss", "priority": "high", "params": {"loss": isp_loss, "ms": isp_avg}})
    elif isp_avg > 115 or isp_jit > 35:
        layers.append({"id": "isp", "status": "warn", "code": "isp_high_latency", "metric": f"{isp_avg} ms (jitter {isp_jit} ms)"})
        penalties += 22
        actions.append({"code": "isp_latency_report", "priority": "medium", "params": {"ms": isp_avg, "jitter": isp_jit}})
    else:
        layers.append({"id": "isp", "status": "ok", "code": "isp_healthy", "metric": f"{isp_avg} ms (0% loss)"})

    sys_dns_ms = dns_s.get("sysDnsMs")
    fast_dns_ms = dns_s.get("fastDnsMs")
    if not dns_s.get("dnsOk"):
        layers.append({"id": "dns", "status": "bad", "code": "dns_failed", "metric": "Timeout"})
        penalties += 35
        actions.append({"code": "switch_to_fast_dns", "priority": "high", "params": {"ip": "1.1.1.1"}})
    elif sys_dns_ms and sys_dns_ms > 110:
        layers.append({"id": "dns", "status": "warn", "code": "dns_slow", "metric": f"{sys_dns_ms} ms"})
        penalties += 14
        actions.append({
            "code": "switch_to_fast_dns",
            "priority": "medium",
            "params": {"ip": dns_s.get("fastDnsIp") or "1.1.1.1", "currentMs": sys_dns_ms, "fastMs": fast_dns_ms or 18},
        })
    else:
        layers.append({"id": "dns", "status": "ok", "code": "dns_fast", "metric": f"{sys_dns_ms} ms" if sys_dns_ms is not None else "OK"})

    rx_mbps = round(((apps.get("rxBytesPerSec") or 0) * 8) / 1e5) / 10.0
    tx_mbps = round(((apps.get("txBytesPerSec") or 0) * 8) / 1e5) / 10.0
    top_app = apps.get("topProcess") or ""
    top_conns = apps.get("topCount") or 0
    if rx_mbps + tx_mbps > 35 or top_conns >= 28:
        layers.append({"id": "apps", "status": "warn", "code": "heavy_local_traffic", "metric": f"{rx_mbps}↓ / {tx_mbps}↑ Mbps ({top_app or 'Apps'})"})
        penalties += 12
        actions.append({"code": "pause_background_downloads", "priority": "medium", "params": {"app": top_app or "system", "mbps": round(rx_mbps + tx_mbps, 1)}})
    else:
        layers.append({"id": "apps", "status": "ok", "code": "apps_normal", "metric": f"{rx_mbps}↓ / {tx_mbps}↑ Mbps"})

    gw_healthy = gw_avg is not None and gw_avg <= 25 and gw_loss == 0
    v_code = "healthy"
    v_params: dict[str, Any] = {"gwMs": gw_avg or 1, "ispMs": isp_avg or 15}
    if gw_avg is None and not vpn and isp_avg is None:
        v_code, v_params = "router_unreachable", {}
    elif (isp_avg is None or isp_loss >= 40) and (gw_healthy or vpn):
        v_code, v_params = "isp_outage", {"gwMs": gw_avg or 2}
    elif not dns_s.get("dnsOk") and isp_avg is not None:
        v_code, v_params = "dns_broken", {}
    elif is_wifi and (sig_pct < 42 or (rssi is not None and rssi <= -76)):
        v_code, v_params = "weak_wifi_signal", {"pct": sig_pct, "rssi": rssi}
    elif isp_loss >= 5 and gw_healthy:
        v_code, v_params = "isp_packet_loss", {"loss": isp_loss, "gwMs": gw_avg}
    elif not gw_healthy and not vpn and ((gw_avg and gw_avg > 35) or gw_loss > 0):
        v_code, v_params = "local_wifi_instability", {"gwMs": gw_avg, "loss": gw_loss}
    elif isp_avg and isp_avg > 115 and gw_healthy:
        v_code, v_params = "isp_high_latency", {"ispMs": isp_avg, "gwMs": gw_avg}
    elif rx_mbps + tx_mbps > 35:
        v_code, v_params = "local_bandwidth_hog", {"app": top_app or "App", "mbps": round(rx_mbps + tx_mbps, 1)}
    elif is_wifi and overlaps >= 4 and rec_ch and rec_ch != channel:
        v_code, v_params = "channel_congestion", {"channel": channel, "rec": rec_ch, "overlaps": overlaps}
    elif sys_dns_ms and sys_dns_ms > 110:
        v_code, v_params = "dns_slow", {"ms": sys_dns_ms}

    score = max(5, min(100, 100 - penalties))
    if v_code == "healthy":
        score = max(score, 88)
    severity = "good" if score >= 80 else ("warn" if score >= 50 else "bad")
    return {"healthScore": score, "severity": severity, "verdictCode": v_code, "verdictParams": v_params, "layers": layers, "actions": actions}


def run_doctor(
    metrics: dict[str, Any],
    probe_gateway_fn: Callable[[str, int], dict[str, Any]],
    probe_host_fn: Callable[..., dict[str, Any]],
    scan_wifi_fn: Callable[[], dict[str, Any]],
) -> dict[str, Any]:
    m = metrics or {}
    gw_ip = m.get("gateway") or ""
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        f_gw = ex.submit(probe_gateway_fn, gw_ip, 4)
        f_cf = ex.submit(probe_host_fn, "1.1.1.1", 443, 3, 1.0, 0.03)
        f_gg = ex.submit(probe_host_fn, "8.8.8.8", 443, 3, 1.0, 0.03)
        f_ch = ex.submit(scan_wifi_fn)
        gw_stats = f_gw.result()
        cf_stats = f_cf.result()
        gg_stats = f_gg.result()
        ch_stats = f_ch.result()

    sys_dns_ips = detect_system_dns()
    fast_dns_ms = dns_udp_probe("1.1.1.1", "cloudflare.com", 1.1)
    t0 = time.perf_counter()
    dns_ok = False
    sys_dns_ms = None
    try:
        socket.getaddrinfo("cloudflare.com", 443)
        sys_dns_ms = max(1.0, round((time.perf_counter() - t0) * 1000.0, 1))
        dns_ok = True
    except OSError:
        dns_ok = fast_dns_ms is not None
        sys_dns_ms = fast_dns_ms

    ext_samples = [*(cf_stats.get("samples") or []), *(gg_stats.get("samples") or [])]
    isp_stats = extras.calc_latency_stats(ext_samples, (cf_stats.get("sent") or 3) + (gg_stats.get("sent") or 3))

    conns = m.get("connections") or []
    counts: dict[str, int] = {}
    for c in conns:
        p = c.get("Process") or "system"
        counts[p] = counts.get(p, 0) + 1
    top_proc, top_cnt = max(counts.items(), key=lambda kv: kv[1]) if counts else ("", 0)

    tr = m.get("traffic") or {}
    snap = {
        "status": m.get("status") or "Down",
        "isWifi": bool(m.get("isWifi")),
        "ip": m.get("ip") or "",
        "gateway": gw_ip,
        "ssid": m.get("ssid") or "",
        "band": m.get("band") or "",
        "channel": m.get("channel"),
        "signalPct": m.get("signalPct") if m.get("signalPct") is not None else -1,
        "rssi": m.get("rssi"),
        "linkRx": m.get("linkRx") or 0,
        "vpn": m.get("vpn") or "",
        "gatewayStats": gw_stats,
        "internetStats": isp_stats,
        "dnsStats": {"dnsOk": dns_ok, "systemDns": sys_dns_ips, "sysDnsMs": sys_dns_ms, "fastDnsIp": "1.1.1.1", "fastDnsMs": fast_dns_ms},
        "channelStats": {
            "neighborCount": ch_stats.get("neighborCount", 0),
            "overlappingCount": ch_stats.get("overlappingCount", 0),
            "rec24": ch_stats.get("rec24"),
            "rec5": ch_stats.get("rec5"),
            "free5": ch_stats.get("free5") or [],
        },
        "appStats": {
            "rxBytesPerSec": tr.get("rxRate") or 0,
            "txBytesPerSec": tr.get("txRate") or 0,
            "topProcess": top_proc,
            "topCount": top_cnt,
            "totalConnections": len(conns),
        },
    }

    diag = classify_doctor(snap)
    res = {**diag, "ts": int(time.time() * 1000), "telemetry": snap}
    entry = {
        "ts": res["ts"],
        "healthScore": res["healthScore"],
        "severity": res["severity"],
        "verdictCode": res["verdictCode"],
        "verdictParams": res["verdictParams"],
        "gwMs": gw_stats.get("avgMs"),
        "ispMs": isp_stats.get("avgMs"),
        "ispLoss": isp_stats.get("lossPct"),
    }
    with _STATE_LOCK:
        hist = extras.safe_read_json(DOCTOR_FILE, [])
        if not isinstance(hist, list):
            hist = []
        hist.insert(0, entry)
        hist = hist[:25]
        extras.atomic_write_json(DOCTOR_FILE, hist)
        res["history"] = hist[:10]
    return res


def get_doctor_history() -> list[dict[str, Any]]:
    with _STATE_LOCK:
        hist = extras.safe_read_json(DOCTOR_FILE, [])
        return hist[:25] if isinstance(hist, list) else []


# --------------------------------------------------------------------------- 2. ISP Evidence Report
def save_isp_profile(payload: dict[str, Any]) -> dict[str, Any]:
    with _STATE_LOCK:
        prof = extras.safe_read_json(ISP_PROFILE_FILE, {"ispName": "", "planDown": 100, "planUp": 50, "customerId": "", "notes": ""})
        if not isinstance(prof, dict):
            prof = {"ispName": "", "planDown": 100, "planUp": 50, "customerId": "", "notes": ""}
        if "ispName" in payload:
            prof["ispName"] = str(payload.get("ispName") or "").strip()[:80]
        if "planDown" in payload:
            prof["planDown"] = max(1, min(10000, round(float(payload["planDown"] or 100))))
        if "planUp" in payload:
            prof["planUp"] = max(1, min(10000, round(float(payload["planUp"] or 50))))
        if "customerId" in payload:
            prof["customerId"] = str(payload.get("customerId") or "").strip()[:60]
        if "notes" in payload:
            prof["notes"] = str(payload.get("notes") or "").strip()[:400]
        extras.atomic_write_json(ISP_PROFILE_FILE, prof)
        return dict(prof)


def record_speed_run(speed_res: dict[str, Any]) -> None:
    if not speed_res or not speed_res.get("ok"):
        return
    isp_info = speed_res.get("isp") or {}
    entry = {
        "ts": int(time.time() * 1000),
        "down": speed_res.get("down"),
        "up": speed_res.get("up"),
        "latency": speed_res.get("latency"),
        "isp": isp_info.get("isp") or "",
        "publicIp": isp_info.get("ip") or "",
    }
    with _STATE_LOCK:
        runs = extras.safe_read_json(SPEED_HISTORY_FILE, [])
        if not isinstance(runs, list):
            runs = []
        runs.insert(0, entry)
        extras.atomic_write_json(SPEED_HISTORY_FILE, runs[:100])


def build_isp_report(recorder: Any, metrics: dict[str, Any], live_probe: dict[str, Any] | None = None) -> dict[str, Any]:
    with _STATE_LOCK:
        prof = extras.safe_read_json(ISP_PROFILE_FILE, {"ispName": "", "planDown": 100, "planUp": 50, "customerId": "", "notes": ""})
        runs = extras.safe_read_json(SPEED_HISTORY_FILE, [])
        if not isinstance(prof, dict):
            prof = {"ispName": "", "planDown": 100, "planUp": 50, "customerId": "", "notes": ""}
        if not isinstance(runs, list):
            runs = []

    now_ms = int(time.time() * 1000)
    cutoff_24h = now_ms - 24 * 3600 * 1000
    pts = recorder.series(24) if recorder else []
    events = recorder.recent_events() if recorder else []
    events_24h = [e for e in events if (e.get("end") or now_ms) >= cutoff_24h]

    total_pts = len(pts)
    net_ok_pts = sum(1 for p in pts if len(p) >= 6 and p[5] == 1)
    uptime_pct = round((net_ok_pts * 10000.0) / total_pts) / 100.0 if total_pts else 100.0

    gw_pings = sorted(p[2] for p in pts if len(p) >= 3 and p[2] >= 0)
    avg_gw = round(sum(gw_pings) / len(gw_pings), 1) if gw_pings else (metrics or {}).get("ping")
    p95_gw = gw_pings[min(len(gw_pings) - 1, int(len(gw_pings) * 0.95))] if gw_pings else avg_gw

    isp_outages, gw_outages = [], []
    isp_down_sec = 0
    total_down_sec = 0
    for ev in events_24h:
        st = max(cutoff_24h, ev.get("start") or now_ms)
        en = ev.get("end") or now_ms
        dur = max(0, round((en - st) / 1000.0))
        item = {"kind": ev.get("kind"), "start": ev.get("start"), "end": ev.get("end"), "durationSec": dur}
        total_down_sec += dur
        if ev.get("kind") == "internet":
            isp_outages.append(item)
            isp_down_sec += dur
        elif ev.get("kind") == "gateway":
            gw_outages.append(item)

    downs = sorted(r["down"] for r in runs if isinstance(r.get("down"), (int, float)))
    ups = sorted(r["up"] for r in runs if isinstance(r.get("up"), (int, float)))
    plan_down = max(1, int(prof.get("planDown") or 100))
    plan_up = max(1, int(prof.get("planUp") or 50))

    def _med(arr: list[float]) -> float | None:
        if not arr:
            return None
        mid = len(arr) // 2
        return arr[mid] if len(arr) % 2 else round((arr[mid - 1] + arr[mid]) / 2.0, 1)

    med_down = _med(downs)
    avg_down = round(sum(downs) / len(downs), 1) if downs else None
    min_down = round(min(downs), 1) if downs else None
    med_up = _med(ups)
    down_pct = round((med_down * 1000.0) / plan_down) / 10.0 if med_down is not None else None
    up_pct = round((med_up * 1000.0) / plan_up) / 10.0 if med_up is not None else None

    det_isp = next((r.get("isp") for r in runs if r.get("isp")), "")
    pub_ip = next((r.get("publicIp") for r in runs if r.get("publicIp")), "")
    if not prof.get("ispName") and det_isp:
        prof["ispName"] = det_isp

    local_healthy = avg_gw is not None and avg_gw <= 18 and not gw_outages
    live_ext_loss = ((live_probe or {}).get("internet") or {}).get("lossPct") or 0

    sla = "compliant"
    if (down_pct is not None and down_pct < 55) or len(isp_outages) >= 2 or live_ext_loss >= 5:
        sla = "breach"
    elif (down_pct is not None and down_pct < 80) or len(isp_outages) == 1 or uptime_pct < 99:
        sla = "degraded"

    m = metrics or {}
    return {
        "ts": now_ms,
        "reportId": time.strftime("ISP-%Y%m%d-%H%M"),
        "profile": prof,
        "detectedIsp": det_isp,
        "publicIp": pub_ip,
        "localNetwork": {
            "ssid": m.get("ssid") or "",
            "band": m.get("band") or "",
            "signalPct": m.get("signalPct"),
            "rssi": m.get("rssi"),
            "linkRxMbps": m.get("linkRx"),
            "gatewayIp": m.get("gateway") or "",
            "avgRouterPingMs": avg_gw,
            "p95RouterPingMs": p95_gw,
            "localHealthy": local_healthy,
        },
        "availability24h": {
            "samples": total_pts,
            "uptimePct": uptime_pct,
            "ispOutageCount": len(isp_outages),
            "gatewayOutageCount": len(gw_outages),
            "ispDowntimeSec": isp_down_sec,
            "totalDowntimeSec": total_down_sec,
            "ispOutages": isp_outages[:15],
            "allEvents": events_24h[:20],
        },
        "speedAudit": {
            "runCount": len(runs),
            "medianDown": med_down,
            "avgDown": avg_down,
            "minDown": min_down,
            "medianUp": med_up,
            "planDown": plan_down,
            "planUp": plan_up,
            "downDeliveryPct": down_pct,
            "upDeliveryPct": up_pct,
            "runs": runs[:15],
        },
        "liveProbe": live_probe,
        "slaStatus": sla,
    }


# --------------------------------------------------------------------------- 5. Gaming & Bufferbloat
GAMING_TARGETS = [
    {"id": "eu_frankfurt", "name": "EU Central (Frankfurt)", "games": "CS2 · Valorant · AWS", "host": "dynamodb.eu-central-1.amazonaws.com", "port": 443},
    {"id": "eu_warsaw", "name": "EU Central-2 (Zurich / East)", "games": "EA FC · Cloud EU", "host": "dynamodb.eu-central-2.amazonaws.com", "port": 443},
    {"id": "eu_stockholm", "name": "EU North (Stockholm)", "games": "CS2 · Dota 2 · Valve", "host": "dynamodb.eu-north-1.amazonaws.com", "port": 443},
    {"id": "eu_london", "name": "EU West (London)", "games": "LoL · Apex · Warzone", "host": "dynamodb.eu-west-2.amazonaws.com", "port": 443},
    {"id": "eu_paris", "name": "EU West (Paris)", "games": "Ubisoft · Fortnite EU", "host": "dynamodb.eu-west-3.amazonaws.com", "port": 443},
    {"id": "cloudflare_edge", "name": "Cloudflare Edge", "games": "GeForce NOW · Anti-DDoS", "host": "1.1.1.1", "port": 443},
    {"id": "google_meet", "name": "Google Meet / YouTube", "games": "Meet · Workspace · Cloud", "host": "8.8.8.8", "port": 443},
    {"id": "discord_voice", "name": "Discord / Voice Edge", "games": "Discord Voice & Stream", "host": "discord.com", "port": 443},
]


def evaluate_readiness(avg_ms: float | None, jitter_ms: float, loss_pct: float) -> dict[str, dict[str, Any]]:
    if avg_ms is None or loss_pct >= 50:
        return {k: {"status": "poor", "score": 0} for k in ("fps", "moba", "cloud", "calls")}

    def grade(max_opt_ms: float, max_good_ms: float, max_opt_jit: float, max_good_jit: float, max_good_loss: float) -> dict[str, Any]:
        if avg_ms <= max_opt_ms and jitter_ms <= max_opt_jit and loss_pct == 0:
            return {"status": "optimal", "score": 96}
        if avg_ms <= max_good_ms and jitter_ms <= max_good_jit and loss_pct <= max_good_loss:
            return {"status": "good", "score": 80}
        if avg_ms <= max_good_ms * 1.55 and jitter_ms <= max_good_jit * 1.8 and loss_pct <= max(2.5, max_good_loss * 2):
            return {"status": "playable", "score": 56}
        return {"status": "poor", "score": 25}

    return {
        "fps": grade(45, 72, 8, 15, 0.0),
        "moba": grade(65, 95, 12, 22, 1.0),
        "cloud": grade(40, 68, 8, 14, 0.5),
        "calls": grade(90, 145, 20, 35, 2.0),
    }


def grade_bufferbloat(idle_ms: float | None, down_loaded_ms: float | None, up_loaded_ms: float | None) -> dict[str, Any]:
    if idle_ms is None:
        return {"grade": "F", "deltaDownMs": None, "deltaUpMs": None, "maxDeltaMs": None}
    d_down = round(max(0.0, (down_loaded_ms if down_loaded_ms is not None else idle_ms) - idle_ms), 1)
    d_up = round(max(0.0, (up_loaded_ms if up_loaded_ms is not None else idle_ms) - idle_ms), 1)
    peak = max(d_down, d_up)
    if peak <= 5:
        grade = "A+"
    elif peak <= 15:
        grade = "A"
    elif peak <= 30:
        grade = "B"
    elif peak <= 60:
        grade = "C"
    elif peak <= 150:
        grade = "D"
    else:
        grade = "F"
    return {"grade": grade, "deltaDownMs": d_down, "deltaUpMs": d_up, "maxDeltaMs": peak}


def probe_live_jitter(gateway: str, probe_host_fn: Callable[..., dict[str, Any]], probe_gw_fn: Callable[[str, int], dict[str, Any]]) -> dict[str, Any]:
    ext = probe_host_fn("1.1.1.1", 443, 4, 0.9, 0.03)
    if ext.get("received", 0) == 0:
        ext = probe_host_fn("8.8.8.8", 443, 4, 0.9, 0.03)
    gw = probe_gw_fn(gateway, 2)
    spikes = sum(1 for s in (ext.get("samples") or []) if s > 100.0)
    return {
        "ts": int(time.time() * 1000),
        "internet": ext,
        "routerMs": gw.get("avgMs"),
        "spikes": spikes,
        "readiness": evaluate_readiness(ext.get("avgMs"), ext.get("jitterMs") or 0.0, ext.get("lossPct", 100.0)),
    }


def probe_gaming_regions(probe_host_fn: Callable[..., dict[str, Any]]) -> dict[str, Any]:
    def _one(t: dict[str, Any]) -> dict[str, Any]:
        st = probe_host_fn(t["host"], t["port"], 3, 1.1, 0.02)
        tier = "poor"
        if st.get("avgMs") is not None:
            if st["avgMs"] <= 50 and (st.get("jitterMs") or 0) <= 10:
                tier = "optimal"
            elif st["avgMs"] <= 85:
                tier = "good"
            elif st["avgMs"] <= 135:
                tier = "playable"
        return {**t, **st, "tier": tier}

    with concurrent.futures.ThreadPoolExecutor(max_workers=len(GAMING_TARGETS)) as ex:
        rows = list(ex.map(_one, GAMING_TARGETS))
    rows.sort(key=lambda r: (r["avgMs"] is None, r["avgMs"] if r["avgMs"] is not None else 99999.0))
    return {"ts": int(time.time() * 1000), "best": next((r for r in rows if r["avgMs"] is not None), None), "regions": rows}


def run_bufferbloat_test(
    download_sources: list[tuple[str, str]],
    upload_targets: list[tuple[str, str]],
    probe_host_fn: Callable[..., dict[str, Any]],
) -> dict[str, Any]:
    idle = probe_host_fn("1.1.1.1", 443, 5, 1.0, 0.04)
    if idle.get("avgMs") is None:
        idle = probe_host_fn("8.8.8.8", 443, 5, 1.0, 0.04)
    idle_ms = idle.get("avgMs")
    if idle_ms is None:
        return {"ok": False, "error": "offline"}

    stop_dl = threading.Event()
    dl_bytes = [0]
    byte_lock = threading.Lock()

    def _dl_worker(url: str) -> None:
        req = urllib.request.Request(url, headers={"User-Agent": "WiFi-Monitor/3.0"})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                while not stop_dl.is_set():
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    with byte_lock:
                        dl_bytes[0] += len(chunk)
        except Exception:
            pass

    t_dl0 = time.perf_counter()
    dl_urls = [u for _lbl, u in (download_sources or [])[:3] if u]
    dl_threads = [threading.Thread(target=_dl_worker, args=(u,), daemon=True) for u in dl_urls]
    for td in dl_threads:
        td.start()
    if dl_threads:
        time.sleep(0.35)
    down_ping = probe_host_fn("1.1.1.1", 443, 5, 1.1, 0.1)
    stop_dl.set()
    for td in dl_threads:
        td.join(timeout=1.5)
    dl_mbps = round((dl_bytes[0] * 8) / max(0.1, time.perf_counter() - t_dl0) / 1e5, 1) if dl_bytes[0] > 50_000 else None

    ul_bytes = [0]

    def _ul_worker(url: str) -> None:
        body = b"a" * 2_000_000
        req = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": "application/octet-stream", "User-Agent": "WiFi-Monitor/3.0"})
        try:
            with urllib.request.urlopen(req, timeout=6) as resp:
                resp.read(1024)
            with byte_lock:
                ul_bytes[0] += len(body)
        except Exception:
            pass

    t_ul0 = time.perf_counter()
    ul_urls = ([u for _lbl, u in (upload_targets or [])[:2] if u]) or []
    if len(ul_urls) == 1:
        ul_urls = [ul_urls[0], ul_urls[0]]
    ul_threads = [threading.Thread(target=_ul_worker, args=(u,), daemon=True) for u in ul_urls]
    for tu in ul_threads:
        tu.start()
    if ul_threads:
        time.sleep(0.25)
    up_ping = probe_host_fn("1.1.1.1", 443, 5, 1.1, 0.1)
    for tu in ul_threads:
        tu.join(timeout=2.0)
    up_mbps = round((ul_bytes[0] * 8) / max(0.1, time.perf_counter() - t_ul0) / 1e5, 1) if ul_bytes[0] > 50_000 else None

    down_loaded = down_ping.get("avgMs") if down_ping.get("avgMs") is not None else idle_ms
    up_loaded = up_ping.get("avgMs") if up_ping.get("avgMs") is not None else idle_ms
    grading = grade_bufferbloat(idle_ms, down_loaded, up_loaded)
    return {
        "ok": True,
        "ts": int(time.time() * 1000),
        "idleMs": idle_ms,
        "idleJitterMs": idle.get("jitterMs") or 0.0,
        "downLoadedMs": down_loaded,
        "downJitterMs": down_ping.get("jitterMs") or 0.0,
        "upLoadedMs": up_loaded,
        "upJitterMs": up_ping.get("jitterMs") or 0.0,
        "downMbps": dl_mbps,
        "upMbps": up_mbps,
        **grading,
    }


# --------------------------------------------------------------------------- 7. Hidden Camera, Radio & BLE Scanner
CAMERA_PORTS = {554, 8554, 37777, 37778, 34567, 8000, 8899, 1935, 8080, 8081, 81}
HIGH_CONF_CAMERA_PORTS = {554, 8554, 37777, 37778, 34567, 8000, 8899, 1935}
DEDICATED_CAM_VENDORS = (
    "hikvision", "dahua", "reolink", "ezviz", "foscam", "amcrest", "wyze", "axis",
    "vivotek", "hanwha", "uniview", "arlo", "ring", "eufy", "blink", "lorex",
    "swann", "annke", "imou", "yi technology", "ants", "vstarcam",
)
IOT_SUSPECT_VENDORS = (
    "espressif", "tuya", "hangzhou", "shenzhen", "shelly", "sonoff",
    "ewelink", "beken", "realtek semiconductor", "broadlink", "tp-link",
)
CAMERA_KEYWORDS = (
    "ipcam", "ip-cam", "camera", "webcam", "netcam", "hikvision", "dahua",
    "reolink", "ezviz", "foscam", "amcrest", "wyze", "tapo", "onvif", "rtsp",
    "nvr", "dvr", "mjpg", "mjpeg", "baby monitor", "doorbell", "spy", "arlo",
)
SPY_AP_PREFIXES = (
    "v380", "lookcam", "hdwificam", "ipc-", "ipcam", "ycc365", "bhc-",
    "dg-", "mv-", "hi3518", "wifi-cam", "minicam", "fhd-", "ezviz", "tapo_cam",
)
TRACKER_BLE_KEYWORDS = ("airtag", "findmy", "tile", "smarttag", "chipolo", "nut", "itag")


def probe_rtsp_options(ip: str, port: int = 554, timeout: float = 1.0) -> str:
    if not extras.is_valid_ipv4(ip):
        return ""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect((ip, port))
        sock.sendall(f"OPTIONS rtsp://{ip}:{port}/ RTSP/1.0\r\nCSeq: 1\r\n\r\n".encode("ascii"))
        banner = sock.recv(512).decode("utf-8", errors="ignore").splitlines()[0:1]
        if banner and "RTSP" in banner[0].upper():
            return banner[0].strip()[:80]
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except OSError:
            pass
    return ""


def probe_http_camera_banner(ip: str, port: int = 80, timeout: float = 1.2) -> str:
    if not extras.is_valid_ipv4(ip):
        return ""
    body = extras.safe_http_get_text(f"http://{ip}:{port}/", expected_host=ip, timeout=timeout, max_bytes=16384)
    if not body:
        return ""
    m = re.search(r"<title[^>]*>(.*?)</title>", body, re.I | re.S)
    title = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    low = (title + " " + body[:2048]).lower()
    if any(k in low for k in ("hikvision", "dahua", "ipcam", "web service", "nvr", "dvr", "netcam", "onvif", "live view", "reolink", "mjpg")):
        return (title or "Camera Web UI")[:60]
    return ""


def onvif_ws_discover(timeout: float = 1.3) -> set[str]:
    msg = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
        'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
        'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        "<e:Header><w:MessageID>uuid:11111111-2222-3333-4444-555555555555</w:MessageID>"
        "<w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>"
        "<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>"
        "<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>"
    ).encode("utf-8")
    found: set[str] = set()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.settimeout(timeout)
    try:
        sock.sendto(msg, ("239.255.255.250", 3702))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                _, addr = sock.recvfrom(4096)
                found.add(addr[0])
            except socket.timeout:
                break
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except OSError:
            pass
    return found


def classify_camera_candidate(dev: dict[str, Any], onvif_ips: set[str] | None = None) -> dict[str, Any] | None:
    ports = sorted(set(dev.get("ports") or []))
    vendor = (dev.get("vendor") or "").lower()
    name = (dev.get("name") or "").lower()
    kind = (dev.get("kind") or "").lower()
    ip = dev.get("ip") or ""

    evidence: list[str] = []
    score = 0
    high_ports = [p for p in ports if p in HIGH_CONF_CAMERA_PORTS]
    if onvif_ips and ip in onvif_ips:
        score += 55
        evidence.append("onvif_discovery")
    if high_ports:
        score += 45
        evidence.append("cam_stream_port")
    if any(v in vendor for v in DEDICATED_CAM_VENDORS):
        score += 40
        evidence.append("cam_vendor")
    if kind == "camera" or any(kw in name for kw in CAMERA_KEYWORDS):
        score += 30
        evidence.append("cam_name_or_kind")
    if any(v in vendor for v in IOT_SUSPECT_VENDORS) and not evidence:
        score += 18
        evidence.append("iot_pinhole_chip")
    if score <= 0:
        return None

    risk = "high" if (score >= 55 or high_ports) else ("medium" if score >= 30 else "low")
    admin_port = next((p for p in (80, 8080, 8081, 81, 443) if p in ports), None)
    raw_name = dev.get("name") or dev.get("hostname") or dev.get("ssdp") or ""
    clean_name = str(raw_name).strip()
    if clean_name.lower() in {"unknown", "unknown vendor", "n/a", "none"}:
        clean_name = ""
    if not clean_name:
        clean_name = f"LAN device · {ip}" if ip else "Unidentified LAN device"
    return {
        "ip": ip,
        "mac": dev.get("mac") or "",
        "name": clean_name,
        "vendor": dev.get("vendor") or "",
        "kind": dev.get("kind") or "unknown",
        "risk": risk,
        "score": min(100, score),
        "ports": ports,
        "cameraPorts": [p for p in ports if p in CAMERA_PORTS],
        "evidence": evidence,
        "rtspStatus": "",
        "httpTitle": "",
        "onvif": bool(onvif_ips and ip in onvif_ips),
        "adminUrl": f"http://{ip}:{admin_port}" if (admin_port and ip) else "",
    }


def classify_radio_camera(net: dict[str, Any], vendor: str = "") -> dict[str, Any] | None:
    if net.get("isOurs"):
        return None
    ssid = (net.get("ssid") or "").strip()
    ssid_l = ssid.lower()
    bssid = (net.get("bssid") or "").upper()
    vend_l = (vendor or "").lower()
    sig = int(net.get("signal") or 0)
    rssi = round(sig / 2.0 - 100.0) if sig > 0 else -90

    evidence: list[str] = []
    score = 0
    if ssid_l and any(ssid_l.startswith(p) or p in ssid_l for p in SPY_AP_PREFIXES):
        score += 65
        evidence.append("spy_ap_ssid")
    if vend_l and any(v in vend_l for v in DEDICATED_CAM_VENDORS):
        score += 50
        evidence.append("cam_vendor")
    elif vend_l and any(v in vend_l for v in IOT_SUSPECT_VENDORS) and sig >= 60:
        score += 24
        evidence.append("iot_pinhole_chip")
    if not ssid and sig >= 72:
        score += 36
        evidence.append("hidden_close_ap")
    if score <= 0:
        return None

    proximity = "nearby"
    if sig >= 82:
        proximity = "in_room"
        score += 15
    elif sig >= 68:
        proximity = "very_close"
        score += 8

    risk = "high" if score >= 55 else ("medium" if score >= 32 else "low")
    return {
        "ssid": ssid,
        "bssid": bssid,
        "vendor": vendor,
        "signal": sig,
        "rssi": rssi,
        "channel": net.get("channel") or 0,
        "proximity": proximity,
        "risk": risk,
        "score": min(100, score),
        "evidence": evidence,
    }


def _parse_bluetoothctl_info(mac: str, name: str, info_text: str, vendor: str = "") -> dict[str, Any]:
    mac_u = (mac or "").upper()
    nm = (name or "").strip()
    m_name = re.search(r"^\s*(?:Name|Alias):\s*(.+)$", info_text or "", re.M)
    if m_name and (not nm or nm.replace("-", ":") == mac_u):
        nm = m_name.group(1).strip()
    m_rssi = re.search(r"^\s*RSSI:\s*(?:0x[0-9a-fA-F]+\s*\()?(-?\d+)\)?", info_text or "", re.M)
    rssi = int(m_rssi.group(1)) if m_rssi else None
    vend = vendor or extras.vendor_of(mac_u)
    low = (nm + " " + vend + " " + (info_text or "")).lower()
    is_cam_or_trk = any(k in low for k in (*TRACKER_BLE_KEYWORDS, *CAMERA_KEYWORDS, *DEDICATED_CAM_VENDORS))
    risk = "high" if is_cam_or_trk else ("low" if (rssi is not None and rssi >= -55) else "safe")
    evidence: list[str] = []
    if is_cam_or_trk:
        evidence.append("ble_cam_or_tracker")
    elif risk == "low":
        evidence.append("ble_very_close")
    return {
        "mac": mac_u,
        "name": nm,
        "vendor": vend,
        "rssi": rssi,
        "risk": risk,
        "evidence": evidence,
    }


def scan_ble_devices() -> dict[str, Any]:
    devices: list[dict[str, Any]] = []
    if IS_WIN:
        ps_script = (
            "$ErrorActionPreference='Stop';"
            "Add-Type -AssemblyName System.Runtime.WindowsRuntime;"
            "$w=[Windows.Devices.Bluetooth.Advertisement.BluetoothLEAdvertisementWatcher,Windows.Devices.Bluetooth,ContentType=WindowsRuntime]::new();"
            "$list=New-Object System.Collections.Concurrent.ConcurrentDictionary[string,object];"
            "$h=$w.add_Received({param($s,$a);$m=('{0:X12}' -f $a.BluetoothAddress) -replace '..(?!$)','$0:';"
            "$n=$a.Advertisement.LocalName;$list[$m]=[pscustomobject]@{mac=$m;name=$n;rssi=$a.RawSignalStrengthInDBm}|Out-Null});"
            "$w.Start();Start-Sleep -Milliseconds 1800;$w.Stop();"
            "$list.Values|ConvertTo-Json -Compress"
        )
        enc = base64.b64encode(ps_script.encode("utf-16le")).decode("ascii")
        try:
            res = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                capture_output=True,
                text=True,
                timeout=6.0,
                encoding="utf-8",
                errors="ignore",
            )
            txt = (res.stdout or "").strip()
            if txt:
                import json
                parsed = json.loads(txt)
                if isinstance(parsed, dict):
                    parsed = [parsed]
                for item in parsed or []:
                    mac = str(item.get("mac") or "").upper()
                    name = str(item.get("name") or "")
                    rssi = item.get("rssi")
                    vend = extras.vendor_of(mac)
                    low = (name + " " + vend).lower()
                    is_cam_or_trk = any(k in low for k in (*TRACKER_BLE_KEYWORDS, *CAMERA_KEYWORDS, *DEDICATED_CAM_VENDORS))
                    risk = "high" if is_cam_or_trk else ("low" if (rssi is not None and rssi >= -55) else "safe")
                    devices.append({
                        "mac": mac,
                        "name": name,
                        "vendor": vend,
                        "rssi": rssi,
                        "risk": risk,
                        "evidence": ["ble_cam_or_tracker"] if is_cam_or_trk else (["ble_very_close"] if risk == "low" else []),
                    })
            return {"ok": True, "source": "winrt_watcher", "devices": devices, "totalCount": len(devices), "suspiciousCount": sum(1 for d in devices if d["risk"] != "safe")}
        except Exception:
            return {"ok": False, "source": "winrt_unavailable", "devices": [], "totalCount": 0, "suspiciousCount": 0}

    # Linux: verify powered BlueZ controller, trigger short active discovery scan, and inspect RSSI via bluetoothctl info
    try:
        show_res = subprocess.run(["bluetoothctl", "show"], capture_output=True, text=True, timeout=2.0, encoding="utf-8", errors="ignore")
        if show_res.returncode != 0 or not re.search(r"Powered:\s*yes", show_res.stdout or "", re.I):
            return {"ok": False, "source": "bluez_unavailable", "devices": [], "totalCount": 0, "suspiciousCount": 0}

        try:
            subprocess.run(["bluetoothctl", "--timeout", "2", "scan", "on"], capture_output=True, text=True, timeout=3.2, encoding="utf-8", errors="ignore")
        except Exception:
            pass

        out = subprocess.run(["bluetoothctl", "devices"], capture_output=True, text=True, timeout=2.5, encoding="utf-8", errors="ignore").stdout
        raw_devs: list[tuple[str, str]] = []
        for line in (out or "").splitlines():
            m = re.match(r"Device\s+([0-9A-Fa-f:]{17})\s*(.*)", line.strip())
            if m:
                raw_devs.append((m.group(1).upper(), m.group(2).strip()))

        for mac, name in raw_devs[:15]:
            info_txt = ""
            try:
                info_txt = subprocess.run(["bluetoothctl", "info", mac], capture_output=True, text=True, timeout=1.5, encoding="utf-8", errors="ignore").stdout
            except Exception:
                pass
            devices.append(_parse_bluetoothctl_info(mac, name, info_txt))
        devices.sort(key=lambda d: (0 if d["risk"] == "high" else (1 if d["risk"] == "low" else 2), -(d["rssi"] if d["rssi"] is not None else -999)))
        return {"ok": True, "source": "bluez_active_scan", "devices": devices, "totalCount": len(devices), "suspiciousCount": sum(1 for d in devices if d["risk"] != "safe")}
    except Exception:
        return {"ok": False, "source": "bluez_unavailable", "devices": [], "totalCount": 0, "suspiciousCount": 0}


def scan_hidden_cameras(dev_res: dict[str, Any], metrics: dict[str, Any], scan_wifi_fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    started = time.perf_counter()
    devices = (dev_res or {}).get("devices") or []
    targets = [d for d in devices if d.get("role") not in ("self", "router") and d.get("ip")]
    onvif_ips = onvif_ws_discover(1.2)

    candidates: list[dict[str, Any]] = []
    safe_devices: list[dict[str, Any]] = []
    for d in targets:
        cand = classify_camera_candidate(d, onvif_ips)
        if cand:
            if 554 in cand["ports"] or 8554 in cand["ports"]:
                rtsp = probe_rtsp_options(cand["ip"], 554 if 554 in cand["ports"] else 8554)
                if rtsp:
                    cand["rtspStatus"] = rtsp
                    if "rtsp_confirmed" not in cand["evidence"]:
                        cand["evidence"].insert(0, "rtsp_confirmed")
                    cand["risk"] = "high"
                    cand["score"] = min(100, cand["score"] + 25)
            http_port = next((p for p in (80, 8080, 8081) if p in cand["ports"]), None)
            if http_port:
                banner = probe_http_camera_banner(cand["ip"], http_port)
                if banner:
                    cand["httpTitle"] = banner
                    if "http_cam_banner" not in cand["evidence"]:
                        cand["evidence"].append("http_cam_banner")
            candidates.append(cand)
        else:
            safe_devices.append({
                "ip": d.get("ip") or "",
                "mac": d.get("mac") or "",
                "name": d.get("name") or d.get("vendor") or d.get("ip") or "",
                "vendor": d.get("vendor") or "",
                "kind": d.get("kind") or "unknown",
            })

    order = {"high": 0, "medium": 1, "low": 2}
    candidates.sort(key=lambda c: (order.get(c["risk"], 9), -c["score"]))

    radio_res = scan_wifi_fn()
    radio_cands: list[dict[str, Any]] = []
    trackable: list[dict[str, Any]] = []
    for net in radio_res.get("networks") or []:
        bssid = (net.get("bssid") or "").upper()
        vend = extras.vendor_of(bssid) if bssid else ""
        if not net.get("isOurs") and bssid:
            trackable.append({"ssid": net.get("ssid") or "", "bssid": bssid, "signal": net.get("signal") or 0, "channel": net.get("channel") or 0, "vendor": vend})
        rc = classify_radio_camera(net, vend)
        if rc:
            radio_cands.append(rc)
    radio_cands.sort(key=lambda c: (order.get(c["risk"], 9), -c["score"]))

    ble_res = scan_ble_devices()
    high_cnt = sum(1 for c in candidates + radio_cands if c["risk"] == "high")
    med_cnt = sum(1 for c in candidates + radio_cands if c["risk"] == "medium")
    low_cnt = sum(1 for c in candidates + radio_cands if c["risk"] == "low")
    risk_level = "alert" if (high_cnt > 0 or med_cnt > 0) else ("caution" if low_cnt > 0 else "clear")

    return {
        "ok": True,
        "ts": int(time.time() * 1000),
        "seconds": max(0.2, round(time.perf_counter() - started, 1)),
        "subnet": (dev_res or {}).get("subnet") or "",
        "riskLevel": risk_level,
        "highCount": high_cnt,
        "mediumCount": med_cnt,
        "lowCount": low_cnt,
        "onvifCount": len(onvif_ips),
        "totalScanned": len(devices),
        "candidates": candidates,
        "safeDevices": safe_devices,
        "radioCandidates": radio_cands,
        "radioScannedCount": len(radio_res.get("networks") or []),
        "trackableAps": trackable[:20],
        "ble": ble_res,
    }


def track_wifi_bssid(target_bssid: str, scan_wifi_fn: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    tb = (target_bssid or "").strip().upper()
    if not tb:
        return {"ok": False, "found": False, "error": "missing_bssid"}
    res = scan_wifi_fn()
    match = next((n for n in (res.get("networks") or []) if (n.get("bssid") or "").upper() == tb), None)
    if not match:
        return {"ok": True, "found": False, "bssid": tb, "ts": int(time.time() * 1000)}
    sig = max(5, min(100, int(match.get("signal") or 50)))
    rssi = round(sig / 2.0 - 100.0)
    is5 = int(match.get("channel") or 0) > 14
    dist_m = extras.estimate_distance(rssi, is5)
    zone = "hot" if sig >= 78 else ("warm" if sig >= 55 else "cold")
    return {
        "ok": True,
        "found": True,
        "ts": int(time.time() * 1000),
        "bssid": tb,
        "ssid": match.get("ssid") or "",
        "channel": match.get("channel"),
        "signalPct": sig,
        "rssi": rssi,
        "distanceM": dist_m,
        "zone": zone,
    }
