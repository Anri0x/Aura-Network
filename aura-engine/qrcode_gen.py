"""Pure-Python ISO/IEC 18004 QR Code Generator (Byte mode, M ECC, SVG & matrix).

Python 3.10+ standard library only — zero external packages.
"""

from __future__ import annotations

import html

# GF(256) primitive polynomial 0x11D
_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_gen_poly(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        next_poly = [0] * (len(poly) + 1)
        root = _EXP[i]
        for j, coeff in enumerate(poly):
            next_poly[j] ^= coeff
            next_poly[j + 1] ^= _gf_mul(coeff, root)
        poly = next_poly
    return poly


def _rs_remainder(data: list[int], ec_len: int) -> list[int]:
    gen = _rs_gen_poly(ec_len)
    res = list(data) + [0] * ec_len
    for i in range(len(data)):
        factor = res[i]
        if factor != 0:
            for j in range(1, len(gen)):
                res[i + j] ^= _gf_mul(gen[j], factor)
    return res[len(data) :]


# Version -> (total_codewords, ec_per_block, g1_blocks, g1_data, g2_blocks, g2_data) for ECC Level M
_VER_M: dict[int, tuple[int, int, int, int, int, int]] = {
    1: (26, 10, 1, 16, 0, 0),
    2: (44, 16, 1, 28, 0, 0),
    3: (70, 26, 1, 44, 0, 0),
    4: (100, 18, 2, 32, 0, 0),
    5: (134, 24, 2, 43, 0, 0),
    6: (172, 16, 4, 27, 0, 0),
    7: (196, 18, 4, 31, 0, 0),
    8: (242, 22, 2, 38, 2, 39),
    9: (292, 22, 3, 36, 2, 37),
    10: (346, 26, 4, 43, 1, 44),
    11: (404, 30, 1, 50, 4, 51),
    12: (466, 22, 6, 36, 2, 37),
}

_ALIGN_POS: dict[int, list[int]] = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
}


def _select_version(byte_len: int) -> int:
    for ver in range(1, 13):
        _, _, g1_b, g1_d, g2_b, g2_d = _VER_M[ver]
        cap_bits = (g1_b * g1_d + g2_b * g2_d) * 8
        cc_bits = 8 if ver < 10 else 16
        if 4 + cc_bits + byte_len * 8 <= cap_bits:
            return ver
    raise ValueError("QR payload exceeds supported version 12 capacity")


