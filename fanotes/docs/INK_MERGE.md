# Ink drawn on two devices

How one note is made of two when both devices drew on it before either had the other's version. The desktop
(`src/lib/sync/firstInk.ts`, `grownPage.ts`, `autoMerge.ts`) and the tablet follow the same rule and read the same cases
(`scripts/fixtures/first-ink-cases.json`, `grown-page-cases.json`). Whenever a step is not certain, both notes are kept
(the conflict copy): no stroke is lost, none comes back, none is there twice.

Points are fractions of the page. A page that grew has moved every one of them, so the versions are put on one page first.

**One page.** For each axis: origin = the larger origin of L and R; size = that origin + the larger of (size - own origin).
A side on another page is converted as the apps do it when a page grows: new = (old x own size + (common origin - own
origin)) / common size. A side that is on the common page already keeps its points as they are.

## The first ink on both devices

The common version has no ink, both sides have.

1. The link (`fanotes-ink:<id>`) of the remote version wins; the text is merged as always.
2. The ink is merged on the common page against that page without strokes. `title`, `paperStyle` and `createdAt`: the
   merging device's value.
3. Refused: no common version; one stroke id for two strokes; two pages that differ while a side has text boxes, note
   links, annotations, sections, a PDF layout or strokes this version cannot read; different sections on both sides.
4. The merged ink also goes into the drawing record of the remote link, when that is on this device.

## The page had ink, it grew, and both drew

The common version B has ink, both sides changed the drawing, and the three do not stand on the same page.

1. **Whose stroke.** The hand of a stroke is its `id`; without one, its `textureSeed` with the list of its points' times.
2. **Old strokes.** A stroke of B is found on a side when a stroke there has the same hand, the same fields, pressure, times
   and tilt, and every point lies on the same place of the paper: within 0.75 px plus (size on B + size there) / 65535 on
   each axis (what the files round, also after many saves).
   - It fits more than one, or two strokes of B fit the same one: refused.
   - It fits none, but a stroke of that hand is left there that no stroke of B took: it was moved, recoloured or
     reshaped. Refused.
   - It fits none and no such stroke is left: that side erased it.
3. **Erased on both sides**, both sides have new strokes, and each side has a new stroke sharing a moment with it (pieces
   the eraser left), or it has no times of its own (no times, or they start below 1): refused.
4. **New strokes** are what no stroke of B took. New strokes of L are looked up among those of R as in 2 (a note written
   live together brings the same stroke on two ways): found, it counts once; the same hand elsewhere: refused.
5. **Result** on the common page: L's strokes in L's order without those R erased, then R's new ones. An old stroke is
   spelled as R has it.
6. Refused when L and R stand on different pages and one of the three has text boxes, note links, annotations, sections or
   a PDF layout; also when their origins differ and the note has pictures or worksheets.
7. The undo steps of a side that was converted are not kept. The merged ink also goes into the drawing record.

A note that only one side drew on is not touched by this: that side's page is taken whole.
