"""PNG and ICO exports of the FaNotes mark, rendered with Chromium headless from mark.py / gen.py.

  android/app/src/main/res/mipmap-*/ic_launcher.png   legacy launcher fallbacks (48-192 px)
  fanotes/build/icon.png, icon.ico, icons/NxN.png      Electron: Linux PNG set, Windows ICO
  fanotes/public/icons/, favicon.ico                   web app (PWA manifest, apple-touch)
  fanotes-site/public/assets/                          website: favicon.ico, apple-touch, logo 512
  docs/brand/play/fanotes/                             Google Play icon and feature graphic
  docs/brand/applied.png                               the mark on every surface (review sheet)

Usage: python3 docs/brand/export.py [repo root]
"""
import pathlib
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import gen  # noqa: E402
import mark  # noqa: E402
from render import magick, quantize, shoot  # noqa: E402

REPO = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else pathlib.Path(__file__).parents[2]).resolve()
BRAND = REPO / "docs/brand"
PLAY = BRAND / "play/fanotes"
RES = REPO / "android/app/src/main/res"
FONTS = REPO / "fanotes-site/public/assets/fonts"
SERIF = FONTS / "newsreader-latin-wght.v5-3-0.woff2"
SANS = FONTS / "atkinson-hyperlegible-next-latin-wght.v5-3-0.woff2"
SMALL_SCALE = 1.06  # at 32 px and below the mark is drawn a little larger so the f keeps its stem


def small(px):
    """(scale, pen weight) for a pixel size: tiny icons get a larger, heavier f."""
    if px <= 24:
        return 1.15, 1.3
    if px <= 32:
        return SMALL_SCALE, 1.15
    return gen.DESKTOP_SCALE, 1.0


def rounded(px, pad=0.0):
    """Rounded tile with transparent corners; pad is the transparent margin as a fraction of px."""
    inner = px * (1 - 2 * pad)
    s, weight = small(inner)
    svg = mark.tile_svg(px=f"{inner:.2f}", s=s, radius=gen.RADIUS, view=gen.VIEW, weight=weight)
    return f'<div style="position:absolute;left:{px * pad:.2f}px;top:{px * pad:.2f}px">{svg}</div>'


def square(px, s=gen.DESKTOP_SCALE, view=gen.VIEW):
    return mark.tile_svg(px=px, s=s, view=view)


def _font(path):
    import base64
    return "data:font/woff2;base64," + base64.b64encode(path.read_bytes()).decode()


def page(body, w, h, bg="transparent"):
    return (f'<!doctype html><html><head><meta charset="utf-8"><style>'
            f'@font-face {{ font-family: BrandSerif; src: url("{_font(SERIF)}"); font-weight: 200 800; }}'
            f'@font-face {{ font-family: BrandSans; src: url("{_font(SANS)}"); font-weight: 200 800; }}'
            f'html, body {{ margin: 0; width: {w}px; height: {h}px; overflow: hidden; background: {bg}; position: relative; }}'
            f'svg {{ display: block; }}</style></head><body>{body}</body></html>')


def png(body, px, out, opaque=False, h=None):
    out.parent.mkdir(parents=True, exist_ok=True)
    h = h or px
    shoot(page(body, px, h, mark.PAPER if opaque else "transparent"), px, h, out, transparent=not opaque)
    if opaque:
        magick(out, "-background", mark.PAPER, "-alpha", "remove", "-alpha", "off", f"PNG24:{out}")
    else:
        magick(out, f"PNG32:{out}")
    print("wrote", out.relative_to(REPO))


def icon_png(px, out, pad=0.0):
    png(rounded(px, pad=pad), px, out)


def ico(sizes, out):
    with tempfile.TemporaryDirectory() as tmp:
        parts = []
        for px in sizes:
            part = pathlib.Path(tmp) / f"{px}.png"
            shoot(page(rounded(px), px, px), px, px, part, transparent=True)
            parts.append(part)
        magick(*parts, out)
    print("wrote", out.relative_to(REPO))


