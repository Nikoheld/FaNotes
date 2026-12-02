#!/usr/bin/env python3
"""Synthetic test PDFs for the Android PDF scroll profiling (no real user files).

text-200.pdf   200 Letter pages of dense text (Helvetica, ~55 lines each)
scan-200.pdf   200 pages, each one full-page grayscale JPEG "scan" (1275x1650, 150 dpi) with noise
ink-30.pdf     30 text pages (the famd with ink is generated separately)
"""
import io, os, random, sys, zlib
from PIL import Image, ImageDraw, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
W, H = 612, 792
WORDS = ("lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et "
         "dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea "
         "commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur").split()


def write_pdf(path, pages):
    """pages: list of (content_bytes, {name: image_obj_bytes}) ; builds xref by hand."""
    objs = []  # index+1 = object number

    def add(data):
        objs.append(data)
        return len(objs)

    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    pages_num = add(None)  # placeholder
    kids = []
    for content, images in pages:
        xobjs = {}
        for name, (w, h, jpeg) in images.items():
            n = add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 "
                    b"/Filter /DCTDecode /Length %d >>\nstream\n" % (w, h, len(jpeg)) + jpeg + b"\nendstream")
            xobjs[name] = n
        comp = zlib.compress(content)
        c = add(b"<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(comp) + comp + b"\nendstream")
        xo = b"".join(b"/%s %d 0 R " % (k.encode(), v) for k, v in xobjs.items())
        res = b"<< /Font << /F1 %d 0 R >> /XObject << %s>> >>" % (font, xo)
        p = add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %d %d] /Resources %s /Contents %d 0 R >>" % (pages_num, W, H, res, c))
        kids.append(p)
    objs[pages_num - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % k for k in kids), len(kids))
    catalog = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages_num)
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, data in enumerate(objs):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % (i + 1) + data + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, catalog, xref))
    with open(path, "wb") as f:
        f.write(out.getvalue())


def text_page(rng, number):
    lines = [b"BT /F1 16 Tf 56 740 Td (Synthetic chapter %d) Tj ET" % number]
    y = 712
    while y > 60:
        words = " ".join(rng.choice(WORDS) for _ in range(rng.randint(11, 15)))
        lines.append(b"BT /F1 10 Tf 56 %d Td (%s) Tj ET" % (y, words.encode()))
        y -= 12
    # a few vector rules and boxes like a real handout
    lines.append(b"0.4 w 56 50 m 556 50 l S 56 726 m 556 726 l S")
    lines.append(b"BT /F1 9 Tf 290 34 Td (%d) Tj ET" % number)
    return b"\n".join(lines)


def scan_image(rng, number):
    w, h = 1275, 1650
    img = Image.new("L", (w, h), 236)
    d = ImageDraw.Draw(img)
    y = 120
    while y < h - 120:
        x = 110
        while x < w - 140:
            ln = rng.randint(30, 140)
            d.rectangle([x, y, x + ln, y + 14], fill=rng.randint(20, 70))
            x += ln + rng.randint(14, 26)
        y += 34
    d.text((w // 2 - 20, h - 80), str(number), fill=30)
    noise = Image.effect_noise((w, h), 22)
    img = Image.blend(img, noise, 0.18).filter(ImageFilter.GaussianBlur(0.6))
    img = img.rotate(rng.uniform(-0.8, 0.8), fillcolor=236)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=72)
    return w, h, buf.getvalue()


def main():
    os.makedirs(OUT, exist_ok=True)
    rng = random.Random(7)
    write_pdf(os.path.join(OUT, "text-200.pdf"), [(text_page(rng, i + 1), {}) for i in range(200)])
    rng = random.Random(11)
    write_pdf(os.path.join(OUT, "ink-30.pdf"), [(text_page(rng, i + 1), {}) for i in range(30)])
    rng = random.Random(13)
    pages = []
    for i in range(200):
        img = scan_image(rng, i + 1)
        pages.append((b"q %d 0 0 %d 0 0 cm /Im0 Do Q" % (W, H), {"Im0": img}))
    write_pdf(os.path.join(OUT, "scan-200.pdf"), pages)


if __name__ == "__main__":
    main()
