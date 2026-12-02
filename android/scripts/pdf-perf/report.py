#!/usr/bin/env python3
"""Summarises a bench.sh run: one JSON line per PDF plus a Markdown table. With --check LIMITS it exits 1 when a
metric is worse than its limit (limits.json: {"<pdf>": {"<metric>": max}}).

Metrics per PDF:
  open_ms        bindApplication (cold start) to the first page-sized texture upload (the first page on screen)
  scroll_p50/p90/p99_ms, scroll_over16_pct, scroll_frames   dumpsys gfxinfo of the steady scroll
  scroll_gcs     GC slices of the app during the scroll (atrace dalvik), without the explicit GCs of the meminfo samples
  scroll_ui_*    UI thread work per frame (Choreographer#doFrame minus postAndWait), p50/p90/p99 and share over 8 ms
  scroll_rt_*    render thread work per frame (DrawFrames / Drawing minus eglSwapBuffers)
  peak_pss_mb, peak_java_mb, peak_native_mb, peak_graphics_mb   max of dumpsys meminfo samples while scrolling
  pinch_p50/p90/p99_ms, pinch_over16_pct   dumpsys gfxinfo of the pinch zoom
"""
import json, os, re, sys

LINE = re.compile(r"\s(\d+\.\d+): tracing_mark_write: B\|(\d+)\|(.*)$")
UPLOAD = re.compile(r"Texture upload\(\d+\) (\d+)x(\d+)")


def slices(path):
    if not os.path.exists(path):
        return []
    out = []
    with open(path, errors="replace") as f:
        for line in f:
            m = LINE.search(line)
            if m:
                out.append((float(m.group(1)), int(m.group(2)), m.group(3).strip()))
    return out


def open_ms(path):
    events = slices(path)
    start = next(((t, pid) for t, pid, name in events if name == "bindApplication"), None)
    if not start:
        return None
    t0, pid = start
    for t, p, name in events:
        if p != pid or t < t0:
            continue
        # The current build marks its first drawn PDF page; older builds (the baseline) show it as the page's
        # texture upload.
        if name == "fanotes:pdf-first-page":
            return round((t - t0) * 1000)
        m = UPLOAD.match(name)
        if m and int(m.group(1)) >= 600 and int(m.group(2)) >= int(m.group(1)):
            return round((t - t0) * 1000)
    return None


def intervals(path, pid):
    """(thread, name, start, end, children) for every closed slice of [pid], from a text atrace."""
    stacks, out = {}, []
    pat = re.compile(r"^\s*(.+?)-(\d+)\s+\(\s*(\d+)\).*?\s(\d+\.\d+): tracing_mark_write: ([BE])\|?(\d+)?\|?(.*)$")
    if not os.path.exists(path):
        return out
    for line in open(path, errors="replace"):
        m = pat.match(line)
        if not m or int(m.group(3)) != pid:
            continue
        thread, tid, ts, kind, name = m.group(1), m.group(2), float(m.group(4)), m.group(5), m.group(7).strip()
        stack = stacks.setdefault(tid, [])
        if kind == "B":
            stack.append([thread, name, ts, None, []])
        elif stack:
            item = stack.pop()
            item[3] = ts
            out.append(item)
            if stack:
                stack[-1][4].append(item)
    return out


def pct(values, p):
    if not values:
        return None
    values = sorted(values)
    return round(values[min(len(values) - 1, int(len(values) * p / 100.0))], 1)


def app_work(path, pid):
    """Per-frame work of the app itself: UI thread doFrame minus its wait for the render thread, and the render
    thread's frame minus eglSwapBuffers (the emulator's software GPU)."""
    ui, rt = [], []
    for thread, name, t0, t1, children in intervals(path, pid):
        def nested(label):
            total = 0.0
            todo = list(children)
            while todo:
                c = todo.pop()
                if c[1].startswith(label):
                    total += c[3] - c[2]
                else:
                    todo.extend(c[4])
            return total
        if name.startswith("Choreographer#doFrame") and not name.startswith("Choreographer#doFrame -"):
            ui.append((t1 - t0 - nested("postAndWait")) * 1000)
        elif name.startswith("DrawFrames") or (thread == "RenderThread" and name.startswith("Drawing ")):
            rt.append((t1 - t0 - nested("eglSwapBuffers")) * 1000)
    out = {}
    for key, values in (("ui", ui), ("rt", rt)):
        for p in (50, 90, 99):
            out["%s_p%d_ms" % (key, p)] = pct(values, p)
        out["%s_over8_pct" % key] = round(100.0 * sum(1 for v in values if v > 8.0) / len(values), 1) if values else None
    return out