def _encode_codewords(payload: bytes, ver: int) -> list[int]:
    _, ec_len, g1_b, g1_d, g2_b, g2_d = _VER_M[ver]
    data_cw_total = g1_b * g1_d + g2_b * g2_d
    bits: list[int] = []

    def push_bits(val: int, count: int) -> None:
        for s in range(count - 1, -1, -1):
            bits.append((val >> s) & 1)

    push_bits(0b0100, 4)  # Byte mode
    push_bits(len(payload), 8 if ver < 10 else 16)
    for b in payload:
        push_bits(b, 8)

    cap_bits = data_cw_total * 8
    term = min(4, cap_bits - len(bits))
    push_bits(0, term)
    while len(bits) % 8 != 0:
        bits.append(0)

    cw = [0] * (len(bits) // 8)
    for i in range(len(cw)):
        byte_val = 0
        for j in range(8):
            byte_val = (byte_val << 1) | bits[i * 8 + j]
        cw[i] = byte_val

    pad_bytes = [0xEC, 0x11]
    idx = 0
    while len(cw) < data_cw_total:
        cw.append(pad_bytes[idx % 2])
        idx += 1

    blocks_data: list[list[int]] = []
    blocks_ec: list[list[int]] = []
    pos = 0
    for count, dlen in ((g1_b, g1_d), (g2_b, g2_d)):
        for _ in range(count):
            blk = cw[pos : pos + dlen]
            pos += dlen
            blocks_data.append(blk)
            blocks_ec.append(_rs_remainder(blk, ec_len))

    out: list[int] = []
    max_d = max(len(b) for b in blocks_data)
    for i in range(max_d):
        for blk in blocks_data:
            if i < len(blk):
                out.append(blk[i])
    for i in range(ec_len):
        for ec in blocks_ec:
            out.append(ec[i])
    return out


def _bch_format(mask_id: int) -> int:
    # Level M indicator = 0b00 -> 5-bit data = (0b00 << 3) | mask_id
    data = mask_id & 0x7
    d = data << 10
    gen = 0b10100110111
    for i in range(14, 9, -1):
        if (d >> i) & 1:
            d ^= gen << (i - 10)
    return ((data << 10) | d) ^ 0b101010000010010


def _bch_version(ver: int) -> int:
    d = ver << 12
    gen = 0b1111100100101
    for i in range(17, 11, -1):
        if (d >> i) & 1:
            d ^= gen << (i - 12)
    return (ver << 12) | d


def _build_base_matrix(ver: int) -> tuple[list[list[int | None]], list[list[bool]]]:
    n = ver * 4 + 17
    mat: list[list[int | None]] = [[None] * n for _ in range(n)]
    reserved = [[False] * n for _ in range(n)]

    def set_mod(r: int, c: int, val: int) -> None:
        if 0 <= r < n and 0 <= c < n:
            mat[r][c] = val
            reserved[r][c] = True

    def place_finder(r0: int, c0: int) -> None:
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                rr, cc = r0 + dr, c0 + dc
                if not (0 <= rr < n and 0 <= cc < n):
                    continue
                if dr in (-1, 7) or dc in (-1, 7):
                    set_mod(rr, cc, 0)
                elif dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                    set_mod(rr, cc, 1)
                else:
                    set_mod(rr, cc, 0)

    place_finder(0, 0)
    place_finder(0, n - 7)
    place_finder(n - 7, 0)

    def place_align(rc: int, cc: int) -> None:
        for dr in range(-2, 3):
            for dc in range(-2, 3):
                val = 1 if (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0)) else 0
                set_mod(rc + dr, cc + dc, val)

    apos = _ALIGN_POS[ver]
    for r in apos:
        for c in apos:
            if reserved[r][c]:
                continue
            place_align(r, c)

    for i in range(8, n - 8):
        if not reserved[6][i]:
            set_mod(6, i, 1 - (i % 2))
        if not reserved[i][6]:
            set_mod(i, 6, 1 - (i % 2))

    # Dark module & format reserve
    set_mod(4 * ver + 9, 8, 1)
    for i in range(9):
        reserved[8][i] = True
        reserved[i][8] = True
    for i in range(8):
        reserved[8][n - 1 - i] = True
        reserved[n - 1 - i][8] = True

    if ver >= 7:
        vbits = _bch_version(ver)
        for i in range(18):
            bit = (vbits >> i) & 1
            r = i // 3
            c = n - 11 + (i % 3)
            set_mod(r, c, bit)
            set_mod(c, r, bit)

    return mat, reserved


def _apply_format(mat: list[list[int | None]], mask_id: int) -> None:
    n = len(mat)
    fmt = _bch_format(mask_id)
    coords_a = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ]
    coords_b = [
        (n - 1, 8), (n - 2, 8), (n - 3, 8), (n - 4, 8), (n - 5, 8), (n - 6, 8), (n - 7, 8),
        (8, n - 8), (8, n - 7), (8, n - 6), (8, n - 5), (8, n - 4), (8, n - 3), (8, n - 2), (8, n - 1),
    ]
    for i in range(15):
        bit = (fmt >> i) & 1
        ra, ca = coords_a[i]
        rb, cb = coords_b[i]
        mat[ra][ca] = bit
        mat[rb][cb] = bit


