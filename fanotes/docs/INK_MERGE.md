# Ink drawn on two devices

How one note is made of two when both devices drew on it before either had the other's version. The desktop
(`src/lib/sync/firstInk.ts`, `grownPage.ts`, `strokeForm.ts`, `autoMerge.ts`) and the tablet follow the same rule and read the same cases
(`scripts/fixtures/first-ink-cases.json`, `same-page-cases.json`, `grown-page-cases.json`). Whenever a step is not certain, both notes are kept
(the conflict copy): no stroke is lost, none comes back, none is there twice.

B is the common version, L the merging device's, R the server's.

## When two strokes are the same

The desktop fills in defaults and limits when it reads a page and writes them with the next save. The tablet leaves out
what it does not set. So strokes are compared in one form, made of B, L and R alike. It serves only the comparison:
what is written is the stroke as R has it, or as L has it when R does not have it.

In this order: a number that is missing, no number or 0 becomes the default, then the limits apply, then it is rounded.

| Field | Default | Limits | Rounding |
| --- | --- | --- | --- |
| point `x`, `y` | none (a stroke with a point without one is compared as it is written) | 0 to 1 | to 1/65535 |
| point `t` | 0 | none | none |
| point `pressure` | 0.5 (so 0 is 0.5, too) | 0 to 1 | none |
| point `tiltX`, `tiltY` | 0 | -90 to 90 | none |
| point `pointerType` | `pen` | | |
| `baseWidth` | 4 | 0.1 to 48; with `symbolId` to 180; with `figureId`, `graphExpression` or `graphPaths` to 320 | none |
| `pressureEnabled` | true (everything but `false` is true) | | |
| `purpose` | `handwriting` (everything but `art`) | | |
| `colorEffect` | `solid` | | |
| `opacity` | 1 | 0.08 to 1 | none |
| `textureSeed` | 1, then without its sign | 1 to 2147483647 | whole number |
| `keepColor` | absent (everything but `true`) | | |
| `layerId` | absent (empty, or over 64 characters) | | |
| `construction` | absent (everything but `true`); true when there is a `layerId` | | |
| `synthesis` | absent; any object is the same as any other | | |
| `symbolRotation` | 0; counts only with a `symbolId` or `figureId` | -180 to 180 | none |

- A missing `textureSeed` and `textureSeed` 1 are the same.
- `figurePaths` beside a `figureId`, `graphPaths` beside a `graphExpression`, `symbolPaths` and `liveSheet` do not count:
  the apps work them out again.
- Every other field counts as it is written (`null` as absent), also one this version does not know. A stroke in which such
  a field differs is another stroke. Other fields of a point do not count: the desktop does not keep them.
- A brush, effect, symbol or colour that the desktop does not know is dropped by its save. Such a stroke is another one
  then, and both notes are kept or it is there as the desktop saved it.
- An origin of 0 and an absent one are the same page, an empty list and an absent one the same value.

## The page had ink and stayed the same size

1. Only one side changed the drawing (compared as above): that side's drawing, spelled as that side has it.
2. Both did: L's strokes in L's order without those R erased, then R's new ones. A stroke of B that one side lacks was
   erased there, and stays erased. A moved or recoloured stroke is an erased one and a new one.
3. Refused: the pages differ, or one version holds the same stroke twice.

## One page for both

Points are fractions of the page. A page that grew has moved every one of them, so versions on different pages are put on
one page first. For each axis: origin = the larger origin of L and R; size = that origin + the larger of (size - own
origin). A side on another page is converted as the apps do it when a page grows: new = (old x own size + (common origin -
own origin)) / common size. A side that is on the common page already keeps its points as they are.

Known difference: the tablet refuses a common page larger than its paper can get (18,000 x 50,920 px), the desktop has no
such limit. Both notes are kept then, so nothing is lost.

## The first ink on both devices

The common version has no ink, both sides have.

1. The link (`fanotes-ink:<id>`) of the remote version wins; the text is merged as always.
2. The ink is merged on the common page against that page without strokes. `title`, `paperStyle` and `createdAt`: the
   merging device's value.
3. Refused:
   - no common version, or one stroke id for two strokes;
   - two pages that differ while a side has text boxes, note links, annotations, sections, a PDF layout or strokes this
     version cannot read;
   - two origins that differ while a side has anything in `worksheets` of `note.famd`. A picture placed on the page has its
     place in a record of its own (`placement` in `pictures/<id>.json`), which moves when paper is added on the left or
     the top. That list names pictures and worksheets by id only, so every entry counts. Pictures in the text
     (`![](...)`) and worksheets flow with the text and are no reason, nor is a page that only became higher or wider;
   - different sections on both sides.
4. The merged ink also goes into the drawing record of the remote link, when that is on this device.

## The page had ink, it grew, and both drew

B has ink, both sides changed the drawing, and the three do not stand on the same page. "Same fields, pressure, times,
tilt" always means the form above, made of B, L and R alike.

1. **Whose stroke.** The hand of a stroke is its `id`; without one, its `textureSeed` with the list of its points' times.
2. **Old strokes.** A stroke of B is found on a side when a stroke there has the same hand, the same fields, pressure,
   times, tilt and pointer type, and every point lies on the same place of the paper: within 0.75 px plus (size on B +
   size there) / 65535 on each axis (what the files round, also after many saves).
   - It fits more than one, or two strokes of B fit the same one: refused.
   - It fits none, but a stroke of that hand is left there that no stroke of B took: it was moved, recoloured or
     reshaped, or has a field that differs. Refused.
   - It fits none and no such stroke is left: that side erased it.
3. **Erased on both sides**, both sides have new strokes, and each side has a new stroke sharing a moment with it (pieces
   the eraser left), or it has no times of its own (they start below 1): refused.
4. **New strokes** are what no stroke of B took. New strokes of L are looked up among those of R as in 2 (a note written
   live together brings the same stroke on two ways): found, it counts once; the same hand elsewhere: refused.
5. **Result** on the common page: L's strokes in L's order without those R erased, then R's new ones. A stroke that R has
   is spelled as R has it, any other as L has it.
6. Refused when L and R stand on different pages and one of the three has text boxes, note links, annotations, sections or
   a PDF layout; also when the origins of L and R differ and one of the three has anything in `worksheets` (as for the
   first ink).
7. The undo steps of a side that was converted are not kept. The merged ink also goes into the drawing record.

A note that only one side drew on is not touched by this: that side's page is taken whole.
