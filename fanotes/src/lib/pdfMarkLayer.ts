/**
 * The highlights of one page of the PDF note view, between the page bitmap and the text layer.
 *
 * The text layer is a stacking context of its own (z-index, and a transform on turned pages), so a colour blended
 * inside it would never meet the page. The highlights are therefore boxes in a layer below it, one layer per look:
 * a whole layer is blended once, however many marks it holds.
 */
import { PDF_MARK_PART_CLASS, PDF_MARK_SPAN_CLASS } from './pdfMarkErase'
import { PDF_MARK_DEFAULT_FILL, PDF_MARK_ON_DARK, PDF_MARK_ON_LIGHT, pdfMarkLook, readPdfPageTones, type PdfMarkCorners, type PdfMarkLook, type PdfPageTones } from './pdfMarkPaint'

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

type Place = { x: number; y: number; width: number; height: number; angle: number }

/** The run of a piece when pdf.js turned it by anything but quarter turns, else null. */
const slantedRunOf = (piece: HTMLElement) => {
  const run = piece.closest<HTMLElement>(`.${PDF_MARK_SPAN_CLASS}`) ?? piece
  const angle = Number.parseFloat(run.style.getPropertyValue('--rotate')) || 0
  return Math.abs(angle - Math.round(angle / 90) * 90) < 0.05 ? null : run
}

/** Middle, size and turn of a piece on the screen. */
const placeOf = (piece: HTMLElement, textHost: HTMLElement, scale: number): Place => {
  const rect = piece.getBoundingClientRect()
  const place = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, angle: 0 }
  const run = slantedRunOf(piece)
  if (!run) return place
  // The box around a slanted piece is larger than the piece, but it has the same middle.
  const turn = new DOMMatrix(getComputedStyle(textHost).transform).multiply(new DOMMatrix(getComputedStyle(run).transform))
  return {
    ...place,
    width: piece.offsetWidth * scale * Math.hypot(turn.a, turn.b),
    height: piece.offsetHeight * scale * Math.hypot(turn.c, turn.d),
    angle: Math.atan2(turn.b, turn.a),
  }
}

const cornersOf = ({ x, y, width, height, angle }: Place, frame: DOMRect): PdfMarkCorners => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  const corner = (along: number, across: number) => [
    (x + (along * width * cos - across * height * sin) / 2 - frame.left) / frame.width,
    (y + (along * width * sin + across * height * cos) / 2 - frame.top) / frame.height,
  ] as const
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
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
  // Layout px to screen px: the sheet's zoom.
  const scale = frame.width / Math.max(1, host.offsetWidth)
  const layers = new Map<PdfMarkLook, HTMLElement>()
  for (const piece of pieces) {
    const place = placeOf(piece, textHost, scale)
    if (!(place.width > 0) || !(place.height > 0)) continue
    const look = pdfMarkLook(page, cornersOf(place, frame))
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
    mark.style.left = `${((place.x - place.width / 2 - frame.left) / frame.width * 100).toFixed(4)}%`
    mark.style.top = `${((place.y - place.height / 2 - frame.top) / frame.height * 100).toFixed(4)}%`
    mark.style.width = `${(place.width / frame.width * 100).toFixed(4)}%`
    mark.style.height = `${(place.height / frame.height * 100).toFixed(4)}%`
    // Around its middle, the default origin.
    if (place.angle) mark.style.transform = `rotate(${place.angle.toFixed(5)}rad)`
    mark.style.background = piece.style.getPropertyValue('--pdf-mark').trim() || PDF_MARK_DEFAULT_FILL
    layer.append(mark)
  }
  for (const layer of old) layer.remove()
  textHost.before(...[PDF_MARK_ON_LIGHT, PDF_MARK_ON_DARK].flatMap((look) => layers.get(look) ?? []))
  return true
}