def main():
    # Android legacy launcher PNGs (only used below API 26; the app's minSdk is 29, so they are a
    # fallback for tools and stores that read the PNGs). Legacy icons carry their own shape.
    for folder, px in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        icon_png(px, RES / f"mipmap-{folder}/ic_launcher.png", pad=1 / 24)

    # Electron desktop.
    build = REPO / "fanotes/build"
    icon_png(512, build / "icon.png")
    for px in (16, 24, 32, 48, 64, 128, 256, 512):
        icon_png(px, build / f"icons/{px}x{px}.png")
    ico((256, 128, 64, 48, 40, 32, 24, 20, 16), build / "icon.ico")

    # Web app (PWA) and website.
    web = REPO / "fanotes/public"
    icon_png(192, web / "icons/fanotes-192.png")
    icon_png(512, web / "icons/fanotes-512.png")
    png(square(512, s=mark.ADAPTIVE, view="0 0 108 108"), 512, web / "icons/fanotes-maskable-512.png", opaque=True)
    png(square(180), 180, web / "icons/apple-touch-icon.png", opaque=True)
    ico((48, 32, 16), web / "favicon.ico")
    site = REPO / "fanotes-site/public/assets"
    png(square(180), 180, site / "apple-touch-icon.png", opaque=True)
    icon_png(512, site / "fanotes-logo-512.png")
    ico((48, 32, 16), site / "favicon.ico")

    # Google Play: 512 x 512 32-bit PNG, full bleed and opaque (Play applies mask and shadow).
    store = PLAY / "icon-512.png"
    png(square(512), 512, store, opaque=True)
    magick(store, "-alpha", "on", "-channel", "A", "-evaluate", "set", "100%", "+channel", f"PNG32:{store}")
    feature()
    applied()


def feature():
    """Play feature graphic: 1024 x 500, no alpha. Key content stays inside the centre."""
    w, h = 1024, 500
    body = f'''<style>
      body {{ background: {mark.PAPER}; color: {mark.INK}; font-family: BrandSans, sans-serif;
        background-image: radial-gradient(rgb(27 31 39 / .10) 1.4px, transparent 1.5px); background-size: 26px 26px; }}
      .tile {{ position: absolute; left: 104px; top: 138px; width: 224px; height: 224px; border-radius: 50px;
        box-shadow: 0 1px 2px rgb(27 31 39 / .08), 0 22px 44px -18px rgb(27 31 39 / .38); overflow: hidden; }}
      .copy {{ position: absolute; left: 380px; top: 128px; width: 560px; }}
      h1 {{ margin: 0; font-family: BrandSerif, Georgia, serif; font-weight: 600; font-size: 96px; letter-spacing: -1.5px; line-height: 1; }}
      p {{ margin: 22px 0 0; font-size: 34px; line-height: 1.25; color: #2E333C; }}
      mark {{ background: linear-gradient(transparent 52%, {mark.MARKER} 52%, {mark.MARKER} 92%, transparent 92%); color: inherit; padding: 0 4px; }}
      small {{ display: block; margin-top: 22px; font-size: 21px; color: #555B65; letter-spacing: .1px; }}
    </style>
    <div class="tile">{square(224)}</div>
    <div class="copy"><h1>FaNotes</h1><p>Mitschreiben, <mark>markieren</mark>, lernen.</p>
    <small>Markdown und Handschrift · PDFs annotieren · Hausaufgaben und Kalender</small></div>'''
    out = PLAY / "feature-graphic-1024x500.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    shoot(page(body, w, h, mark.PAPER), w, h, out)
    magick(out, "-background", mark.PAPER, "-alpha", "remove", "-alpha", "off", f"PNG24:{out}")
    print("wrote", out.relative_to(REPO))


