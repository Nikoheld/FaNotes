import { planeMap, type Box } from '../areaCapture/geometry'
import { NOTE_TEXT_FIELD_MAX_CHARS, placeNoteTextField, type NoteTextField } from '../noteTextField'

/**
 * An answer about handwriting, a picture or a PDF page has no line of text it could go below: it becomes a text box
 * right under the place it is about, on the same page.
 */

const MIN_WIDTH = 0.42
const MAX_WIDTH = 0.9
const GAP = 10

/** `below` is the place the answer is about, in window px; null when the answer does not fit a text box or there is no page. */
export const answerTextField = (paper: HTMLElement | null, pdf: boolean, text: string, below: Box): NoteTextField | null => {
  const body = text.trim()
  if (!paper || !body || body.length > NOTE_TEXT_FIELD_MAX_CHARS) return null
  const plane = paper.closest<HTMLElement>('.paper-sheet-plane') ?? paper
  const zoom = (plane as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  const transform = getComputedStyle(plane).transform
  const matrix = new DOMMatrixReadOnly(transform === 'none' ? '' : transform)
  const map = planeMap(plane.getBoundingClientRect(), { width: plane.offsetWidth * zoom, height: plane.offsetHeight * zoom }, Math.atan2(matrix.b, matrix.a) * 180 / Math.PI)
  const boxOf = (element: HTMLElement) => map.elementBox(element.getBoundingClientRect(), { width: element.offsetWidth * zoom, height: element.offsetHeight * zoom })
  const target = map.boxToPlane(below)
  const bottom = { x: target.left + target.width / 2, y: target.top + target.height }
  const pages = pdf ? [...paper.querySelectorAll<HTMLElement>('[data-pdf-page], [data-pdf-side-page]')] : [paper]
  let best: { element: HTMLElement; box: Box; distance: number } | null = null
  for (const element of pages) {
    const box = boxOf(element)
    if (!(box.width > 0) || !(box.height > 0)) continue
    const dx = Math.max(box.left - bottom.x, 0, bottom.x - box.left - box.width)
    const dy = Math.max(box.top - bottom.y, 0, bottom.y - box.top - box.height)
    if (!best || dx + dy * 4 < best.distance) best = { element, box, distance: dx + dy * 4 }
  }
  if (!best) return null
  const { element, box } = best
  const side = element.dataset.pdfSidePage !== undefined
  const page = pdf ? Number(side ? element.dataset.pdfSidePage : element.dataset.pdfPage) || 1 : 1
  const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, target.width / box.width))
  const field = placeNoteTextField({
    page,
    x: Math.max(0, (target.left - box.left) / box.width),
    y: (bottom.y + GAP - box.top) / box.height,
    ...(pdf ? {} : { aspect: paper.offsetHeight / Math.max(1, paper.offsetWidth) }),
    ...(side ? { side: true } : {}),
  })
  return { ...field, text: body, width, x: Math.max(0, Math.min(field.x, 1 - width)) }
}
