/**
 * How a highlight on a PDF page is painted, for every painter: the note view, its pop-out window, the website
 * viewer and the exported PDF.
 *
 * On light paper the colour is multiplied with the page, like ink of a real highlighter: black letters stay black.
 * On a dark page that would change nothing but tint the light letters, so there the colour is screened: the dark
 * paper takes the tint and white letters stay white. The marked place itself decides, so a page with a dark header
 * and a light body gets both.
 */

export type PdfMarkLook = { blend: 'multiply' | 'screen'; alpha: number }

export const PDF_MARK_ON_LIGHT: PdfMarkLook = { blend: 'multiply', alpha: 0.55 }
export const PDF_MARK_ON_DARK: PdfMarkLook = { blend: 'screen', alpha: 0.25 }

/** Highlight colour of a mark stored without one. */
export const PDF_MARK_DEFAULT_FILL = '#ffd65a'

/**
 * Paper darker than this (0-255) takes the dark look. Above it, the screened colour would bring white letters under
 * a contrast of 7:1, and multiplying is already visible.
 */
export const PDF_MARK_DARK_PAPER = 48

/** Brightness of a page, coarse: enough to tell the paper from the letters. */
export type PdfPageTones = { width: number; height: number; luma: Uint8Array }

/** A box on the page in fractions (0-1) of its width and height, y down. */
export type PdfToneBox = { left: number; top: number; width: number; height: number }

const TONE_WIDTH = 480
const TONE_HEIGHT_MAX = 1600

export const tonesOfPixels = (data: ArrayLike<number>, width: number, height: number): PdfPageTones => {
  const luma = new Uint8Array(width * height)
  for (let index = 0; index < luma.length; index += 1) {
    const at = index * 4
    luma[index] = Math.round(0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2])
  }
  return { width, height, luma }
}

/** Reads the page from its painted bitmaps; each covers `box` of the page (all of it by default). */
export const readPdfPageTones = (
  sources: ReadonlyArray<{ canvas: HTMLCanvasElement; box?: PdfToneBox }>,
  aspect: number,
): PdfPageTones | null => {
  const usable = sources.filter(({ canvas }) => canvas.width > 0 && canvas.height > 0)
  if (!usable.length || !(aspect > 0)) return null
  const width = TONE_WIDTH
  const height = Math.max(1, Math.min(TONE_HEIGHT_MAX, Math.round(width * aspect)))
  const small = document.createElement('canvas')
  small.width = width
  small.height = height
  try {
    const context = small.getContext('2d', { alpha: false, willReadFrequently: true })
    if (!context) return null
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    for (const { canvas, box = { left: 0, top: 0, width: 1, height: 1 } } of usable) {
      context.drawImage(canvas, box.left * width, box.top * height, box.width * width, box.height * height)
    }
    return tonesOfPixels(context.getImageData(0, 0, width, height).data, width, height)
  } catch {
    // A bitmap that cannot be read: the marks keep the look for light paper.
    return null
  } finally {
    small.width = 0
    small.height = 0
  }
}

/** The look of a highlight on `box`. The middle brightness is the paper's: letters cover less than half of a line. */
export const pdfMarkLook = (tones: PdfPageTones | null, box: PdfToneBox): PdfMarkLook => {
  if (!tones) return PDF_MARK_ON_LIGHT
  const x0 = Math.max(0, Math.min(tones.width - 1, Math.floor(box.left * tones.width)))
  const y0 = Math.max(0, Math.min(tones.height - 1, Math.floor(box.top * tones.height)))
  const x1 = Math.max(x0 + 1, Math.min(tones.width, Math.ceil((box.left + box.width) * tones.width)))
  const y1 = Math.max(y0 + 1, Math.min(tones.height, Math.ceil((box.top + box.height) * tones.height)))
  let dark = 0
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) if (tones.luma[y * tones.width + x] < PDF_MARK_DARK_PAPER) dark += 1
  }
  return dark * 2 > (x1 - x0) * (y1 - y0) ? PDF_MARK_ON_DARK : PDF_MARK_ON_LIGHT
}

/** Box around points given in fractions of the page. */
export const toneBoxOf = (points: ReadonlyArray<readonly [number, number]>): PdfToneBox => {
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }
}
