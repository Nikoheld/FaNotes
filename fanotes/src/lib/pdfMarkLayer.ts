/**
 * The highlights of one page of the PDF note view, between the page bitmap and the text layer.
 *
 * The text layer is a stacking context of its own (z-index, and a transform on turned pages), so a colour blended
 * inside it would never meet the page. The highlights are therefore boxes in a layer below it, one layer per look:
 * a whole layer is blended once, however many marks it holds.
 */
import { PDF_MARK_PART_CLASS, PDF_MARK_SPAN_CLASS } from './pdfMarkErase'
import { PDF_MARK_DEFAULT_FILL, PDF_MARK_ON_DARK, PDF_MARK_ON_LIGHT, pdfMarkLook, readPdfPageTones, type PdfMarkLook, type PdfPageTones } from './pdfMarkPaint'

const LAYER_CLASS = 'pdf-note-marks'
const PIECES = `.${PDF_MARK_SPAN_CLASS}:not(.pdf-anchored-mark-partial):not(.pdf-anchored-mark-underline), .${PDF_MARK_PART_CLASS}:not(.pdf-anchored-mark-underline)`

/** Brightness of the page as `host` shows it now. */
export const pdfHostTones = (host: HTMLElement): PdfPageTones | null => {
  const frame = host.getBoundingClientRect()
  if (!(frame.width > 0) || !(frame.height > 0)) return null
  const sources = [...host.querySelectorAll<HTMLCanvasElement>(':scope > canvas')]
    .filter((canvas) => canvas.style.visibility !== 'hidden')
    .map((canvas) => {
      const rect = canvas.getBoundingClientRect()
      return {
        canvas,
        box: { left: (rect.left - frame.left) / frame.width, top: (rect.top - frame.top) / frame.height, width: rect.width / frame.width, height: rect.height / frame.height },
      }
    })
  return readPdfPageTones(sources, frame.height / frame.width)
}

/**
 * Draws the highlights the text layer carries. Places are fractions of the page, so zoom and resize need no redraw.
 * False when the page has no size now (a hidden tab): draw again once it has one.
 */
export const drawPdfMarkLayers = (host: HTMLElement, textHost: HTMLElement, tones: () => PdfPageTones | null): boolean => {
  const old = [...host.querySelectorAll(`:scope > .${LAYER_CLASS}`)]
  const pieces = [...textHost.querySelectorAll<HTMLElement>(PIECES)]
  if (!pieces.length) {
    for (const layer of old) layer.remove()
    return true
  }
  const frame = host.getBoundingClientRect()
  if (!(frame.width > 0) || !(frame.height > 0)) return false
  const page = tones()
  const layers = new Map<PdfMarkLook, HTMLElement>()
  for (const piece of pieces) {
    const rect = piece.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) continue
    const box = {
      left: (rect.left - frame.left) / frame.width,
      top: (rect.top - frame.top) / frame.height,
      width: rect.width / frame.width,
      height: rect.height / frame.height,
    }
    const look = pdfMarkLook(page, box)
    let layer = layers.get(look)
    if (!layer) {
      layer = document.createElement('div')
      layer.className = LAYER_CLASS
      layer.setAttribute('aria-hidden', 'true')
      layer.style.mixBlendMode = look.blend
      layer.style.opacity = String(look.alpha)
      layers.set(look, layer)
    }
    const mark = document.createElement('i')
    mark.style.left = `${(box.left * 100).toFixed(4)}%`
    mark.style.top = `${(box.top * 100).toFixed(4)}%`
    mark.style.width = `${(box.width * 100).toFixed(4)}%`
    mark.style.height = `${(box.height * 100).toFixed(4)}%`
    mark.style.background = piece.style.getPropertyValue('--pdf-mark').trim() || PDF_MARK_DEFAULT_FILL
    layer.append(mark)
  }
  for (const layer of old) layer.remove()
  textHost.before(...[PDF_MARK_ON_LIGHT, PDF_MARK_ON_DARK].flatMap((look) => layers.get(look) ?? []))
  return true
}
