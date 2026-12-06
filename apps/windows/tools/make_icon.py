"""Draws the Seyf mark (lime rounded square, ink block S; same geometry as App.AppIcon and Mark.S in App.axaml)
into Seyf.Windows/Assets/seyf.ico with 16, 24, 32, 48, 64 and 256 px PNG frames. Standard library only.

    python3 apps/windows/tools/make_icon.py
"""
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
    raw = b"".join(rows)

    def chunk(kind, data):
        c = struct.pack(">I", len(data)) + kind + data
        return c + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    sizes = [16, 24, 32, 48, 64, 256]
    images = [render(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, img in zip(sizes, images):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    out = os.path.join(os.path.dirname(__file__), "..", "Seyf.Windows", "Assets", "seyf.ico")
    with open(out, "wb") as f:
        f.write(header + entries + b"".join(images))
    print(os.path.normpath(out), offset, "bytes")


if __name__ == "__main__":
    main()
