"""Concept round for the FaNotes mark: four directions side by side at 512, 48, 24 and 16 px,
on light and dark grounds, plus the one-colour (themed icon / favicon) version.

Writes docs/brand/concept-*.png (one sheet per concept) and docs/brand/concepts.png (overview with
the previous icon and the Kanti+ sibling for reference). Needs Chromium and ImageMagick.

Usage: python3 docs/brand/concepts.py [repo root]
"""
import base64
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import mark  # noqa: E402
from render import shoot, quantize  # noqa: E402

REPO = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parents[2]).resolve()
OUT = REPO / "docs/brand"
FONT = REPO / "fanotes-site/public/assets/fonts/atkinson-hyperlegible-next-latin-wght.v5-3-0.woff2"
PAPER, INK, BLUE, MARKER = mark.PAPER, mark.INK, mark.INK_BLUE, mark.MARKER

NIB = "M54,86 L37.5,59 C35.5,55.5 35.5,51.5 37.5,48 L43,30 H65 L70.5,48 C72.5,51.5 72.5,55.5 70.5,59 Z"
CONCEPTS = [
    ("a-register", "A · Register", "An F built from a page spine and two subject tabs.", INK,
     f'<rect x="31" y="27" width="22" height="54" rx="5" fill="{PAPER}"/><rect x="45" y="27" width="34" height="13" rx="5" fill="{MARKER}"/>'
     '<rect x="45" y="47" width="26" height="12" rx="5" fill="#8EC4E0"/>',
     '<rect x="31" y="27" width="22" height="54" rx="5"/><rect x="45" y="27" width="34" height="13" rx="5"/><rect x="45" y="47" width="26" height="12" rx="5"/>'),
    ("b-nib", "B · Nib", "A fountain-pen nib with a highlighter cap.", "#1F6A92",
     f'<path d="{NIB}" fill="{PAPER}"/><path d="M54,56 V84" stroke="#1F6A92" stroke-width="3.2" stroke-linecap="round"/>'
     f'<circle cx="54" cy="54" r="4.6" fill="#1F6A92"/><rect x="43" y="30" width="22" height="7" fill="{MARKER}"/>',
     f'<path fill-rule="evenodd" d="{NIB} M54,49.4 a4.6,4.6 0 1 0 0.01,0 Z"/>'),
    ("c-ink-f", "C · Ink f (chosen)", "A handwritten f; its crossbar is a highlighter stroke.", PAPER,
     mark.mark_svg(mark.ADAPTIVE), f'<path d="{mark.bar_path(mark.ADAPTIVE)}"/><path d="{mark.f_path(mark.ADAPTIVE)}"/>'),
    ("d-spread", "D · Spread", "A PDF page with its blank side page for handwriting.", "#2A6F97",
     f'<rect x="25" y="31" width="28" height="46" rx="4" fill="#DCE8EF"/><rect x="55" y="31" width="28" height="46" rx="4" fill="{PAPER}"/>'
     '<path d="M31,41 H47 M31,49 H47 M31,57 H42" stroke="#7FA3B8" stroke-width="3.6" stroke-linecap="round"/>'
     f'<path d="M60,63 C63,52 66,52 67.5,60 C69,68 72,66 74,58 C75,54 77,53 78,56" fill="none" stroke="{INK}" stroke-width="3.6" stroke-linecap="round"/>',
     '<rect x="25" y="31" width="28" height="46" rx="4"/><rect x="55" y="31" width="28" height="46" rx="4"/>'),
]


def icon(bg, body, px, radius=0.22, view="18 18 72 72"):
    """The visible 72-unit square of the adaptive canvas, with launcher-like rounding."""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view}" width="{px}" height="{px}">'
            f'<rect x="18" y="18" width="72" height="72" rx="{72 * radius:.1f}" fill="{bg}"/>{body}</svg>')