def applied():
    """Review sheet: launcher masks, themed icons, splash, notification, desktop, favicon."""
    s = mark.ADAPTIVE
    fg = mark.mark_svg(s)
    mono = f'<path d="{mark.bar_path(s)}"/><path d="{mark.f_path(s)}"/>'

    def launcher(clip, px=120):
        return (f'<svg viewBox="18 18 72 72" width="{px}" height="{px}"><defs><clipPath id="c{clip[:3]}{px}">{clip}</clipPath></defs>'
                f'<g clip-path="url(#c{clip[:3]}{px})"><rect width="108" height="108" fill="{mark.PAPER}"/>{fg}</g></svg>')

    def themed(bg, fgc, px=120):
        return (f'<svg viewBox="18 18 72 72" width="{px}" height="{px}"><circle cx="54" cy="54" r="36" fill="{bg}"/>'
                f'<g fill="{fgc}">{mono}</g></svg>')

    circle = '<circle cx="54" cy="54" r="36"/>'
    squircle = '<path d="M54,18 C84,18 90,24 90,54 C90,84 84,90 54,90 C24,90 18,84 18,54 C18,24 24,18 54,18Z"/>'
    rrect = '<rect x="18" y="18" width="72" height="72" rx="16"/>'
    splash = lambda bg, ibg: (f'<div style="width:150px;height:266px;border-radius:18px;background:{bg};display:grid;place-items:center">'
                              f'<svg viewBox="0 0 108 108" width="120" height="120"><circle cx="54" cy="54" r="40" fill="{ibg}"/>{fg}</svg></div>')
    stat = mark.mono_svg(px=22, s=1.34, color="#FFFFFF", view="0 0 108 108")
    cells = [
        ("Circle", launcher(circle)), ("Squircle", launcher(squircle)), ("Rounded", launcher(rrect)),
        ("Themed light", themed("#D7E5F0", "#1F4E79")), ("Themed dark", themed("#1F2A33", "#A9CBEA")),
        ("Splash light", splash(mark.PAPER, "transparent")), ("Splash dark", splash(mark.NIGHT, mark.PAPER)),
        ("Notification", f'<div style="background:#1F1F1F;border-radius:12px;padding:12px 16px;display:flex;gap:10px;align-items:center;color:#fff;font:15px BrandSans">{stat}FaNotes · Sync</div>'),
        ("Desktop 256 · 48 · 32 · 16", '<div style="display:flex;gap:14px;align-items:center">' + "".join(mark.tile_svg(px=p, s=small(p)[0], weight=small(p)[1], radius=gen.RADIUS, view=gen.VIEW) for p in (128, 48, 32, 16)) + "</div>"),
        ("Browser tab", f'<div style="display:flex;gap:8px;align-items:center;background:#DEE1E6;border-radius:10px 10px 0 0;padding:10px 14px;font:14px BrandSans;color:#202124">'
                        f'{mark.tile_svg(px=16, s=small(16)[0], weight=small(16)[1], radius=gen.RADIUS, view=gen.VIEW)}FaNotes – Notizen</div>'
                        f'<div style="display:flex;gap:8px;align-items:center;background:#35363A;border-radius:10px 10px 0 0;padding:10px 14px;margin-top:8px;font:14px BrandSans;color:#E8EAED">'
                        f'{mark.tile_svg(px=16, s=small(16)[0], weight=small(16)[1], radius=gen.RADIUS, view=gen.VIEW)}FaNotes – Notizen</div>'),
    ]
    body = ('<style>body{background:#ECEAE4;font-family:BrandSans,sans-serif;color:#1B1F27}.g{display:flex;flex-wrap:wrap;gap:22px;padding:22px}'
            '.c{display:flex;flex-direction:column;gap:8px;align-items:flex-start}.c b{font-size:14px;font-weight:600;color:#4A505B}</style><div class="g">'
            + "".join(f'<div class="c"><b>{t}</b>{c}</div>' for t, c in cells) + "</div>")
    out = BRAND / "applied.png"
    shoot(page(body, 1180, 640, "#ECEAE4"), 1180, 640, out)
    quantize(out, 128)
    print("wrote", out.relative_to(REPO))


if __name__ == "__main__":
    main()
