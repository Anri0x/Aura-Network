"""Frontend integrity, 3-language i18n parity, and live HTTP server security tests."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402


class _NoErrorRedirect(urllib.request.HTTPErrorProcessor):
    def http_response(self, request, response):  # type: ignore[override]
        return response

    https_response = http_response


OPENER = urllib.request.build_opener(_NoErrorRedirect())


class TestFrontendAssets(unittest.TestCase):
    def test_all_pages_and_scripts_present(self) -> None:
        expected = [
            "index.html", "doctor.html", "isp-report.html", "heatmap.html",
            "wifi-qr.html", "gaming.html", "dns.html", "cameras.html",
            "style.css", "pages.css", "i18n.js", "shell.js", "app.js",
            "doctor.js", "isp-report.js", "heatmap.js", "wifi-qr.js",
            "gaming.js", "dns.js", "cameras.js",
        ]
        for fname in expected:
            self.assertTrue((ROOT / fname).exists(), f"Missing asset: {fname}")

    def test_i18n_three_way_parity_en_ka_uk(self) -> None:
        script = r"""
const fs = require('fs');
const vm = require('vm');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('i18n.js', 'utf8'), ctx);
const { LANGS, I18N } = ctx.window;
const codes = LANGS.map((l) => l.code);
if (!codes.includes('ka') || !codes.includes('en') || !codes.includes('uk')) {
  throw new Error('Expected ka, en, uk in LANGS: ' + JSON.stringify(codes));
}
if (codes.includes('ru')) {
  throw new Error('Russian language code must not exist');
}
const enKeys = Object.keys(I18N.en);
for (const code of ['ka', 'uk']) {
  const keys = new Set(Object.keys(I18N[code]));
  const missing = enKeys.filter((k) => !keys.has(k));
  const extra = [...keys].filter((k) => !I18N.en.hasOwnProperty(k));
  const typeMismatch = enKeys.filter((k) => typeof I18N.en[k] !== typeof I18N[code][k]);
  if (missing.length || extra.length || typeMismatch.length) {
    throw new Error(JSON.stringify({ code, missing, extra, typeMismatch }));
  }
}
console.log(JSON.stringify({ langs: codes, keyCount: enKeys.length }));
"""
        res = subprocess.run(["node", "-e", script], cwd=str(ROOT), capture_output=True, text=True, check=True)
        parsed = json.loads(res.stdout)
        self.assertEqual(set(parsed["langs"]), {"ka", "en", "uk"})
        self.assertGreater(parsed["keyCount"], 200)

    def test_app_js_escapes_best_open_ssid(self) -> None:
        app_txt = (ROOT / "app.js").read_text(encoding="utf-8")
        self.assertIn("esc(t('ch.bestOpen', chData.bestOpen.ssid", app_txt)
        self.assertNotIn("`${t('ch.bestOpen'", app_txt)


class TestHttpServerSecurityAndRoutes(unittest.TestCase):
    httpd: server.LocalServer
    thread: threading.Thread
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.httpd = server.create_server(0)
        cls.port = cls.httpd.server_address[1]
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _req(
        self,
        path: str,
        method: str = "GET",
        body: dict[str, object] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        hdrs = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=hdrs, method=method)
        resp = OPENER.open(req, timeout=15)
        raw = resp.read()
        resp_headers = {k.lower(): v for k, v in resp.headers.items()}
        return resp.status, resp_headers, raw

    def test_root_html_and_security_headers(self) -> None:
        st, hdrs, raw = self._req("/")
        self.assertEqual(st, 200)
        self.assertIn("Wi-Fi Monitor", raw.decode("utf-8"))
        self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")
        self.assertEqual(hdrs.get("referrer-policy"), "no-referrer")
        self.assertIn("default-src 'self'", hdrs.get("content-security-policy", ""))

    def test_non_static_source_files_return_404(self) -> None:
        for secret in ("/server.py", "/features.py", "/extras.py", "/tests/test_qrcode.py", "/README.md"):
            st, _hdrs, _raw = self._req(secret)
            self.assertEqual(st, 404, f"Expected 404 for {secret}")

    def test_host_header_rebinding_blocked(self) -> None:
        st, _hdrs, _raw = self._req("/api/info", headers={"Host": "evil.example"})
        self.assertEqual(st, 403)

    def test_post_and_csrf_enforced(self) -> None:
        for ep in (
            "/api/wifi-credentials",
            "/api/devices",
            "/api/speedtest",
            "/api/doctor",
            "/api/gaming/bufferbloat",
            "/api/dns/benchmark",
            "/api/cameras/scan",
        ):
            st_get, _h, _r = self._req(ep, method="GET")
            self.assertEqual(st_get, 405, f"GET {ep} should return 405")
            st_no_csrf, _h2, _r2 = self._req(ep, method="POST", body={})
            self.assertEqual(st_no_csrf, 403, f"POST {ep} without CSRF should return 403")

        st_qr, _h, raw_qr = self._req(
            "/api/wifi-qr",
            method="POST",
            body={"ssid": "TestNet", "password": "Password1", "auth": "WPA"},
            headers={"X-Requested-With": "wifi-monitor"},
        )
        self.assertEqual(st_qr, 200)
        parsed = json.loads(raw_qr)
        self.assertTrue(parsed["ok"])
        self.assertIn("<svg", parsed["svg"])

    def test_heatmap_svg_rejected_png_accepted(self) -> None:
        st_svg, _h, _r = self._req(
            "/api/heatmap",
            method="POST",
            body={"bgImage": "data:image/svg+xml;base64,PHN2Zy8+"},
            headers={"X-Requested-With": "wifi-monitor"},
        )
        self.assertEqual(st_svg, 400)

        png_uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        st_png, _h2, raw_png = self._req(
            "/api/heatmap",
            method="POST",
            body={"bgImage": png_uri},
            headers={"X-Requested-With": "wifi-monitor"},
        )
        self.assertEqual(st_png, 200)
        self.assertTrue(json.loads(raw_png)["ok"])

    def test_no_simulated_or_mock_data_in_runtime_files(self) -> None:
        forbidden = [
            "Aura-Home-5G",
            "Neighbor-5G-Living",
            "Apple Watch",
            "Galaxy Buds2",
            "_seedInitialHistory",
            "MyHome-WiFi",
            "Intel(R) Wi-Fi 6 AX201",
        ]
        runtime_files = [
            ROOT / "server.py",
            ROOT / "extras.py",
            ROOT / "features.py",
            ROOT / "server.js",
            ROOT / "lib" / "network.js",
            ROOT / "lib" / "features.js",
            ROOT / "app.js",
            ROOT / "heatmap.js",
            ROOT / "wifi-qr.js",
        ]
        for path in runtime_files:
            txt = path.read_text(encoding="utf-8")
            for marker in forbidden:
                self.assertNotIn(marker, txt, f"Mock/simulated marker {marker!r} found in {path.name}")

    def test_single_flight_429_when_lock_held(self) -> None:
        acquired = server.HTTP_SCAN_LOCK.acquire(blocking=False)
        self.assertTrue(acquired)
        try:
            st, _h, raw = self._req("/api/devices", method="POST", body={}, headers={"X-Requested-With": "wifi-monitor"})
            self.assertEqual(st, 429)
            self.assertEqual(json.loads(raw).get("error"), "scan_in_progress")
        finally:
            server.HTTP_SCAN_LOCK.release()

    def test_concurrent_requests_thread_safety(self) -> None:
        import concurrent.futures

        def _worker(idx: int) -> list[int]:
            codes: list[int] = []
            for ep in ("/api/metrics", "/api/history", "/api/events", "/api/security"):
                st, _h, raw = self._req(ep)
                self.assertEqual(st, 200)
                json.loads(raw)
                codes.append(st)
            st_q, _hq, raw_q = self._req(
                "/api/wifi-qr",
                method="POST",
                body={"ssid": f"Net-{idx}", "password": "Password1", "auth": "WPA"},
                headers={"X-Requested-With": "wifi-monitor"},
            )
            self.assertEqual(st_q, 200)
            self.assertTrue(json.loads(raw_q)["ok"])
            codes.append(st_q)
            return codes

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            results = list(ex.map(_worker, range(12)))
        self.assertEqual(len(results), 12)

    def test_security_concurrency_single_flight_cache(self) -> None:
        import concurrent.futures

        with server.STATE_LOCK:
            saved_net = dict(server._NET_CACHE)
            server._NET_CACHE.clear()
        with server._SECURITY_ENV_LOCK:
            saved_env = dict(server._SECURITY_ENV_CACHE)
            server._SECURITY_ENV_CACHE.update({"t": 0.0, "dns": None, "fw": None})

        calls = {"net": 0, "dns": 0, "fw": 0}
        count_lock = threading.Lock()

        def fake_refresh() -> dict[str, object]:
            time.sleep(0.15)
            with count_lock:
                calls["net"] += 1
            info = {
                "name": "eth0", "desc": "eth0", "status": "Up", "mac": "00:11:22:33:44:55",
                "ip": "192.168.1.50", "gateway": "192.168.1.1", "subnet": "192.168.1.0/24",
                "prefixLen": 24, "wifi": False, "ssid": "", "bssid": "", "auth": "", "vpn": "",
            }
            with server.STATE_LOCK:
                server._NET_CACHE.clear()
                server._NET_CACHE.update(info)
            return info

        def fake_dns() -> list[str]:
            time.sleep(0.1)
            with count_lock:
                calls["dns"] += 1
            return ["1.1.1.1"]

        def fake_fw() -> tuple[str, str]:
            time.sleep(0.1)
            with count_lock:
                calls["fw"] += 1
            return ("ok", "All profiles active")

        try:
            with (
                mock.patch.object(server, "refresh_net_info", side_effect=fake_refresh),
                mock.patch.object(server.features, "detect_system_dns", side_effect=fake_dns),
                mock.patch.object(server.extras, "inspect_firewall_status", side_effect=fake_fw),
            ):
                def _hit(_idx: int) -> int:
                    st, _h, raw = self._req("/api/security")
                    self.assertEqual(st, 200)
                    parsed = json.loads(raw)
                    self.assertIn("checks", parsed)
                    return st

                with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
                    statuses = list(ex.map(_hit, range(12)))
                self.assertEqual(statuses, [200] * 12)
                self.assertEqual(calls["net"], 1)
                self.assertEqual(calls["dns"], 1)
                self.assertEqual(calls["fw"], 1)
        finally:
            with server.STATE_LOCK:
                server._NET_CACHE.clear()
                server._NET_CACHE.update(saved_net)
            with server._SECURITY_ENV_LOCK:
                server._SECURITY_ENV_CACHE.clear()
                server._SECURITY_ENV_CACHE.update(saved_env)


if __name__ == "__main__":
    unittest.main()
