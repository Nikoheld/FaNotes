/**
 * One rotation model for PDF pages: the page's own /Rotate counts everywhere (viewer layout and bitmap, text layer,
 * worksheet and DOCX raster, PDF export), and the viewer's quarter turn comes on top of it. pdf.js replaces /Rotate
 * when `getViewport` gets an explicit `rotation`, so every viewer call passes this sum instead of the bare turn.
 * PDFium adds the viewer turn to /Rotate by itself and is therefore given the bare turn.
 */
export const pdfViewRotation = (page: { rotate?: number }, viewerRotation = 0): number => {
  const own = Number.isFinite(page.rotate) ? Math.round((page.rotate as number) / 90) * 90 : 0
  return (((own + viewerRotation) % 360) + 360) % 360
}
