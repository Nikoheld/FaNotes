# Generates android/core/src/test/resources/ink-frames/golden.json from the desktop's measured PDF sheet rules.
# Independent of the Kotlin/TS code under test. Synthetic data only.
import json, sys
TOP, BOTTOM, GAP, BORDER, COLUMN = 18.0, 36.0, 16.0, 1.0, 820.0

def frame_aspect(page, legacy):
    w, h, turn = page
    if turn % 180 != 0 and not legacy:
        return w / h
    return h / w

def desktop_boxes(sw, aspects, column=COLUMN, top=TOP, gap=GAP, border=BORDER):
    left = max((sw - column) / 2, 0)
    boxes, y = [], top
    for r in aspects:
        h = column * max(r, 0.1)
        boxes.append(dict(left=left + border, top=y + border, width=column - 2 * border, height=h - 2 * border))
        y += h + gap
    return boxes

def desktop_height(aspects, column=COLUMN, extra=0.0):
    return TOP + sum(column * max(r, 0.1) for r in aspects) + GAP * (len(aspects) - 1) + BOTTOM + extra

def tablet_boxes(aspects):
    boxes, y = [], 0.0
    for i, r in enumerate(aspects[:40]):
        h = 900 * max(r, 0.1)
        boxes.append(dict(left=0.0, top=y, width=900.0, height=h))
        y += h + (GAP if i < min(len(aspects), 40) - 1 else 0)
    return boxes, y

def points(boxes, sw, sh, spots):
    out = []
    for page, u, v in spots:
        b = boxes[page]
        out.append(dict(x=(b['left'] + u * b['width']) / sw, y=(b['top'] + v * b['height']) / sh, page=page, u=u, v=v))
    return out

A4 = [595.0, 842.0, 0]
LETTER = [612.0, 792.0, 0]
cases = []

def pdf_case(cid, pages, sw, sh=None, pdf_frame=None, holds=True, pin=None, legacy=None, spots=(), note=''):
    if legacy is None:
        legacy = pdf_frame == 1 or (pdf_frame is None and holds)
    aspects = [frame_aspect(p, legacy) for p in pages]
    column = pin['column'] if pin else COLUMN
    if sh is None:
        sh = desktop_height(aspects, column)
    boxes = desktop_boxes(sw, aspects, column, **({k: pin[k] for k in ('top', 'gap', 'border') if k in pin} if pin else {}))
    ink = dict(sourceWidth=sw, sourceHeight=sh)
    if pin: ink['pdfLayout'] = pin
    cases.append(dict(id=cid, kind='pdf', note=note, pages=pages, pdfFrame=pdf_frame, holdsContent=holds, ink=ink,
                      expect=dict(frame='legacy' if legacy else 'page', layout='desktop', column=column, boxes=boxes,
                                  points=points(boxes, sw, sh, spots))))

pdf_case('pdf-1-page', [A4], 1114.0, spots=[(0, 0.05, 0.05), (0, 0.5, 0.5), (0, 0.95, 0.95)], note='one A4 page, desktop window 1400')
pdf_case('pdf-3-pages-wide', [A4, A4, LETTER], 1614.0, spots=[(0, 0.05, 0.05), (1, 0.95, 0.95), (2, 0.05, 0.05)], note='desktop window 1900')
pdf_case('pdf-60-pages', [A4] * 60, 972.0, spots=[(0, 0.1, 0.1), (39, 0.5, 0.5), (40, 0.25, 0.75), (59, 0.9, 0.9)], note='longer than the old 40-page tablet cap')
pdf_case('pdf-3-pages-pinned-700', [A4, A4, LETTER], 1200.0, sh=desktop_height([842/595, 842/595, 792/612], 700, extra=432.0),
         pin=dict(column=700.0, top=18.0, gap=16.0, border=1.0), spots=[(0, 0.2, 0.2), (2, 0.8, 0.8)], note='write room below the pages: only the pin gives the column back')
