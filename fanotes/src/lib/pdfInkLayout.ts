/**
 * `ink.pdfLayout` (additive): how a writer laid out the pages of a PDF note when its ink was saved — the page column,
 * the padding above the first page, the gap between pages and each page's border, in sheet px, the column centred in
 * the sheet (`sourceWidth`). The desktop board writes it on every save of a PDF note (pdfInkSheet.ts
 * `pdfSheetLayoutRecord`) and honours it on load; Android (`PdfInkFrame.kt`) and the web (`kanti-web/src/lib/pdfInk.ts`)
 * prefer it to guessing the column from the sheet height. This desktop sheet is `.unified-paper.is-pdf-note`
 * (padding 18 px top, 36 px bottom), a column of min(900 px, content width) and `.pdf-note-page` boxes 16 px apart
 * with a 1 px border. Shared fixture: android/core/src/test/resources/ink-frames/golden.json
 * (`pdf-desktop-written-560-wide`).
 */
export type PdfInkLayout = { column: number; top: number; gap: number; border: number }

export const DESKTOP_PDF_INK_LAYOUT_DEFAULTS = { top: 18, gap: 16, border: 1 } as const

/** Reads `ink.pdfLayout`; null when it is absent or any part is out of range (column 100–4000, the rest 0–400). */
export const readPdfInkLayout = (ink: unknown): PdfInkLayout | null => {
  if (!ink || typeof ink !== 'object' || Array.isArray(ink)) return null
  const value = (ink as Record<string, unknown>).pdfLayout
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const column = record.column
  if (typeof column !== 'number' || !Number.isFinite(column) || column < 100 || column > 4000) return null
  const part = (key: 'top' | 'gap' | 'border'): number | null => {
    if (!(key in record)) return DESKTOP_PDF_INK_LAYOUT_DEFAULTS[key]
    const raw = record[key]
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 400 ? raw : null
  }
  const top = part('top')
  const gap = part('gap')
  const border = part('border')
  if (top === null || gap === null || border === null || border * 2 >= column) return null
  return { column, top, gap, border }
}

/** The layout this sheet shows with a page column of `column` px. */
export const desktopPdfInkLayout = (column: number): PdfInkLayout => ({ column, ...DESKTOP_PDF_INK_LAYOUT_DEFAULTS })
