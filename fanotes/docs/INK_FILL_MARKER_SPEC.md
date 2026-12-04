# Fill, midpoint, marker, colours, laser (2026-12-03)

Fabio's asks: fill tool for areas fully enclosed by ink (works with marker strokes too, uses the selected pen or marker), replace the drawing "art studio" with just the marker (studio still reachable behind a button inside the marker), a midpoint tool (not prominent), more intense default colours like OneNote, a laser trail that fades more slowly. Follow the approved toolbar rules: Lucide line icons, selected = accent ~16% tint, order tools | colours + size | "…" overflow, undo/redo last, theme tokens only.

## 1. Fill tool

Core algorithm: `fanotes/src/lib/inkFill.ts` (`findEnclosedFill`, `pointInFill`), checks in `fanotes/scripts/check-ink-fill.mjs`. Android ports it 1:1 to `android/core/.../ink/InkFill.kt` with the same tests.

**Stored as a normal stroke** so every client, sync and famd keep it:
- `purpose: 'art'`, `brush: 'fill'`, `points` = the joined outline from `findEnclosedFill` mapped to sheet coordinates (pressure 0.5, t 0, tilt 0, pointerType 'pen'), `baseWidth: 1`, `pressureEnabled: false`.
- Colour/effect/opacity: in writing mode the pen colour, `colorEffect 'solid'`, opacity 1. In drawing (marker) mode the colour from `inkColorForBrush(artBrush, penColor, artColor)`, `artEffect`, `artOpacity`.
- Paint rule for `brush === 'fill'` in every renderer: one path, `moveTo` first point, `lineTo` the rest, close, **fill with the even-odd rule** using the stroke's normal paint (colour/effect) and opacity. No outline stroke, no texture, no marker coverage guard, no multiply.
- Old clients that do not know `fill` draw the outline as a line. That is the accepted fallback.
- **Order:** fills sit under all ink. Insert a new fill right after the leading run of `brush === 'fill'` strokes at the start of the stroke list (so newer fills are above older fills, and all fills are below ink). Then repaint the committed ink (non-append change, like an erase).
- **Re-fill:** before inserting, remove earlier fill strokes whose bounding box overlaps the new one with IoU > 0.85 (re-colouring the same area replaces it instead of stacking).
- **Barrier raster:** render all non-fill strokes that intersect the window into an offscreen bitmap with the normal stroke painter, then cell = ink when alpha > 64/255. Window = the visible part of the sheet (clamped to the sheet). Cell size = 1 CSS px / 1 dp at the current zoom; if the window exceeds 2.5 M cells, grow the cell size until it fits. Options: `gapRadius 3`, `tuckRadius 1.5`. Seed = tap position in cells. Map result cells back to sheet coordinates.
- Results: `filled` → insert stroke (one undo step). `open` → notice "Diese Fläche ist nicht geschlossen." `on-ink`/`outside` → notice "Tippe in eine geschlossene Fläche."
- Fills are ignored by: handwriting recognition / transcript, shape snapping, ruler/compass snapping, scribble erase, the barrier raster itself, midpoint snapping.
- Eraser: a fill is erased (whole stroke) when an eraser sample is inside it (`pointInFill`) and that sample touches no non-fill stroke. The area eraser never cuts a fill into pieces; it removes it whole under the same rule. Lasso: a fill is selected when its bounding box centre is inside the lasso; moving/recolouring works like other strokes.
- **UI:** a "Füllen" button (Lucide `PaintBucket`) in the main tool group right after the Marker button. It is a mode on top of the current pen: while on, a tap fills instead of drawing; the colour strip of the current ink mode (pen or marker) stays visible so the colour can be changed. Selecting Schreiben/Marker/Radierer/Lasso/Verschieben/Laser turns fill off. Pressing Füllen from eraser/select/laser uses the last ink mode. Tooltip: "Füllen: in eine geschlossene Fläche tippen, um sie mit dem aktuellen Stift oder Marker zu füllen". Keyboard: `F` if free (check the existing key map; skip the shortcut if taken).

## 2. Marker replaces the art studio

- The "Zeichnen" tool button becomes **"Marker"** (Lucide `Brush`). Pressing it activates drawing mode with the **marker** brush and never auto-opens the studio card.
- The drawing strip is the same for every drawing brush: colours (palette rule unchanged: marker uses pen colours, others the art colours) + custom colour, width chip, opacity, the "Farben nicht mischen" toggle (marker/highlighter only), and at the end a **studio button** (Lucide `Palette`, aria-label "Zeichenstudio", title "Zeichenstudio: Pinsel, Spezialfarben und Piktogramme", active while the card is open). Brushes, special inks and pictograms are no longer inline in the strip; they live in the studio card.
- The studio card opens only from that button. Picking a brush in the studio keeps the Marker tool active with that brush; pressing Marker again goes back to the marker brush.
- Remove the old `.lw-art-studio-trigger` path. Update `fanotes/scripts/check-marker-compact.mjs` and `inkOptionSurface.ts` to the new rules.

## 3. Midpoint tool (not prominent)

- Only in the "…" overflow, "Werkzeuge" section: "Mittelpunkt" (Lucide `Diameter`, or `CircleDot` if missing). Title: "Mittelpunkt: zwei Punkte antippen, die Mitte wird markiert".
- Mode: first tap sets A, second tap sets B, then a small "×" mark is added at the midpoint as ink (two short straight strokes, arms 5 px in CSS/dp at the current zoom converted to sheet units, pen colour, width = max(1.5, penWidth * 0.75), purpose 'art', brush 'fineliner'), one undo step. While A is set, an overlay shows A, a thin dashed line to the pointer and a dot at the live midpoint. The mode stays on for the next pair until another tool is chosen or Esc.
- Taps snap to the nearest stroke endpoint, sharp corner or the other mark's centre within 12 CSS px / 12 dp (fills excluded), so line ends can be hit precisely.

## 4. Colours (OneNote-like)

- Pen palette (desktop `colorChoices`, order kept): `#000000`, `#1a56f0`, `#8a2be2`, `#e81123`, `#ff8c00`, `#10a33a`.
- Android `PenColors` (order kept: black, blue, red, green, yellow, purple): `#000000`, `#1a56f0`, `#e81123`, `#10a33a`, `#ffb900`, `#8a2be2`.
- Default pen colour `#202333` → `#000000` (desktop `defaults.ts`, Android defaults).
- Migration of the saved *selected* pen colour only (existing strokes are untouched): `#191c24`,`#202333`→`#000000`; `#3d52d5`,`#2457d6`→`#1a56f0`; `#7654d6`,`#7a4dd6`→`#8a2be2`; `#d74769`,`#d23b4a`→`#e81123`; `#df7627`→`#ff8c00`; `#138d75`,`#1f8a4c`→`#10a33a`; `#e2a21b`→`#ffb900`. Same for saved recent colours.
- Art colours (`artColorChoices`, Android `PenCards`): `#000000`, `#ffffff`, `#6b7280`, `#e81123`, `#ff8c00`, `#ffd000`, `#10a33a`, `#00b294`, `#00a8e8`, `#1a56f0`, `#5b2fd6`, `#8a2be2`, `#e3008c`, `#8b4513`.
- `QUICK_ART_COLORS` (both): `#ffd000`, `#10a33a`, `#00a8e8`, `#e3008c`, `#ff8c00`, `#5b2fd6`, `#e81123`, `#000000`.

## 5. Laser

- `LASER_TRAIL_MS` 380 → **1200**, `LASER_MAX_SAMPLES` 48 → **180**, on both platforms. The repaint loop must keep running until the trail is empty. Update tests.