def mono(body, px, color, ground=None, circle=False):
    shape = f'<circle cx="54" cy="54" r="36" fill="{ground}"/>' if circle else ""
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="{px}" height="{px}">{shape}'
            f'<g fill="{color}">{body}</g></svg>')


CSS = (f'@font-face {{ font-family: A; src: url("data:font/woff2;base64,{base64.b64encode(FONT.read_bytes()).decode()}"); font-weight: 200 800; }}'
       'html, body { margin: 0; background: #ECEAE4; font-family: A, sans-serif; color: #1B1F27; }'
       '.row { display: flex; align-items: center; gap: 22px; padding: 22px 26px; }'
       '.big { width: 512px; height: 512px; flex: none; }'
       '.col { display: flex; flex-direction: column; gap: 14px; }'
       '.g { display: flex; gap: 16px; align-items: center; padding: 16px 18px; border-radius: 10px; }'
       '.l { background: #FFFFFF; } .d { background: #202124; }'
       'h2 { margin: 0 0 2px; font-size: 26px; font-weight: 700; } p { margin: 0; font-size: 17px; color: #4A505B; max-width: 420px; }'
       'small { display: block; font-size: 13px; color: #6A707A; margin-bottom: -6px; }')


def concept_row(key, title, blurb, bg, body, mono_body):
    sizes = "".join(icon(bg, body, s) for s in (48, 24, 16))
    return (f'<div class="row"><div class="big">{icon(bg, body, 512)}</div><div class="col">'
            f'<h2>{title}</h2><p>{blurb}</p>'
            f'<small>48 · 24 · 16 px on light and dark</small><div class="g l">{sizes}</div><div class="g d">{sizes}</div>'
            f'<small>Monochrome: themed icon (light, dark) and favicon 32 · 16 px</small>'
            f'<div class="g l">{mono(mono_body, 72, "#1F4E79", "#D7E5F0", True)}{mono(mono_body, 72, "#FFFFFF", "#1B1F24", True)}'
            f'{mono(mono_body, 32, INK)}{mono(mono_body, 16, INK)}</div>'
            f'<div class="g d">{mono(mono_body, 32, "#FFFFFF")}{mono(mono_body, 16, "#FFFFFF")}</div></div></div>')


def main():
    for key, title, blurb, bg, body, mono_body in CONCEPTS:
        html = f'<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body>{concept_row(key, title, blurb, bg, body, mono_body)}</body></html>'
        out = OUT / f"concept-{key}.png"
        shoot(html, 1120, 556, out)
        quantize(out, 96)
    # Overview: previous icon, the four concepts and the Kanti+ sibling at 128 / 48 / 24 / 16 px.
    old_svg = (OUT / "previous-icon.svg").read_text()  # the icon this mark replaces, kept for reference
    kanti = (REPO / "android/companion/docs/brand/kanti.svg").read_text()
    cells = []
    cells.append(("Previous FaNotes", [old_svg.replace("<svg ", f'<svg width="{s}" height="{s}" ', 1) for s in (128, 48, 24, 16)]))
    for key, title, _, bg, body, _ in CONCEPTS:
        cells.append((title, [icon(bg, body, s) for s in (128, 48, 24, 16)]))
    cells.append(("Kanti+ (sibling, unchanged)", [kanti.replace('width="108" height="108"', f'width="{s}" height="{s}" style="border-radius:{s * .22:.0f}px"', 1) for s in (128, 48, 24, 16)]))
    rows = "".join(f'<div class="row" style="padding:10px 26px"><div style="width:240px;font-size:19px;font-weight:650">{t}</div>'
                   f'<div class="g l">{"".join(v)}</div><div class="g d">{"".join(v)}</div></div>' for t, v in cells)
    html = f'<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body style="padding:10px 0">{rows}</body></html>'
    out = OUT / "concepts.png"
    shoot(html, 1050, 20 + len(cells) * 188, out)
    quantize(out, 128)


if __name__ == "__main__":
    main()
