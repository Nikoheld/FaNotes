import { textInArea } from './areaText'
import { copySheet } from './cloneSheet'
import { fontFaceCss } from './fonts'
import { pictureScale, planeMap, type Box } from './geometry'

/**
 * A picture of exactly one rectangle of a note, painted from the note's own data: typed text as text, handwriting from
 * its strokes, PDF pages from the file. Nothing outside the rectangle is in it, and the note is only read.
 */

export type AreaPicture = {
  dataUrl: string
  width: number
  height: number
  /** Text that can be read in the area without a picture: typed text, PDF text and recognised handwriting. */
  text: string
}

export class AreaCaptureError extends Error {
  readonly reason: 'loading' | 'failed'
  constructor(reason: 'loading' | 'failed') { super(reason); this.name = 'AreaCaptureError'; this.reason = reason }
}

/** Base64 characters of a picture that may be sent (about 1 MB of picture data). */
export const MAX_PICTURE_LENGTH = 1_400_000

const opaque = (colour: string) => {
  const parts = /^rgba?\(([^)]+)\)$/u.exec(colour)?.[1].split(/[\s,/]+/u)
  return Boolean(parts) && (parts!.length < 4 || Number(parts![3]) > 0.98)
}

/** The colour behind the sheet: the first opaque background around it. */
const backdropOf = (element: HTMLElement) => {
  for (let node: HTMLElement | null = element.parentElement; node; node = node.parentElement) {
    const colour = getComputedStyle(node).backgroundColor
    if (opaque(colour)) return colour
  }
  return '#ffffff'
}

const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const image = new Image()
  image.onload = () => resolve(image)
  image.onerror = () => reject(new AreaCaptureError('failed'))
  image.src = url
})

/** PNG keeps thin lines exact; a picture that would be too large becomes a JPEG and is made smaller step by step. */
export const encodePicture = (canvas: HTMLCanvasElement, limit = MAX_PICTURE_LENGTH): { dataUrl: string; width: number; height: number } => {
  const png = canvas.toDataURL('image/png')
  if (png.length <= limit) return { dataUrl: png, width: canvas.width, height: canvas.height }
  let current = canvas
  for (;;) {
    for (const quality of [0.92, 0.82]) {
      const dataUrl = current.toDataURL('image/jpeg', quality)
      if (dataUrl.length <= limit) return { dataUrl, width: current.width, height: current.height }
    }
    const next = document.createElement('canvas')
    next.width = Math.max(1, Math.round(current.width * 0.75))
    next.height = Math.max(1, Math.round(current.height * 0.75))
    const context = next.getContext('2d')
    if (!context || next.width < 64) throw new AreaCaptureError('failed')
    context.imageSmoothingQuality = 'high'
    context.drawImage(current, 0, 0, next.width, next.height)
    current = next
  }
}

const rotationOf = (plane: HTMLElement) => {
  const matrix = new DOMMatrixReadOnly(getComputedStyle(plane).transform === 'none' ? '' : getComputedStyle(plane).transform)
  return Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI * 1000) / 1000
}

/** `pane` is the `.paper-view` the rectangle was drawn on, `rect` the rectangle in window px. */
export const captureArea = async (pane: HTMLElement, rect: Box): Promise<AreaPicture> => {
  const plane = pane.querySelector<HTMLElement>('.paper-sheet-plane')
  if (!plane) throw new AreaCaptureError('failed')
  const bounds = plane.getBoundingClientRect()
  const zoom = (plane as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1
  const map = planeMap(bounds, { width: plane.offsetWidth * zoom, height: plane.offsetHeight * zoom }, rotationOf(plane))
  // Everything that depends on what is on screen now is read before the first await: scrolling on changes nothing.
  const typed = textInArea(plane, rect)
  const backdrop = backdropOf(plane)
  const copy = copySheet(plane, map, map.boxToPlane(rect))
  const text = [typed, ...copy.texts.map((read) => read())].map((part) => part.trim()).filter(Boolean).join('\n')
  const density = window.devicePixelRatio || 1

  const scale = pictureScale(rect.width, rect.height)
  const fonts = fontFaceCss(copy.families)
  await Promise.all(copy.jobs.map(async (job) => {
    const url = await job.run(scale)
    if (url) job.image.setAttribute('src', url)
    else if (job.required) throw new AreaCaptureError('loading')
    else job.image.remove()
  }))

  const width = Math.max(1, Math.round(rect.width * scale))
  const height = Math.max(1, Math.round(rect.height * scale))
  const move = `translate(${map.centre.x - rect.left}px,${map.centre.y - rect.top}px) rotate(${map.rotation}deg) translate(${-map.width / 2}px,${-map.height / 2}px)`
  // Chromium lays text out in device px: the copy gets the same density, so every line breaks where it does on screen.
  const markup = new XMLSerializer().serializeToString(copy.node)
  // The size in whole pixels has a slightly different shape than the rectangle: fill it, or an edge stays transparent.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${rect.width} ${rect.height}" preserveAspectRatio="none"><foreignObject x="0" y="0" width="${rect.width}" height="${rect.height}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${rect.width}px;height:${rect.height}px;overflow:hidden;background:${backdrop}"><style>${await fonts}</style>`
    + `<div style="transform-origin:0 0;transform:scale(${1 / density})"><div style="zoom:${density};position:relative;width:${rect.width}px;height:${rect.height}px;overflow:hidden">`
    + `<div style="position:absolute;left:0;top:0;transform-origin:0 0;transform:${move}">${markup}</div></div></div></div></foreignObject></svg>`
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  await image.decode().catch(() => undefined)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new AreaCaptureError('failed')
  context.fillStyle = backdrop
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  const encoded = encodePicture(canvas)
  canvas.width = 0
  canvas.height = 0
  return { ...encoded, text }
}