def _mask_cond(mask_id: int, r: int, c: int) -> bool:
    if mask_id == 0:
        return (r + c) % 2 == 0
    if mask_id == 1:
        return r % 2 == 0
    if mask_id == 2:
        return c % 3 == 0
    if mask_id == 3:
        return (r + c) % 3 == 0
    if mask_id == 4:
        return (r // 2 + c // 3) % 2 == 0
    if mask_id == 5:
        return ((r * c) % 2 + (r * c) % 3) == 0
    if mask_id == 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
    return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0


def _penalty(mat: list[list[int]]) -> int:
    n = len(mat)
    score = 0
    # 1. Runs in rows and columns
    for r in range(n):
        run = 1
        for c in range(1, n):
            if mat[r][c] == mat[r][c - 1]:
                run += 1
            else:
                if run >= 5:
                    score += 3 + (run - 5)
                run = 1
        if run >= 5:
            score += 3 + (run - 5)
    for c in range(n):
        run = 1
        for r in range(1, n):
            if mat[r][c] == mat[r - 1][c]:
                run += 1
            else:
                if run >= 5:
                    score += 3 + (run - 5)
                run = 1
        if run >= 5:
            score += 3 + (run - 5)

    # 2. 2x2 blocks
    for r in range(n - 1):
        for c in range(n - 1):
            v = mat[r][c]
            if v == mat[r][c + 1] == mat[r + 1][c] == mat[r + 1][c + 1]:
                score += 3

    # 3. Finder-like 1:1:3:1:1 patterns
    pat_a = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
    pat_b = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
    for r in range(n):
        row = mat[r]
        for c in range(n - 10):
            seg = row[c : c + 11]
            if seg == pat_a or seg == pat_b:
                score += 40
    for c in range(n):
        for r in range(n - 10):
            seg = [mat[r + k][c] for k in range(11)]
            if seg == pat_a or seg == pat_b:
                score += 40

    # 4. Dark ratio balance
    dark = sum(sum(row) for row in mat)
    total = n * n
    pct = (dark * 100) / total
    k = int(abs(pct - 50) // 5)
    score += k * 10
    return score


def generate_qr_matrix(text: str) -> list[list[bool]]:
    payload = text.encode("utf-8")
    ver = _select_version(len(payload))
    codewords = _encode_codewords(payload, ver)
    bits: list[int] = []
    for cw in codewords:
        for s in range(7, -1, -1):
            bits.append((cw >> s) & 1)

    base, reserved = _build_base_matrix(ver)
    n = len(base)

    best_mat: list[list[int]] | None = None
    best_pen = 10**9

    for mask_id in range(8):
        m: list[list[int]] = [[0 if cell is None else int(cell) for cell in row] for row in base]
        bidx = 0
        col = n - 1
        up = True
        while col > 0:
            if col == 6:
                col -= 1
            rows = range(n - 1, -1, -1) if up else range(n)
            for r in rows:
                for dc in (0, -1):
                    cc = col + dc
                    if not reserved[r][cc]:
                        bit = bits[bidx] if bidx < len(bits) else 0
                        bidx += 1
                        if _mask_cond(mask_id, r, cc):
                            bit ^= 1
                        m[r][cc] = bit
            up = not up
            col -= 2
        _apply_format(m, mask_id)
        pen = _penalty(m)
        if pen < best_pen:
            best_pen = pen
            best_mat = m

    assert best_mat is not None
    return [[bool(cell) for cell in row] for row in best_mat]


def render_qr_svg(text: str, fg: str = "#111827", bg: str = "#ffffff", border: int = 4) -> dict[str, object]:
    matrix = generate_qr_matrix(text)
    size = len(matrix)
    dim = size + border * 2
    paths: list[str] = []
    for r in range(size):
        y = r + border
        c = 0
        while c < size:
            if matrix[r][c]:
                start = c
                while c < size and matrix[r][c]:
                    c += 1
                paths.append(f"M{start + border},{y}h{c - start}v1h-{c - start}z")
            else:
                c += 1
    fg_safe = html.escape(fg, quote=True)
    bg_safe = html.escape(bg, quote=True)
    path_tag = f'<path d="{"".join(paths)}" fill="{fg_safe}"/>' if paths else ""
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {dim} {dim}" '
        f'shape-rendering="crispEdges" stroke="none">'
        f'<rect width="{dim}" height="{dim}" fill="{bg_safe}"/>'
        f"{path_tag}</svg>"
    )
    return {"size": size, "matrix": matrix, "svg": svg}
