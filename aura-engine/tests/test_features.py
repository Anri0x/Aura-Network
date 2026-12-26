"""Unit tests for core engines, cross-platform parsers, and security safeguards."""

from __future__ import annotations

import http.server
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import extras  # noqa: E402
import features  # noqa: E402
import server  # noqa: E402


class TestExtrasCore(unittest.TestCase):
    def test_atomic_write_and_safe_read(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "state.json"
            extras.atomic_write_json(p, {"hello": "world", "n": 42})
            self.assertEqual(extras.safe_read_json(p, {}), {"hello": "world", "n": 42})
            p_corrupt = Path(td) / "bad.json"
            p_corrupt.write_text("{not-json", encoding="utf-8")
            self.assertEqual(extras.safe_read_json(p_corrupt, {"fallback": True}), {"fallback": True})

    def test_ipv4_validation(self) -> None:
        self.assertTrue(extras.is_valid_ipv4("1.1.1.1"))
        self.assertTrue(extras.is_valid_ipv4("192.168.0.254"))
        self.assertFalse(extras.is_valid_ipv4("999.1.1.1"))
        self.assertFalse(extras.is_valid_ipv4("1.1.1.1;rm -rf"))
        self.assertFalse(extras.is_valid_ipv4(""))

    def test_ssrf_redirect_blocked(self) -> None:
        class RedirectHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                self.send_response(302)
                self.send_header("Location", "http://169.254.169.254/latest/meta-data/")
                self.end_headers()

            def log_message(self, *_args: object) -> None:
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            port = srv.server_address[1]
            res = extras.safe_http_get_text(f"http://127.0.0.1:{port}/desc.xml", expected_host="127.0.0.1", timeout=1.0)
            self.assertEqual(res, "")
            self.assertEqual(
                extras.safe_http_get_text(f"http://127.0.0.1:{port}/desc.xml", expected_host="192.168.1.99", timeout=1.0),
                "",
            )
            self.assertEqual(extras.safe_http_get_text("file:///etc/passwd", expected_host="", timeout=1.0), "")
        finally:
            srv.shutdown()
            srv.server_close()

    def test_device_classification_and_security_findings(self) -> None:
        dev = {"ip": "192.168.1.50", "mac": "C0:56:E3:11:22:33", "vendor": "Hikvision", "ports": [554, 23, 80]}
        kind, _sub, _conf, ev = extras.classify_device(dev)
        self.assertEqual(kind, "camera")
        self.assertIn("port_camera", ev)

        findings = extras.security_findings([
            {"ip": "192.168.1.1", "name": "Router", "role": "router", "ports": [80]},
            {"ip": "192.168.1.50", "name": "Cam", "role": "device", "ports": [23, 5555]},
        ])
        codes = [f["code"] for f in findings]
        self.assertEqual(codes[0], "telnet")
        self.assertIn("adb", codes)
        self.assertIn("router_http", codes)

    def test_recorder_series_and_csv(self) -> None:
        rec = extras.Recorder(persist=False)
        rec.record_sample(80, 5, 1000, 200, True)
        rec.record_sample(85, 6, 1500, 300, True)
        series = rec.series(1)
        self.assertEqual(len(series), 2)
        csv_data = rec.csv_text()
        self.assertTrue(csv_data.startswith("time,signal_pct,router_ping_ms,download_bytes_per_s,upload_bytes_per_s,internet_ok"))
        rec.stop()


class TestFeaturesAndSecurity(unittest.TestCase):
    def test_heatmap_svg_rejected_and_config_returned(self) -> None:
        with self.assertRaises(ValueError):
            features._validate_raster_data_uri("data:image/svg+xml;base64,PHN2Zy8+")
        valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        self.assertEqual(features._validate_raster_data_uri(valid_png), valid_png)

        analysis = features.analyze_heatmap(features.DEFAULT_HEATMAP)
        self.assertIn("config", analysis)
        self.assertEqual(analysis["config"]["pxPerMeter"], 48.0)

    def test_wifi_qr_payload_and_multilang_netsh_parsers(self) -> None:
        payload = features.wifi_qr_payload('Cafe;\\:"One"', 'pa;ss:word', "WPA", True)
        self.assertEqual(payload, r'WIFI:T:WPA;S:Cafe\;\\\:\"One\";P:pa\;ss\:word;H:true;;')

        self.assertEqual(features._parse_netsh_profile_key("    Key Content            : MySecret123\n"), "MySecret123")
        self.assertEqual(features._parse_netsh_profile_key("    Contenu de la clé      : MonSecretFR\n"), "MonSecretFR")
        self.assertEqual(features._parse_netsh_profile_key("    Schlüsselinhalt        : MeinPassDE\n"), "MeinPassDE")
        self.assertEqual(features._parse_netsh_profile_key("    Contenido de la clave  : ClaveES\n"), "ClaveES")
        self.assertEqual(features._parse_netsh_profile_key("    Вміст ключа            : UkrPass99\n"), "UkrPass99")
        self.assertEqual(features._parse_netsh_profile_key("    გასაღების შიგთავსი    : GeoPass77\n"), "GeoPass77")

        auth, pw = features._parse_wlan_profile_xml_key("<WLANProfile><MSM><security><keyMaterial>Xml&amp;Pass1</keyMaterial></security></MSM></WLANProfile>")
        self.assertEqual(auth, "WPA")
        self.assertEqual(pw, "Xml&Pass1")

    def test_dns_wire_query_resolvectl_and_command_sanitization(self) -> None:
        txid, pkt = features.build_dns_query("example.com", txid=0x1234)
        self.assertEqual(txid, 0x1234)
        self.assertEqual(pkt[:4], b"\x12\x34\x01\x00")
        self.assertIn(b"\x07example\x03com\x00", pkt)

        resolv_out = """
Global
       DNS Servers: 1.1.1.1 8.8.8.8
Link 3 (wlan0)
Current DNS Server: 9.9.9.9
"""
        self.assertEqual(features.parse_resolvectl_dns(resolv_out), ["1.1.1.1", "8.8.8.8", "9.9.9.9"])

        cmds = features.format_safe_dns_commands("Wi-Fi';touch /tmp/pwn #", "1.1.1.1", "bad;ip")
        self.assertNotIn(";", cmds["linux"])
        self.assertNotIn(";", cmds["windows"])
        self.assertEqual(cmds["linux"], "nmcli connection modify 'Wi-Fitouch tmppwn' ipv4.dns '1.1.1.1' && nmcli connection up 'Wi-Fitouch tmppwn'")
        self.assertEqual(features.format_safe_dns_commands("wlan0", "not_an_ip"), {})

    def test_doctor_gaming_and_camera_logic(self) -> None:
        outage = features.classify_doctor({
            "status": "Up", "isWifi": True, "ip": "192.168.1.5", "gateway": "192.168.1.1",
            "signalPct": 85, "rssi": -55, "band": "5 GHz", "channel": 36, "linkRx": 866,
            "gatewayStats": {"avgMs": 3.0, "jitterMs": 1.0, "lossPct": 0.0},
            "internetStats": {"avgMs": None, "jitterMs": None, "lossPct": 100.0},
            "dnsStats": {"dnsOk": False, "sysDnsMs": None, "fastDnsMs": None},
            "channelStats": {"overlappingCount": 0, "rec24": 1, "rec5": 36},
            "appStats": {"rxBytesPerSec": 100, "txBytesPerSec": 50, "topProcess": "", "totalConnections": 2},
        })
        self.assertEqual(outage["verdictCode"], "isp_outage")

        self.assertEqual(features.grade_bufferbloat(10.0, 14.0, 13.0)["grade"], "A+")
        self.assertEqual(features.grade_bufferbloat(10.0, 220.0, 30.0)["grade"], "F")
        rd = features.evaluate_readiness(22.0, 3.0, 0.0)
        self.assertEqual(rd["fps"]["status"], "optimal")

        cam = features.classify_camera_candidate(
            {"ip": "192.168.1.88", "mac": "C0:56:E3:AA:BB:CC", "name": "FrontDoor", "vendor": "Hikvision", "ports": [554, 80]},
            onvif_ips={"192.168.1.88"},
        )
        self.assertIsNotNone(cam)
        self.assertEqual(cam["risk"], "high")
        self.assertTrue(cam["onvif"])

        radio_cam = features.classify_radio_camera({"ssid": "V380_CAM_12", "bssid": "AA:BB:CC:DD:EE:FF", "signal": 90, "channel": 6})
        self.assertIsNotNone(radio_cam)
        self.assertEqual(radio_cam["proximity"], "in_room")
        self.assertEqual(radio_cam["risk"], "high")


class TestOsParsersOffline(unittest.TestCase):
    def test_netsh_interfaces_ukrainian_and_english(self) -> None:
        uk_sample = """
    SSID                   : Kyiv-Fiber-5G
    BSSID                  : aa:bb:cc:dd:ee:ff
    Тип радіо              : 802.11ax
    Автентифікація         : WPA2-Personal
    Канал                  : 44
    Сигнал                 : 86%
    Швидкість приймання (Мбіт/с)  : 866.7
"""
        parsed = server._parse_netsh_interfaces(uk_sample)
        self.assertEqual(parsed["ssid"], "Kyiv-Fiber-5G")
        self.assertEqual(parsed["bssid"], "AA:BB:CC:DD:EE:FF")
        self.assertEqual(parsed["channel"], 44)
        self.assertEqual(parsed["signalPct"], 86)

    def test_netsh_networks_nmcli_and_iw_scan_parsers(self) -> None:
        bssid_out = """
SSID 1 : HomeNet
    Authentication          : WPA2-Personal
    BSSID 1                 : 11:22:33:44:55:66
         Signal             : 92%
         Channel            : 36
"""
        self.assertEqual(len(server._parse_netsh_networks_bssid(bssid_out)), 1)

        nmcli_out = r"My\:Home:AA\:BB\:CC\:DD\:EE\:FF:78:6:WPA2"
        nm = server._parse_nmcli_wifi(nmcli_out)
        self.assertEqual(nm[0]["ssid"], "My:Home")
        self.assertEqual(nm[0]["bssid"], "AA:BB:CC:DD:EE:FF")
        self.assertEqual(nm[0]["signal"], 78)
        self.assertEqual(nm[0]["channel"], 6)

        iw_out = """
BSS 12:34:56:78:9a:bc(on wlan0)
\tfreq: 5180
\tsignal: -55.00 dBm
\tSSID: Test5G
\tRSN:\t * Version: 1
"""
        iw = server._parse_iw_scan(iw_out)
        self.assertEqual(iw[0]["ssid"], "Test5G")
        self.assertEqual(iw[0]["channel"], 36)
        self.assertEqual(iw[0]["signal"], 90)
        self.assertEqual(iw[0]["auth"], "WPA2")

    def test_ble_bluez_info_parser_and_unpowered_graceful(self) -> None:
        airtag = features._parse_bluetoothctl_info(
            "AA:BB:CC:11:22:33",
            "AA-BB-CC-11-22-33",
            "Device AA:BB:CC:11:22:33\n\tAlias: AirTag Tracker\n\tRSSI: 0xffffffd0 (-48)\n",
        )
        self.assertEqual(airtag["risk"], "high")
        self.assertEqual(airtag["rssi"], -48)
        self.assertIn("ble_cam_or_tracker", airtag["evidence"])

        close_dev = features._parse_bluetoothctl_info("11:22:33:44:55:66", "Unknown Beacon", "\tRSSI: -52\n")
        self.assertEqual(close_dev["risk"], "low")
        self.assertIn("ble_very_close", close_dev["evidence"])

        safe_dev = features._parse_bluetoothctl_info("11:22:33:44:55:77", "Headphones", "\tRSSI: -79\n")
        self.assertEqual(safe_dev["risk"], "safe")

        with mock.patch.object(features, "IS_WIN", False), mock.patch.object(
            features.subprocess,
            "run",
            return_value=mock.Mock(returncode=0, stdout="Controller AA:BB:CC:DD:EE:FF host\n\tPowered: no\n"),
        ):
            res = features.scan_ble_devices()
            self.assertFalse(res["ok"])
            self.assertEqual(res["source"], "bluez_unavailable")

    def test_subnet_hosts_and_loopback_filter(self) -> None:
        _net23, hosts23 = server._compute_scan_hosts("10.0.2.0/23", "10.0.3.42", "10.0.2.1")
        self.assertEqual(len(hosts23), 510)
        self.assertIn("10.0.3.5", hosts23)

        _net16, hosts16 = server._compute_scan_hosts("172.16.0.0/16", "172.16.40.10", "172.16.0.1")
        self.assertEqual(len(hosts16), 255)
        self.assertIn("172.16.40.99", hosts16)
        self.assertIn("172.16.0.1", hosts16)

        for lo in ("127.0.0.1", "127.0.1.1", "::1", "[::1]", "::ffff:127.0.0.1"):
            self.assertTrue(server._is_loopback_addr(lo), f"Expected loopback for {lo}")
        for ext in ("1.1.1.1", "192.168.1.50", "2606:4700:4700::1111"):
            self.assertFalse(server._is_loopback_addr(ext), f"Expected non-loopback for {ext}")

    def test_no_russian_anywhere_in_repo_code(self) -> None:
        targets = [
            "features.py", "server.py", "extras.py", "qrcode_gen.py",
            "i18n.js", "shell.js", "isp-report.js", "app.js", "README.md",
            "walkthrough.md", "PHASE_0_AUDIT_REPORT.md", "PHASE_0_FEATURE_MATRIX.md",
            "PHASE_0_SECURITY_REPORT.md", "PHASE_0_CROSS_PLATFORM_REPORT.md",
            "PHASE_0_TESTING_REPORT.md", "PHASE_0_ARCHITECTURE_PROPOSAL.md",
        ]
        for rel in targets:
            path = ROOT / rel
            if not path.exists():
                continue
            txt = path.read_text(encoding="utf-8")
            self.assertNotIn("Содержимое ключа", txt, f"Russian string found in {rel}")
            for ch in ("ы", "э", "ъ", "ё", "Ы", "Э", "Ъ", "Ё"):
                self.assertNotIn(ch, txt, f"Russian-specific letter {ch!r} found in {rel}")


if __name__ == "__main__":
    unittest.main()
