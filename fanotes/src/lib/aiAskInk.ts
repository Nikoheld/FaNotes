// "Answer with AI" for handwriting: the selected strokes become one PNG that the
// AI provider reads like a photo of the page.

export const AI_ASK_INK_EVENT = 'fanotes:ai-ask-ink'

export type AiAskInkDetail = {
  imageDataUrl: string
  /** Screen rectangle of the selection, to place the answer next to it. */
  rect: { left: number; top: number; bottom: number }
}

type AskStroke = {
  points: ReadonlyArray<{ x: number; y: number; pressure?: number }>
  baseWidth: number
  pressureEnabled?: boolean
  opacity?: number
}

const MAX_SIDE = 1_400
const MIN_SIDE = 96
const MARGIN = 28
const MAX_UPSCALE = 4

/**
 * Draws the strokes (0–1 of the sheet) dark on white, cropped to their bounds,
 * at most 1400 px on the long side. Translucent marker strokes are left out:
 * they cover text and would only make it harder to read.
 */
export const renderInkSelectionImage = (strokes: readonly AskStroke[], sourceWidth: number, sourceHeight: number): string | null => {
  const usable = strokes
    .filter((stroke) => !(typeof stroke.opacity === 'number' && stroke.opacity < 0.6))
    .map((stroke) => ({ stroke, points: stroke.points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)) }))
    .filter((entry) => entry.points.length > 0)
  if (!usable.length || !(sourceWidth > 0) || !(sourceHeight > 0)) return null
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity
  for (const { stroke, points } of usable) {
    const pad = Math.max(1, stroke.baseWidth || 2)
    for (const point of points) {
      const x = point.x * sourceWidth
      const y = point.y * sourceHeight
      minX = Math.min(minX, x - pad); maxX = Math.max(maxX, x + pad)
      minY = Math.min(minY, y - pad); maxY = Math.max(maxY, y + pad)
    }
  }
  const contentWidth = Math.max(1, maxX - minX)
  const contentHeight = Math.max(1, maxY - minY)
  const scale = Math.min((MAX_SIDE - MARGIN * 2) / contentWidth, (MAX_SIDE - MARGIN * 2) / contentHeight, MAX_UPSCALE)
  if (!Number.isFinite(scale) || scale <= 0) return null
  const width = Math.max(MIN_SIDE, Math.ceil(contentWidth * scale + MARGIN * 2))
  const height = Math.max(MIN_SIDE, Math.ceil(contentHeight * scale + MARGIN * 2))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) return null
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.strokeStyle = '#111111'
  context.fillStyle = '#111111'
  context.lineCap = 'round'
  context.lineJoin = 'round'
  const offsetX = (width - contentWidth * scale) / 2
  const offsetY = (height - contentHeight * scale) / 2
  const map = (point: { x: number; y: number }) => ({ x: (point.x * sourceWidth - minX) * scale + offsetX, y: (point.y * sourceHeight - minY) * scale + offsetY })
  for (const { stroke, points } of usable) {
    const lineWidth = Math.max(2, Math.min(18, (stroke.baseWidth || 2.5) * scale))
    if (points.length === 1) {
      const point = map(points[0])
      context.beginPath()
      context.arc(point.x, point.y, lineWidth / 2, 0, Math.PI * 2)
      context.fill()
      continue
    }
    context.lineWidth = lineWidth
    context.beginPath()
    const first = map(points[0])
    context.moveTo(first.x, first.y)
    for (let index = 1; index < points.length - 1; index += 1) {
      const point = map(points[index])
      const next = map(points[index + 1])
      context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2)
    }
    const last = map(points[points.length - 1])
    context.lineTo(last.x, last.y)
    context.stroke()
  }
  return canvas.toDataURL('image/png')
}

/** Sends a handwriting selection to the "Answer with AI" popover. */
export const askAiAboutInk = (detail: AiAskInkDetail) => {
  window.dispatchEvent(new CustomEvent<AiAskInkDetail>(AI_ASK_INK_EVENT, { detail }))
}

// Whether "Answer with AI" is available (an AI provider is connected). The app
// sets it; ink boards read it without passing a prop through every editor.
let available = false
const listeners = new Set<() => void>()
export const setAiAskAvailable = (value: boolean) => {
  if (available === value) return
  available = value
  for (const listener of listeners) listener()
}
export const subscribeAiAskAvailable = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const aiAskAvailable = () => available