def gcs(path, pid):
    # "Explicit" GCs come from the dumpsys meminfo samples of this benchmark, not from the app.
    return sum(1 for _, p, name in slices(path) if p == pid and name.endswith(" GC") and not name.startswith("Explicit"))


def gfx(path):
    if not os.path.exists(path):
        return {}
    text = open(path, errors="replace").read()
    out = {}
    for key, pct in (("p50", "50th"), ("p90", "90th"), ("p95", "95th"), ("p99", "99th")):
        m = re.search(r"^%s percentile: (\d+)ms" % pct, text, re.M)
        if m:
            out[key + "_ms"] = int(m.group(1))
    m = re.search(r"^Total frames rendered: (\d+)", text, re.M)
    total = int(m.group(1)) if m else 0
    out["frames"] = total
    m = re.search(r"^HISTOGRAM: (.*)$", text, re.M)
    if m and total:
        over = sum(int(v) for k, v in re.findall(r"(\d+)ms=(\d+)", m.group(1)) if int(k) > 16)
        out["over16_pct"] = round(100.0 * over / total, 1)
    return out


def meminfo(path):
    peaks = {}
    if not os.path.exists(path):
        return peaks
    for line in open(path, errors="replace"):
        for key, label in (("pss", r"TOTAL PSS:\s+(\d+)"), ("java", r"Java Heap:\s+(\d+)"),
                           ("native", r"Native Heap:\s+(\d+)"), ("graphics", r"Graphics:\s+(\d+)")):
            m = re.search(label, line)
            if m:
                peaks[key] = max(peaks.get(key, 0), int(m.group(1)))
    return {"peak_%s_mb" % k: round(v / 1024.0, 1) for k, v in peaks.items()}


def main():
    out = sys.argv[1]
    limits = None
    if "--check" in sys.argv:
        limits = json.load(open(sys.argv[sys.argv.index("--check") + 1]))
    rows = {}
    for note in ("text-200", "scan-200", "ink-30"):
        d = os.path.join(out, note)
        if not os.path.isdir(d):
            continue
        pid = int(open(os.path.join(d, "pid")).read().strip() or 0) if os.path.exists(os.path.join(d, "pid")) else 0
        row = {"open_ms": open_ms(os.path.join(d, "open.atrace"))}
        for k, v in gfx(os.path.join(d, "scroll.gfxinfo")).items():
            row["scroll_" + k] = v
        row["scroll_gcs"] = gcs(os.path.join(d, "scroll.atrace"), pid)
        for k, v in app_work(os.path.join(d, "scroll.atrace"), pid).items():
            row["scroll_" + k] = v
        row.update(meminfo(os.path.join(d, "meminfo.txt")))
        for k, v in gfx(os.path.join(d, "pinch.gfxinfo")).items():
            row["pinch_" + k] = v
        rows[note] = row
    json.dump(rows, open(os.path.join(out, "results.json"), "w"), indent=1)
    keys = ["open_ms", "scroll_p50_ms", "scroll_p90_ms", "scroll_p99_ms", "scroll_over16_pct", "scroll_frames", "scroll_gcs",
            "scroll_ui_p50_ms", "scroll_ui_p90_ms", "scroll_ui_p99_ms", "scroll_ui_over8_pct",
            "scroll_rt_p50_ms", "scroll_rt_p90_ms", "scroll_rt_p99_ms", "scroll_rt_over8_pct",
            "peak_pss_mb", "peak_java_mb", "peak_native_mb", "peak_graphics_mb", "pinch_p50_ms", "pinch_p90_ms", "pinch_p99_ms", "pinch_over16_pct"]
    print("| metric | " + " | ".join(rows) + " |")
    print("|---|" + "---|" * len(rows))
    for k in keys:
        print("| %s | %s |" % (k, " | ".join(str(rows[n].get(k, "")) for n in rows)))
    failed = []
    if limits:
        for note, metrics in limits.items():
            for k, limit in metrics.items():
                value = rows.get(note, {}).get(k)
                if value is None or value > limit:
                    failed.append("%s %s = %s (limit %s)" % (note, k, value, limit))
    for f in failed:
        print("REGRESSION:", f)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
