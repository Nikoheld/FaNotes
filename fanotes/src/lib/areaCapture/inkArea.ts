import { createMarkerCoverage, drawInkStroke, type InkPaintStroke } from '../inkStrokePaint'
import { parseTranscriptLine } from '../searchInkAnchor'
import type { AreaWindow } from './sources'

type Page = { strokes: Iterable<InkPaintStroke>; smoothing: number; sourceWidth: number; layoutWidth: number }

/** Paints the ink of one window of a page at any resolution, with the same painter as the page itself. */
export const paintInkArea = (page: Page, window: AreaWindow, width: number, height: number): HTMLCanvasElement | null => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return null
  const pageWidth = width / window.width
  const pageHeight = height / window.height
  context.setTransform(1, 0, 0, 1, -window.left * pageWidth, -window.top * pageHeight)
  const options = { coverage: createMarkerCoverage(width, height), stamp: true }
  for (const stroke of page.strokes) drawInkStroke(context, stroke, pageWidth, pageHeight, page.smoothing, 1, page.sourceWidth, page.layoutWidth, stroke.points.length, options)
  return canvas
}

/** Half the height of a written line around its stored position, as a fraction of the page width. */
const LINE_REACH = 0.022

/**
 * Recognised handwriting of a window. The index knows only the height of a line, not how far it goes to the side, so a
 * line counts only when all ink at its height lies inside the window: text from outside never slips in.
 */
export const inkAreaText = (transcript: string, strokes: Iterable<{ points: readonly { x: number; y: number }[] }>, window: AreaWindow, pageRatio: number): string => {
  const right = window.left + window.width
  const bottom = window.top + window.height
  const boxes = [...strokes].filter((stroke) => stroke.points.length).map((stroke) => {
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity
    for (const point of stroke.points) { x0 = Math.min(x0, point.x); x1 = Math.max(x1, point.x); y0 = Math.min(y0, point.y); y1 = Math.max(y1, point.y) }
    return { x0, x1, y0, y1 }
  })
  const reach = LINE_REACH / Math.max(0.01, pageRatio)
  return transcript.split('\n').map(parseTranscriptLine).filter((line) => {
    if (line.y === null || !line.text || line.y < window.top || line.y > bottom) return false
    const onLine = boxes.filter((box) => box.y1 >= line.y! - reach && box.y0 <= line.y! + reach)
    return onLine.length > 0 && onLine.every((box) => box.x0 >= window.left - 0.005 && box.x1 <= right + 0.005)
  }).map((line) => line.text).join('\n')
}
