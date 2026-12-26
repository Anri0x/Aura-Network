"""Unit tests for pure-Python ISO/IEC 18004 QR code generator (`qrcode_gen.py`)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import qrcode_gen  # noqa: E402


def _has_finder_pattern(matrix: list[list[bool]], r0: int, c0: int) -> bool:
    for r in range(7):
        for c in range(7):
            expected = (
                r in (0, 6)
                or c in (0, 6)
                or (2 <= r <= 4 and 2 <= c <= 4)
            )
            if matrix[r0 + r][c0 + c] is not expected:
                return False
    return True


class TestQrCodeGen(unittest.TestCase):
    def test_matrix_size_and_finder_patterns(self) -> None:
        mat = qrcode_gen.generate_qr_matrix("WIFI:T:WPA;S:HomeNet;P:SecretPass;;")
        n = len(mat)
        self.assertGreaterEqual(n, 21)
        self.assertEqual((n - 17) % 4, 0)
        self.assertTrue(all(len(row) == n for row in mat))
        self.assertTrue(_has_finder_pattern(mat, 0, 0))
        self.assertTrue(_has_finder_pattern(mat, 0, n - 7))
        self.assertTrue(_has_finder_pattern(mat, n - 7, 0))

    def test_utf8_georgian_and_ukrainian_ssid(self) -> None:
        payload = "WIFI:T:WPA;S:თბილისი-Київ-WiFi;P:Пароль123!;;"
        qr = qrcode_gen.render_qr_svg(payload)
        self.assertEqual(qr["size"], len(qr["matrix"]))
        self.assertIn("<svg ", qr["svg"])
        self.assertIn("<path d=", qr["svg"])

    def test_empty_and_oversized_input(self) -> None:
        empty_mat = qrcode_gen.generate_qr_matrix("")
        self.assertEqual(len(empty_mat), 21)
        with self.assertRaises(ValueError):
            qrcode_gen.generate_qr_matrix("A" * 600)

    def test_svg_attribute_escaping(self) -> None:
        qr = qrcode_gen.render_qr_svg("WIFI:T:nopass;S:Cafe;;", fg='#000"><script>', bg='#fff')
        self.assertNotIn("<script>", qr["svg"])
        self.assertIn("&quot;&gt;&lt;script&gt;", qr["svg"])


if __name__ == "__main__":
    unittest.main()
