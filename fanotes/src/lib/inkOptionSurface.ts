/** The Marker tool starts on this brush; the studio card holds every other brush. */
export const MARKER_BRUSH = 'marker' as const

/** Only Marker and Textmarker overlap in a way "Farben nicht mischen" can change. */
export const brushHasKeepColor = (brush: string) => brush === 'marker' || brush === 'highlighter'

/**
 * The Marker draws in the writing pen's color. Textmarker and the other
 * brushes keep the drawing color, so a yellow highlight stays put.
 */
export const inkColorForBrush = (brush: string, penColor: string, artColor: string) =>
  brush === 'marker' ? penColor : artColor
