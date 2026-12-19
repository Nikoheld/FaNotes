// The marks that sit on a page next to the ink: typed text boxes, study annotations, placed links, pictures and PDF
// text marks. Everything is built with DOM calls (no HTML strings), in the page's own layout pixels; the page scales
// the whole layer, so a box keeps its place at every zoom.
import { PDF_MARK_DEFAULT_FILL, pdfMarkLook, type PdfMarkCorners, type PdfMarkLook, type PdfPageTones } from '../lib/pdfMarkPaint'
import { stampById } from '../../electron/noteAnnotation.mjs'
import { NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH, noteTextFieldYOnSheet, type NoteTextField } from '../lib/noteTextField'
import type { NoteLinkRecord } from '../lib/noteLink'
import type { PictureInfo } from './note'

const SVG = 'http://www.w3.org/2000/svg'
const REFERENCE = NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH
const COLOR = /^#[0-9a-fA-F]{6}$/u

export type PageGeometry = { width: number; height: number }

type Annotation = {
  kind: string
  id: string
  page: number
  [key: string]: unknown
}

export type RenderInline = (markdown: string) => DocumentFragment

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const color = (value: unknown, fallback: string) => (typeof value === 'string' && COLOR.test(value) ? value : fallback)

const svgElement = <K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>) => {
  const element = document.createElementNS(SVG, name)
  for (const [key, value] of Object.entries(attributes)) {
    if (key === 'style') throw new Error('Style attributes are set through the CSSOM')
    element.setAttribute(key, String(value))
  }
  return element
}

const box = (className: string, left: number, top: number, width?: number) => {
  const element = document.createElement('div')
  element.className = className
  element.style.left = `${left}px`
  element.style.top = `${top}px`
  if (width !== undefined) element.style.width = `${width}px`
  return element
}

const BLOCK_START = /^\s*(?:[-*+]|\d{1,9}[.)])\s/u

/**
 * The text of a box as pieces plus the number of empty lines before each piece (the app shows every empty line a
 * box owner typed: one blank line between two blocks is the ordinary gap, each further one an empty line; blank
 * lines before the first and after the last block count in full). Code blocks and list continuations stay whole.
 */
