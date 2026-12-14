/**
 * The one conversion between a stored pen width and the number the person sees.
 *
 * Stored widths (settings.penWidth, brush memory, strokes) are page pixels from 0.1 up, and they never
 * change. The shown number starts at 1: the hairline 0.1 reads "1", the old "1" reads "2", and from there
 * on every width is shown one higher (the old "2" reads "3"). Between 0.1 and 1 the 0.9 stored range
 * is stretched over 1 .. 2 so the slider feels even. Every desktop control that shows or takes a pen width
 * (sliders, labels, presets, keyboard steps) goes through these functions and nowhere else, so nothing
 * stored, synced or written into a note needs to change and a value is never converted twice.
 */

/** Thinnest stored pen width (the hairline). */
export const PEN_STORED_MIN = 0.1
/** Shown number of the thinnest width. */
export const PEN_SHOWN_MIN = 1
const KNEE_STORED = 1
const KNEE_SHOWN = 2
const HAIR_SPAN = (KNEE_STORED - PEN_STORED_MIN) / (KNEE_SHOWN - PEN_SHOWN_MIN)

const round = (value: number, digits: number) => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** The number shown for a stored width. Never below 1. */
export const penWidthShown = (stored: number): number => {
  const width = Number.isFinite(stored) ? Math.max(PEN_STORED_MIN, stored) : PEN_STORED_MIN
  return width <= KNEE_STORED
    ? PEN_SHOWN_MIN + (width - PEN_STORED_MIN) / HAIR_SPAN
    : width + (KNEE_SHOWN - KNEE_STORED)
}

/** The stored width for a number the person picked or typed. Inverse of `penWidthShown`. */
export const penWidthStored = (shown: number): number => {
  const value = Number.isFinite(shown) ? Math.max(PEN_SHOWN_MIN, shown) : PEN_SHOWN_MIN
  return round(value <= KNEE_SHOWN
    ? PEN_STORED_MIN + (value - PEN_SHOWN_MIN) * HAIR_SPAN
    : value - (KNEE_SHOWN - KNEE_STORED), 4)
}

/** Slider and label step in shown units: fine below 2, half steps above. */
export const penShownStep = (shown: number, direction: 1 | -1): number => {
  const fine = direction > 0 ? shown < KNEE_SHOWN - 1e-9 : shown <= KNEE_SHOWN + 1e-9
  return fine ? 0.1 : 0.5
}

/** Text for a stored width: "1", "2.5", "4.5". One decimal at most. */
export const formatPenWidth = (stored: number): string => String(round(penWidthShown(stored), 1))
