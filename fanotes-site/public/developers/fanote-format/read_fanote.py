#!/usr/bin/env python3
"""read_fanote.py: list the sheets of a .fanote and draw their strokes as SVG. Python 3.8+, no dependencies.
Usage: python3 read_fanote.py note.fanote [out-prefix]
A sketch for files you trust: zipfile checks CRCs, but a real reader also caps sizes and checks names (see the page)."""
import json, re, struct, sys, zipfile
from decimal import ROUND_HALF_UP, Decimal

HEADER = re.compile(r'(?:^|\n)<!--\s*fanotes-famd:v[12]\s+chars=(\d+)[^\n]*-->\r?\n')
B85 = "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"

def parse_famd(text):  # Markdown, the last famd header line, then `chars` UTF-16 code units of JSON
    headers = list(HEADER.finditer(text))
    if not headers:
        return text, None
    start, units = len(text[:headers[-1].end()].encode('utf-16-le')), text.encode('utf-16-le')
    return text[:headers[-1].start()].rstrip(), json.loads(units[start:start + 2 * int(headers[-1].group(1))].decode('utf-16-le'))

def stroke_points(stroke):  # v1: JSON points; v2: famdPts, base-85 of 36-byte points (u16 x, u16 y, f64 pressure ...)
    packed = stroke.get('famdPts')
    if not isinstance(packed, str):
        return stroke.get('points', [])
    raw = b''.join(struct.pack('>I', sum(B85.index(c) * 85 ** (4 - k) for k, c in enumerate(packed[i:i + 5]))) for i in range(0, len(packed), 5))
    points = [dict(zip(('x', 'y', 'pressure'), struct.unpack_from('<HHd', raw, at))) for at in range(0, len(raw), 36)]
    return [{'x': p['x'] / 65535, 'y': p['y'] / 65535, **({'pressure': p['pressure']} if p['pressure'] == p['pressure'] else {})} for p in points]

def num(value):  # the same digits as JavaScript toFixed(2), trailing zeros dropped
    text = str(Decimal(value).quantize(Decimal('0.01'), ROUND_HALF_UP))
    return text.rstrip('0').rstrip('.')

def folded(sections):
    return sum(len(s['hidden']['strokes']) + folded(s['hidden'].get('sections')) for s in sections or [] if s.get('hidden'))

def sheet_svg(sheet):  # sheet px; width from the app's pressure formula at the mean pressure
    width, height, lines = sheet['width'], sheet['height'], []
    for stroke in sheet['strokes']:
        points, total = stroke_points(stroke), 0.0
        for p in points:
            total += p.get('pressure', 0.5)
        base, pressure = stroke.get('baseWidth', 4), total / max(1, len(points))
        w = base if stroke.get('pressureEnabled') is False else base * (0.4 + max(0.08, pressure) * 1.12)
        color = stroke['color'] if re.fullmatch(r'#[0-9a-fA-F]{6}', stroke.get('color') or '') else '#20222b'
        opacity = stroke.get('opacity', 1) * (0.32 if stroke.get('brush') == 'highlighter' else 1) if stroke.get('purpose') == 'art' else 1
        xy = ' '.join(f"{num(p['x'] * width)},{num(p['y'] * height)}" for p in points)
        lines.append(f'  <polyline points="{xy}" fill="none" stroke="{color}" stroke-opacity="{num(opacity)}" stroke-width="{num(w)}" stroke-linecap="round" stroke-linejoin="round"/>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">\n'
            '  <rect width="100%" height="100%" fill="#ffffff"/>\n' + '\n'.join(lines) + '\n</svg>\n')

def read_fanote(path):  # the page in note.famd, plus one sheet per blank side page (PDF notes)
    sheets = []
    with zipfile.ZipFile(path) as archive:
        for name in [entry for entry in ('note.famd', 'side-pages.famd') if entry in archive.namelist()]:
            ink = (parse_famd(archive.read(name).decode('utf-8'))[1] or {}).get('ink')
            docs = [dict(side['ink'], label=f"{name} page {side['page']}") for side in ink['ink']] if ink and ink.get('kind') == 'fanotes-pdf-side-pages' else [dict(ink, label=name)] if ink else []
            sheets += [{'label': d['label'], 'width': d.get('sourceWidth', 900), 'height': d.get('sourceHeight', 1273), 'strokes': d.get('strokes', []), 'folded': folded(d.get('sections'))} for d in docs]
        return json.loads(archive.read('manifest.json')), sheets

if __name__ == '__main__':
    path = sys.argv[1]
    prefix = sys.argv[2] if len(sys.argv) > 2 else re.sub(r'\.fanote$', '', path, flags=re.I)
    manifest, sheets = read_fanote(path)
    print(f'kind {manifest["kind"]}, "{manifest["title"]}", {len(sheets)} sheet(s)')
    for index, sheet in enumerate(sheets, 1):
        print(f"{sheet['label']}: {sheet['width']} x {sheet['height']} sheet px, {len(sheet['strokes'])} strokes, {sheet['folded']} folded in collapsed sections")
        with open(f'{prefix}-{index}.svg', 'w', encoding='utf-8') as out:
            out.write(sheet_svg(sheet))