export const splitTextFieldLines = (text: string): { gaps: number; text: string }[] => {
  const lines = text.split('\n')
  const pieces: { gaps: number; text: string }[] = []
  let current: string[] = []
  let gaps = 0
  let fence: string | null = null
  let blank = 0
  let seen = false
  const flush = () => { if (current.length) pieces.push({ gaps, text: current.join('\n') }); current = [] }
  for (const line of lines) {
    const marker = /^\s*(```+|~~~+)/u.exec(line)?.[1]
    if (!fence && !line.trim()) { blank += 1; continue }
    if (blank) {
      const inList = BLOCK_START.test(line) && BLOCK_START.test(current[current.length - 1] ?? '') || /^\s+\S/u.test(line)
      if (!seen) { gaps = blank; blank = 0 } else if (blank > 1 && !inList) {
        flush()
        gaps = blank - 1
        blank = 0
      } else { current.push(...Array<string>(blank).fill('')); blank = 0 }
    }
    seen = true
    if (marker) fence = !fence ? marker : (marker[0] === fence[0] ? null : fence)
    current.push(line)
  }
  flush()
  // Trailing empty lines (the caret line after the last Enter) show in full.
  if (blank && pieces.length) pieces.push({ gaps: blank, text: '' })
  return pieces
}

/** Typed text boxes of one page. `side` boxes belong to the blank page beside the PDF page. */
export const buildTextFields = (
  fields: readonly NoteTextField[],
  geometry: PageGeometry,
  render: RenderInline,
  filter: (field: NoteTextField) => boolean,
): HTMLElement[] => {
  const out: HTMLElement[] = []
  for (const field of fields) {
    if (!filter(field) || !field.text.trim()) continue
    const top = noteTextFieldYOnSheet(field, geometry.height / geometry.width) * geometry.height
    const element = box('vw-field', field.x * geometry.width, top, field.width * geometry.width)
    const size = field.fontSize * geometry.width / REFERENCE
    element.style.fontSize = `${size}px`
    element.style.color = color(field.color, '#20222b')
    if (field.bold) element.style.fontWeight = '700'
    for (const piece of splitTextFieldLines(field.text)) {
      for (let n = 0; n < piece.gaps; n += 1) {
        const gap = document.createElement('div')
        gap.className = 'vw-gap'
        gap.setAttribute('aria-hidden', 'true')
        element.append(gap)
      }
      if (piece.text) element.append(render(piece.text))
    }
    out.push(element)
  }
  return out
}

/** Placed links to other notes: inert badges (a link target is a path in the owner's vault). */
export const buildNoteLinks = (
  links: readonly NoteLinkRecord[],
  geometry: PageGeometry,
  filter: (link: NoteLinkRecord) => boolean,
): HTMLElement[] => links.filter(filter).map((link) => {
  const top = (link.aspect && link.aspect > 0 ? link.y * link.aspect * geometry.width : link.y * geometry.height)
  const element = box('vw-notelink', link.x * geometry.width, top)
  element.title = link.targetPath
  if (link.style !== 'text') {
    const icon = svgElement('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': 'true' })
    icon.append(svgElement('path', { d: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }))
    element.append(icon)
  }
  if (link.style !== 'symbol') element.append(document.createTextNode(link.label || link.targetPath.replace(/^.*\//u, '').replace(/\.[^.]+$/u, '')))
  return element
})

const angleBetween = (a: [number, number], b: [number, number], c: [number, number], width: number, height: number) => {
  const v1 = [(a[0] - b[0]) * width, (a[1] - b[1]) * height]
  const v2 = [(c[0] - b[0]) * width, (c[1] - b[1]) * height]
  const dot = v1[0] * v2[0] + v1[1] * v2[1]
  const norm = Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1])
  if (!norm) return 0
  return Math.acos(Math.max(-1, Math.min(1, dot / norm))) * 180 / Math.PI
}

const pointPairs = (value: unknown): Array<[number, number]> => (
  Array.isArray(value) ? value.flatMap((entry) => (Array.isArray(entry) && entry.length >= 2 ? [[num(entry[0]), num(entry[1])] as [number, number]] : [])) : []
)

/** Study annotations (callouts, stamps, legends, reference pictures, freehand marks, measurements) of one page. */
export const buildAnnotations = (list: readonly Annotation[], pageNumber: number, geometry: PageGeometry): HTMLElement | null => {
  const items = list.filter((item) => item.kind !== 'terms' && num(item.page, 1) === pageNumber)
  if (!items.length) return null
  const { width, height } = geometry
  const unit = width / REFERENCE
  const layer = document.createElement('div')
  layer.className = 'vw-annotations'
  const canvas = svgElement('svg', { class: 'vw-annotation-svg', viewBox: `0 0 ${width} ${height}`, width, height })
  canvas.setAttribute('aria-hidden', 'true')
  layer.append(canvas)
  for (const item of items) {
    switch (item.kind) {
      case 'stroke': {
        const pts = pointPairs(item.pts)
        if (pts.length < 1) break
        const path = svgElement('polyline', {
          points: pts.map(([x, y]) => `${x * width},${y * height}`).join(' '),
          fill: 'none',
          stroke: color(item.color, '#facc15'),
          'stroke-width': num(item.width, 18) * unit,
          'stroke-opacity': num(item.opacity, 0.4),
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        })
        canvas.append(path)
        break
      }
      case 'measure': {
        const pts = pointPairs(item.pts)
        if (pts.length < 2) break
        const stroke = color(item.color, '#dc2626')
        canvas.append(svgElement('polyline', { points: pts.map(([x, y]) => `${x * width},${y * height}`).join(' '), fill: 'none', stroke, 'stroke-width': 2 * unit, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))
        for (const [x, y] of pts) canvas.append(svgElement('circle', { cx: x * width, cy: y * height, r: 3.5 * unit, fill: stroke }))
        if (item.mode === 'angle' && pts.length >= 3) {
          const label = box('vw-measure', pts[1][0] * width + 8 * unit, pts[1][1] * height - 18 * unit)
          label.style.fontSize = `${13 * unit}px`
          label.style.color = stroke
          label.textContent = `${angleBetween(pts[0], pts[1], pts[2], width, height).toFixed(1)}°`
          layer.append(label)
        }
        break
      }
      case 'callout': {
        const stroke = color(item.color, '#1d4ed8')
        const ax = num(item.ax, 0.5) * width
        const ay = num(item.ay, 0.5) * height
        const lx = num(item.lx, num(item.ax, 0.5)) * width
        const ly = num(item.ly, num(item.ay, 0.5)) * height
        canvas.append(svgElement('line', { x1: ax, y1: ay, x2: lx, y2: ly, stroke, 'stroke-width': 1.6 * unit }))
        canvas.append(svgElement('circle', { cx: ax, cy: ay, r: 4 * unit, fill: stroke }))
        const label = box('vw-callout', lx, ly)
        label.style.borderColor = stroke
        label.style.color = stroke
        label.style.fontSize = `${14 * unit}px`
        const number = num(item.num, 0)
        label.textContent = `${number ? `${number} ` : ''}${typeof item.text === 'string' ? item.text : ''}`.trim()
        layer.append(label)
        break
      }
      case 'stamp': {
        const stamp = stampById(typeof item.stamp === 'string' ? item.stamp : '')
        if (!stamp) break
        const element = box('vw-stamp', num(item.x, 0.5) * width, num(item.y, 0.5) * height)
        element.style.fontSize = `${num(item.size, 24) * unit}px`
        element.style.color = stamp.color
        element.textContent = stamp.glyph
        layer.append(element)
        break
      }
      case 'legend': {
        const names = (item.names && typeof item.names === 'object' ? item.names : {}) as Record<string, unknown>
        const rows = Object.entries(names).flatMap(([id, name]) => {
          const stamp = stampById(id)
          return stamp && typeof name === 'string' && name ? [{ stamp, name }] : []
        })
        if (!rows.length) break
        const element = box('vw-legend', num(item.x, 0.6) * width, num(item.y, 0.05) * height)
        element.style.fontSize = `${13 * unit}px`
        for (const row of rows) {
          const line = document.createElement('div')
          const glyph = document.createElement('span')
          glyph.textContent = row.stamp.glyph
          glyph.style.color = row.stamp.color
          line.append(glyph, document.createTextNode(` ${row.name}`))
          element.append(line)
        }
        layer.append(element)
        break
      }
      case 'image': {
        const src = typeof item.src === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/u.test(item.src) ? item.src : ''
        if (!src) break
        const w = num(item.w, 0.4) * width
        const image = document.createElement('img')
        image.className = 'vw-annotation-image'
        image.alt = typeof item.title === 'string' ? item.title : ''
        image.src = src
        image.style.left = `${num(item.x, 0.1) * width}px`
        image.style.top = `${num(item.y, 0.1) * height}px`
        image.style.width = `${w}px`
        image.style.opacity = String(num(item.opacity, 1))
        layer.append(image)
        break
      }
      default:
        break
    }
  }
  return layer
}

/** A darker shade of a `#rrggbb` mark colour, for the underline. */
const darken = (hex: string) => {
  const value = /^#([\da-f]{6})$/iu.exec(hex)?.[1]
  if (!value) return '#c48a12'
  const channel = (at: number) => Math.round(Number.parseInt(value.slice(at, at + 2), 16) * 0.7).toString(16).padStart(2, '0')
  return `#${channel(0)}${channel(2)}${channel(4)}`
}

/**
 * Highlights and underlines anchored to quoted text, as drawings that fill the page. They go between the page bitmap
 * and the layer: the layer is scaled with a transform, and a colour inside it would not blend with the page.
 * `points` are in layout px.
 */
export const buildPdfMarkLayers = (
  shapes: ReadonlyArray<{ kind: 'highlight' | 'underline'; color?: string; points: Array<[number, number]> }>,
  geometry: PageGeometry,
  tones: PdfPageTones | null,
): SVGElement[] => {
  const layers = new Map<PdfMarkLook | null, SVGElement>()
  const layerOf = (look: PdfMarkLook | null) => {
    const known = layers.get(look)
    if (known) return known
    const svg = svgElement('svg', { class: 'vw-pdf-marks', viewBox: `0 0 ${geometry.width} ${geometry.height}`, preserveAspectRatio: 'none' })
    svg.setAttribute('aria-hidden', 'true')
    if (look) {
      // The page's policy forbids a style attribute set as text; the CSSOM is allowed.
      svg.style.mixBlendMode = look.blend
      svg.style.opacity = String(look.alpha)
    }
    layers.set(look, svg)
    return svg
  }
  for (const shape of shapes) {
    if (shape.kind === 'underline') {
      const [a, b] = [shape.points[0], shape.points[1]]
      layerOf(null).append(svgElement('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: shape.color ? darken(shape.color) : '#c48a12', 'stroke-width': 1.6 }))
    } else {
      const look = pdfMarkLook(tones, shape.points.map(([x, y]) => [x / geometry.width, y / geometry.height] as const) as unknown as PdfMarkCorners)
      layerOf(look).append(svgElement('polygon', { points: shape.points.map(([x, y]) => `${x},${y}`).join(' '), fill: shape.color ?? PDF_MARK_DEFAULT_FILL }))
    }
  }
  return [...layers.values()]
}

/** A picture placed on the sheet (a pasted worksheet picture): x and width are fractions of the page width, y is in page widths (`top` replaces it when a section unfold moved the picture). */
export const buildFloatingPicture = (info: PictureInfo, url: string, geometry: PageGeometry, top?: number): HTMLElement | null => {
  const placement = info.placement
  if (!placement) return null
  const width = placement.width * geometry.width
  const element = box('vw-float', placement.x * geometry.width, (top ?? placement.y) * geometry.width, width)
  const image = document.createElement('img')
  image.src = url
  image.alt = info.title
  image.decoding = 'async'
  image.draggable = false
  element.append(image)
  return element
}

/** Sandboxed frame for an imported (OneNote) page: no scripts, no network, no same-origin access. */
export const buildSandboxedHtml = (html: string): HTMLIFrameElement => {
  const frame = document.createElement('iframe')
  frame.className = 'vw-html-frame'
  frame.setAttribute('sandbox', '')
  frame.setAttribute('referrerpolicy', 'no-referrer')
  frame.setAttribute('loading', 'lazy')
  frame.title = 'Importierte Seite'
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; font-src data:">'
  frame.srcdoc = `<!doctype html><meta charset="utf-8">${policy}<base target="_blank">${html}`
  return frame
}
