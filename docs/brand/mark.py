"""Geometry and palette of the FaNotes mark: a handwritten italic f whose crossbar is a highlighter stroke.

Everything is drawn on the 108 x 108 adaptive-icon grid (centre 54, 54). The f is a filled outline
built from a centre line (three cubic Beziers) and a pen-pressure width that tapers at both hooks, so
it reads as one stroke of a fountain pen. Used by gen.py (vector masters) and export.py (PNGs).
"""
import math

PAPER = "#F7F5F0"   # tile; the site's --paper
INK_BLUE = "#1D5B87"  # the f; fountain-pen blue, close to the app accent #2A6F97
MARKER = "#F6CF3E"  # highlighter crossbar
INK = "#1B1F27"     # text and one-colour mark on light grounds; the site's --ink
NIGHT = "#191919"   # dark app background (splash in dark mode)

# Scale of the mark on the grid. ADAPTIVE keeps the whole mark inside the 66 dp safe circle of an
# adaptive icon; FULL is for surfaces without a launcher mask (desktop, favicon, store icon).
ADAPTIVE = 0.86
FULL = 1.0

# Centre line of the f on the 108 grid at scale 1: bottom hook -> diagonal stem -> top hook.
_SEGMENTS = (
    ((34.0, 74.0), (37.0, 81.0), (45.5, 81.5), (49.0, 72.5)),
    ((49.0, 72.5), (52.6, 63.0), (56.0, 46.0), (59.5, 36.5)),
    ((59.5, 36.5), (62.5, 28.0), (70.5, 26.5), (75.0, 32.0)),
)
_THIN, _THICK = 6.4, 12.6  # pen width at the hooks and in the stem, grid units at scale 1
# Highlighter crossbar: a chisel-tip parallelogram behind the stem.
_BAR = dict(x0=34.0, x1=74.5, y=46.0, h=12.0, slant=2.4)
# Optical centre: the f leans right, so the mark is nudged left and up a little.
_NUDGE = (-0.6, -0.4)


def _bez(p, t):
    u = 1 - t
    return tuple(u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d for a, b, c, d in zip(*p))


def _dbez(p, t):
    u = 1 - t
    return tuple(3 * u * u * (b - a) + 6 * u * t * (c - b) + 3 * t * t * (d - c) for a, b, c, d in zip(*p))


def _xf(s, cx, cy):
    return lambda x, y: (cx + (x - 54 + _NUDGE[0]) * s, cy + (y - 54 + _NUDGE[1]) * s)


def _fmt(q):
    return f"{q[0]:.2f},{q[1]:.2f}"


def f_path(s=FULL, cx=54.0, cy=54.0, steps=28, weight=1.0):
    """Filled outline of the f (SVG / VectorDrawable path data). weight > 1 thickens the pen for tiny sizes."""
    xf = _xf(s, cx, cy)
    segs = [tuple(xf(*p) for p in seg) for seg in _SEGMENTS]
    pts, tans = [], []
    for i, seg in enumerate(segs):
        for k in range(steps + 1):
            if i and k == 0:
                continue
            t = k / steps
            pts.append(_bez(seg, t))
            tans.append(_dbez(seg, t))
    n = len(pts)
    left, right = [], []
    for j, (p, d) in enumerate(zip(pts, tans)):
        length = math.hypot(*d) or 1.0
        nx, ny = -d[1] / length, d[0] / length
        w = width(j / (n - 1)) * s * weight / 2
        left.append((p[0] + nx * w, p[1] + ny * w))
        right.append((p[0] - nx * w, p[1] - ny * w))
    r0, r1 = width(0) * s * weight / 2, width(1) * s * weight / 2
    out = "M" + _fmt(left[0]) + "L" + " ".join(_fmt(q) for q in left[1:])
    out += f"A{r1:.2f},{r1:.2f} 0 0 0 {_fmt(right[-1])}"
    out += "L" + " ".join(_fmt(q) for q in reversed(right[:-1]))
    out += f"A{r0:.2f},{r0:.2f} 0 0 0 {_fmt(left[0])}Z"
    return out


def width(t):
    """Pen pressure along the stroke: thin at both hooks, full through the stem."""
    t = min(1.0, max(0.0, t))
    return _THIN + (_THICK - _THIN) * math.sin(math.pi * t) ** 0.8


def bar_path(s=FULL, cx=54.0, cy=54.0):
    xf = _xf(s, cx, cy)
    b = _BAR
    pts = [xf(b["x0"] + b["slant"], b["y"]), xf(b["x1"] + b["slant"], b["y"]),
           xf(b["x1"] - b["slant"], b["y"] + b["h"]), xf(b["x0"] - b["slant"], b["y"] + b["h"])]
    return "M" + " L".join(_fmt(p) for p in pts) + "Z"


def extent(s=ADAPTIVE):
    """Largest distance of the mark from the grid centre (must stay <= 33 for the adaptive safe zone)."""
    import re
    body = re.sub(r"A[\d.]+,[\d.]+ 0 0 0", " ", f_path(s) + bar_path(s))
    nums = [float(v) for v in re.findall(r"-?\d+\.\d+", body)]
    pts = list(zip(nums[0::2], nums[1::2]))
    return max(math.hypot(x - 54, y - 54) for x, y in pts) + width(1) * s / 2


def mark_svg(s=FULL, ink=INK_BLUE, marker=MARKER, weight=1.0):
    return f'<path d="{bar_path(s)}" fill="{marker}"/><path d="{f_path(s, weight=weight)}" fill="{ink}"/>'


def tile_svg(px=None, s=FULL, radius=0.0, bg=PAPER, ink=INK_BLUE, marker=MARKER, view="0 0 108 108", weight=1.0):
    """Square tile with the mark. radius is a fraction of the side (0 = full bleed)."""
    size = f' width="{px}" height="{px}"' if px else ""
    vx, vy, vw, vh = (float(v) for v in view.split())
    r = radius * vw
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view}"{size}>'
            f'<rect x="{vx:g}" y="{vy:g}" width="{vw:g}" height="{vh:g}" rx="{r:.2f}" fill="{bg}"/>'
            f'{mark_svg(s, ink, marker, weight)}</svg>')


def mono_svg(px=None, s=FULL, color=INK, view="0 0 108 108"):
    size = f' width="{px}" height="{px}"' if px else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view}"{size}>'
            f'<path d="{bar_path(s)}" fill="{color}"/><path d="{f_path(s)}" fill="{color}"/></svg>')