# Exactly what the desktop board writes (fanotes/src/lib/pdfInkSheet.ts pdfSheetLayoutRecord): content width 560,
# a 1900 px window (sheet 1614 wide), a sheet taller than its pages (the height gives no column back).
pdf_case('pdf-desktop-written-560-wide', [A4, A4, LETTER], 1614.0, sh=3915.0,
         pin=dict(column=560.0, top=18.0, gap=16.0, border=1.0), spots=[(0, 0.3, 0.2), (1, 0.6, 0.55), (2, 0.95, 0.9)],
         note='desktop save: pdfLayout column 560 in a 1614 px sheet; points are on the page, not the sheet edge')
ROT = [595.0, 842.0, 90]
pdf_case('pdf-rotated-frame-1', [ROT, A4], 1114.0, pdf_frame=1, spots=[(0, 0.1, 0.2), (1, 0.5, 0.5)], note='legacy frame: the turned page is shown without its /Rotate')
pdf_case('pdf-rotated-frame-2', [ROT, A4], 1114.0, pdf_frame=2, spots=[(0, 0.1, 0.2), (1, 0.5, 0.5)], note='page frame: the turned page is shown as it prints')
pdf_case('pdf-rotated-no-marker-with-ink', [ROT, A4], 1114.0, pdf_frame=None, holds=True, spots=[(0, 0.3, 0.3)], note='no marker and ink: legacy, as the desktop decides')
pdf_case('pdf-rotated-no-marker-blank', [ROT, A4], 1114.0, pdf_frame=None, holds=False, spots=[(0, 0.3, 0.3)], note='no marker, nothing placed: page frame')

# The old tablet frame: 900 wide from the top-left, sheet as tall as the 900-wide stack (rotated sizes as PdfRenderer measures them).
tablet_pages = [A4, A4, LETTER]
tb, stack = tablet_boxes([p[1] / p[0] for p in tablet_pages])
cases.append(dict(id='legacy-tablet-3-pages', kind='pdf', note='ink an older FaNotes tablet build wrote', pages=tablet_pages, pdfFrame=None, holdsContent=True,
                  ink=dict(sourceWidth=900.0, sourceHeight=stack),
                  expect=dict(frame='legacy', layout='legacy-tablet', column=900.0, boxes=tb,
                              points=points(tb, 900.0, stack, [(0, 0.05, 0.05), (1, 0.5, 0.5), (2, 0.95, 0.95)]))))
# Same sheet width, but a whole-pixel height the desktop writes: never read as the tablet frame.
pdf_case('desktop-900-wide-sheet', tablet_pages, 900.0, sh=round(desktop_height([p[1] / p[0] for p in tablet_pages])), spots=[(1, 0.5, 0.5)],
         note='desktop at a narrow window: 900 wide like the old tablet frame, but 54 px of padding')

# Text boxes. Markdown sheet: y is a fraction of the sheet it was written on (aspect = height/width then).
cases.append(dict(id='textbox-markdown-with-aspect', kind='textbox', note='desktop basis: y * aspect sheet widths from the top',
                  ink=dict(sourceWidth=900.0, sourceHeight=2000.0), frames=[],
                  field=dict(id='tf-a', page=1, x=0.1, y=0.3, width=0.32, fontSize=16, text='a', aspect=1.5),
                  expect=dict(xPx=90.0, yPx=0.3 * 1.5 * 900.0)))
cases.append(dict(id='textbox-markdown-without-aspect', kind='textbox', note='older files: y against the sheet as it is',
                  ink=dict(sourceWidth=900.0, sourceHeight=2000.0), frames=[],
                  field=dict(id='tf-b', page=1, x=0.1, y=0.3, width=0.32, fontSize=16, text='b'),
                  expect=dict(xPx=90.0, yPx=600.0)))
b = cases[0]['expect']['boxes'][0]
cases.append(dict(id='textbox-pdf-page', kind='textbox', note='PDF boxes are page fractions; the column is centred',
                  ink=cases[0]['ink'], frames=[dict(page=1, **b)],
                  field=dict(id='tf-c', page=1, x=0.25, y=0.5, width=0.32, fontSize=16, text='c'),
                  expect=dict(xPx=b['left'] + 0.25 * b['width'], yPx=b['top'] + 0.5 * b['height'])))
json.dump(dict(about='Shared ink frame fixture: where every client must show ink and text boxes. Generated by a script from the desktop sheet rules (18 px top, 16 px gaps, 36 px bottom, 1 px border, centred column). Synthetic.', cases=cases), sys.stdout, indent=1)
