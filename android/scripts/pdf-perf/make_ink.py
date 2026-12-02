#!/usr/bin/env python3
"""Ink-heavy FaNotes sidecar (famd v1) for pdfs/ink-30.pdf: handwriting-like pressure strokes on all 30 pages.

The sheet is the desktop PDF frame (pdfFrame 2): 1114 wide, the 820 px page column centred, 16 px gaps.
"""
import json, math, random, sys

out = sys.argv[1]
pages = int(sys.argv[2]) if len(sys.argv) > 2 else 30
per_page = int(sys.argv[3]) if len(sys.argv) > 3 else 160
W = 1114.0
col = 820.0
aspect = 792.0 / 612.0
ph = col * aspect
H = 18.0 + pages * ph + 16.0 * (pages - 1) + 36.0
left = (W - col) / 2
rng = random.Random(5)
colors = ["#202333", "#1f5fbf", "#c0392b", "#1e8449"]
strokes = []
t = 0.0
for p in range(pages):
    top = 18.0 + p * (ph + 16.0)
    for s in range(per_page):
        # a handwriting-ish wiggle along a line of the page
        row = s // 8
        x0 = left + 40 + (s % 8) * 92 + rng.uniform(-6, 6)
        y0 = top + 60 + row * 52 + rng.uniform(-5, 5)
        n = rng.randint(24, 44)
        pts = []
        for i in range(n):
            u = i / (n - 1)
            x = x0 + u * 78 + 6 * math.sin(u * 9 + s)
            y = y0 + 12 * math.sin(u * 7 + s * 0.7) + 4 * math.cos(u * 23)
            t += 4
            pts.append({"x": round(x / W, 6), "y": round(y / H, 7), "t": t, "pressure": round(0.35 + 0.5 * math.sin(u * 3.1), 3)})
        stroke = {"points": pts, "baseWidth": 3.5, "pressureEnabled": True, "color": rng.choice(colors)}
        if s % 23 == 0:
            stroke["brush"] = "pencil"
        strokes.append(stroke)
    # one highlighter band per page
    hy = top + 300
    pts = [{"x": round((left + 30 + i * 25) / W, 6), "y": round(hy / H, 7), "t": t + i, "pressure": 0.5} for i in range(30)]
    strokes.append({"points": pts, "baseWidth": 18, "pressureEnabled": False, "color": "#f7d84a", "brush": "highlighter", "opacity": 0.35})

now = "2026-12-01T10:00:00.000Z"
ink = {"schemaVersion": 1, "title": "ink-30", "paperStyle": "blank", "sourceWidth": W, "sourceHeight": H,
       "createdAt": now, "updatedAt": now, "strokes": strokes}
payload = {"schema": "fanotes-famd-v1", "updatedAt": now, "ink": ink, "worksheets": [], "paperStyle": "blank", "pdfFrame": 2}
text = json.dumps(payload, separators=(",", ":"))
with open(out, "w") as f:
    f.write("<!-- fanotes-famd:v1 chars=%d -->\n%s\n" % (len(text), text))
print(len(strokes), "strokes", sum(len(s["points"]) for s in strokes), "points", "sheet", W, H)
