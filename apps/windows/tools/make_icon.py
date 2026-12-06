"""Draws the Seyf icons. Standard library only.

- Seyf.Windows/Assets/seyf.ico: the Seyf mark (lime rounded square, ink block S; same geometry as App.AppIcon and
  Mark.S in App.axaml) at 16, 24, 32, 48, 64 and 256 px.
- Seyf.Windows/Assets/Badges/badge-*.ico: File Explorer status badges at 16, 32, 48 and 256 px, drawn in the lower-left
  corner of a transparent square (Explorer lays the whole image over the item's icon). Colours are the web app's
  badge tones (apps/web/src/styles/skin.css): ok = lime #daf43f with ink, info = light grey #c9c9c9 (--info) with ink,
  warn = amber #f2b54a with ink, danger = red #ff5f5f with white.

    python3 apps/windows/tools/make_icon.py
"""
import math
import os
import struct
import zlib

LIME = (0xDA, 0xF4, 0x3F)
INK = (0x0D, 0x10, 0x02)
# Mark.S on a 16x16 grid: M4,3 H12 V5 H6 V7 H12 V13 H4 V11 H10 V9 H4 Z, as rectangles (x0, y0, x1, y1)
S_RECTS = [(4, 3, 12, 5), (4, 5, 6, 7), (4, 7, 12, 9), (10, 9, 12, 11), (4, 11, 12, 13)]
RADIUS = 3.0
SS = 8  # supersampling per axis


def inside_rounded(x, y):
    r = RADIUS
    cx = min(max(x, r), 16 - r)
    cy = min(max(y, r), 16 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_s(x, y):
    return any(x0 <= x < x1 and y0 <= y < y1 for x0, y0, x1, y1 in S_RECTS)


def png(size, rows):
    raw = b"".join(rows)

    def chunk(kind, data):
        c = struct.pack(">I", len(data)) + kind + data
        return c + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def ico(path, sizes, images):
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, img in zip(sizes, images):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    with open(path, "wb") as f:
        f.write(header + entries + b"".join(images))
    print(os.path.normpath(path), offset, "bytes")


# ---------------- status badges ----------------

def seg(px, py, ax, ay, bx, by, w):
    """Inside a capsule (thick line with round caps) from a to b, width w."""
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2 <= (w / 2) ** 2


def tri(px, py, a, b, c):
    def side(p1, p2):
        return (px - p2[0]) * (p1[1] - p2[1]) - (p1[0] - p2[0]) * (py - p2[1])
    d1, d2, d3 = side(a, b), side(b, c), side(c, a)
    return not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0))


def arc_arrow(px, py, start, end, r=0.5, w=0.2):
    """A ring segment from angle start to end (degrees, y down) with an arrowhead at the end."""
    d = math.hypot(px, py)
    a = math.degrees(math.atan2(py, px)) % 360
    on_ring = abs(d - r) <= w / 2 and ((a - start) % 360) <= ((end - start) % 360)
    e = math.radians(end)
    tip = (r * math.cos(e), r * math.sin(e))
    tx, ty = -math.sin(e), math.cos(e)  # direction of travel
    nx, ny = math.cos(e), math.sin(e)
    h = 0.24
    head = tri(px, py, (tip[0] + tx * h, tip[1] + ty * h), (tip[0] + nx * h, tip[1] + ny * h), (tip[0] - nx * h, tip[1] - ny * h))
    return on_ring or head


GLYPHS = {
    "stored": lambda x, y: seg(x, y, -0.42, 0.02, -0.12, 0.32, 0.26) or seg(x, y, -0.12, 0.32, 0.44, -0.28, 0.26),
    "syncing": lambda x, y: arc_arrow(x, y, 200, 340) or arc_arrow(x, y, 20, 160),
    "attention": lambda x, y: seg(x, y, 0, -0.5, 0, 0.1, 0.26) or x * x + (y - 0.42) ** 2 <= 0.15 ** 2,
    "failed": lambda x, y: seg(x, y, -0.34, -0.34, 0.34, 0.34, 0.26) or seg(x, y, -0.34, 0.34, 0.34, -0.34, 0.26),
}
TONES = {  # fill, glyph
    "stored": ((0xDA, 0xF4, 0x3F), (0x0D, 0x10, 0x02)),
    "syncing": ((0xC9, 0xC9, 0xC9), (0x0D, 0x10, 0x02)),
    "attention": ((0xF2, 0xB5, 0x4A), (0x0D, 0x10, 0x02)),
    "failed": ((0xFF, 0x5F, 0x5F), (0xFF, 0xFF, 0xFF)),
}
RIM = (0x05, 0x05, 0x05)


def badge(size, name):
    fill, ink = TONES[name]
    glyph = GLYPHS[name]
    diameter = max(9.0, size * 0.56)
    rim = max(1.0, size / 24)
    r_out = diameter / 2
    cx, cy = r_out, size - r_out
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc = [0.0, 0.0, 0.0]
            cover = 0
            for sy in range(SS):
                for sx in range(SS):
                    x = px + (sx + 0.5) / SS - cx
                    y = py + (sy + 0.5) / SS - cy
                    d = math.hypot(x, y)
                    if d > r_out:
                        continue
                    cover += 1
                    if d > r_out - rim:
                        c = RIM
                    elif glyph(x / (r_out - rim), y / (r_out - rim)):
                        c = ink
                    else:
                        c = fill
                    for i in range(3):
                        acc[i] += c[i]
            if cover == 0:
                row += bytes(4)
            else:
                row += bytes([round(a / cover) for a in acc] + [round(255 * cover / (SS * SS))])
        rows.append(bytes(row))
    return png(size, rows)


def render(size):
    rows = []
    for py in range(size):
        row = bytearray([0])  # PNG filter: none
        for px in range(size):
            bg = ink = 0
            for sy in range(SS):
                for sx in range(SS):
                    x = (px + (sx + 0.5) / SS) * 16 / size
                    y = (py + (sy + 0.5) / SS) * 16 / size
                    if inside_rounded(x, y):
                        bg += 1
                        if in_s(x, y):
                            ink += 1
            n = SS * SS
            if bg == 0:
                row += bytes(4)
                continue
            t = ink / bg
            rgb = [round(LIME[i] * (1 - t) + INK[i] * t) for i in range(3)]
            row += bytes(rgb + [round(255 * bg / n)])
        rows.append(bytes(row))
    return png(size, rows)


def main():
    assets = os.path.join(os.path.dirname(__file__), "..", "Seyf.Windows", "Assets")
    sizes = [16, 24, 32, 48, 64, 256]
    ico(os.path.join(assets, "seyf.ico"), sizes, [render(s) for s in sizes])
    os.makedirs(os.path.join(assets, "Badges"), exist_ok=True)
    for name in GLYPHS:
        sizes = [16, 32, 48, 256]
        ico(os.path.join(assets, "Badges", f"badge-{name}.ico"), sizes, [badge(s, name) for s in sizes])


if __name__ == "__main__":
    main()
