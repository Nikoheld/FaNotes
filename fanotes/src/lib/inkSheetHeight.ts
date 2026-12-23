/**
 * How high a note's sheet stays below an imported PDF or picture.
 *
 * Ink is stored as fractions of its page, and the sheet is that page. With a document in the text the sheet is only as
 * high as its content (styles.css `.has-worksheet`: no empty room below it), so a page saved higher, which is every
 * page of the tablet, was drawn squeezed, and the next save kept it like that. A page that holds ink therefore keeps
 * its height; a page without ink stays as short as its content.
 */
const HELD_HEIGHT = '--ink-sheet-height'

/** Holds the sheet at `height` paper px, or lets it be as high as its content (null). */
export const holdInkSheet = (paper: HTMLElement, height: number | null) => {
  if (height !== null && height > 1) paper.style.setProperty(HELD_HEIGHT, `${Math.round(height)}px`)
  else paper.style.removeProperty(HELD_HEIGHT)
}
