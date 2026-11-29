/**
 * One rotation model for PDF pages: the page's own /Rotate counts everywhere (viewer layout and bitmap, text layer,
 * worksheet and DOCX raster, PDF export), and the viewer's quarter turn comes on top of it. pdf.js replaces /Rotate
 * when `getViewport` gets an explicit `rotation`, so every viewer call passes this sum instead of the bare turn.
 *
 * Notes whose ink was written before this model (frame 1, see pdfFrame.ts) keep their frame: the page is shown
 * without its own /Rotate, exactly as those notes always showed it, so existing handwriting stays where it was put.
 */
const ownRotation = (page: { rotate?: number }) => (Number.isFinite(page.rotate) ? Math.round((page.rotate as number) / 90) * 90 : 0)
const quarter = (degrees: number) => ((degrees % 360) + 360) % 360

/** Rotation to hand to pdf.js `getViewport` for a viewer turn. */
export const pdfViewRotation = (page: { rotate?: number }, viewerRotation = 0, legacyFrame = false): number => (
  quarter((legacyFrame ? 0 : ownRotation(page)) + viewerRotation)
)

/** Rotation to hand to PDFium, which adds the page's own /Rotate by itself. */
export const pdfiumRotation = (page: { rotate?: number }, viewerRotation = 0, legacyFrame = false): number => (
  quarter(legacyFrame ? viewerRotation - ownRotation(page) : viewerRotation)
)

/** True when any page carries its own /Rotate (frames 1 and 2 differ only then). */
export const pdfHasOwnRotation = (pages: Array<{ rotate?: number }>) => pages.some((page) => ownRotation(page) !== 0)
