import { intersect, windowOf, type Box, type PlaneMap } from './geometry'
import { AREA_SKIP, areaSourceOf, type AreaSource } from './sources'

/**
 * A styled copy of the part of a sheet that lies in an area.
 *
 * The copy is later drawn as an SVG picture, where the app's stylesheets do not apply: every style that matters is
 * written on the element itself, with the sizes the page really has, so text wraps and sits exactly as on screen.
 * Blocks outside the area keep their box and lose their content. Canvases and pictures become jobs that paint their
 * part afresh.
 */

/** Things on the sheet that are controls, cursors or hints, not part of the note. */
const CHROME = [
  'script', 'style', 'template', '.katex-mathml', '[data-snapshot="hide"]',
  '.cm-cursorLayer', '.cm-selectionLayer', '.cm-cursor', '.cm-dropCursor', '.cm-tooltip', '.cm-panels', '.cm-table-toolbar-host',
  '.lw-ink-section-control', '.lw-ink-section-guide', '.lw-ink-section-merge-key', '.lw-ink-section-width-slot', '.lw-ink-section-height-slot',
  '.note-text-field-move', '.note-text-field-resize', '.note-text-field-toolbar', '.pdf-note-page-label', '.paper-view-hud',
  '.sheet-image-bar', '.sheet-image-handle', '.live-pen-layer', '.ai-area-overlay', '[role="toolbar"]', '[role="dialog"]',
].join(',')
/** Of the ink board only the ink and the section bands belong to the note. */
const BOARD = '.lw-drawing-board'
const BOARD_CONTENT = '.lw-tablet-canvas-committed, .lw-ink-sections, .lw-ink-section-titles'

const INHERITED = [
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant', 'font-feature-settings', 'font-variation-settings', 'font-kerning',
  'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-align-last', 'text-indent', 'text-transform', 'text-shadow', 'text-rendering', 'text-underline-offset',
  'white-space', 'overflow-wrap', 'word-break', 'line-break', 'hyphens', 'tab-size', 'direction', 'visibility', 'list-style-type', 'list-style-position',
  'border-collapse', 'border-spacing', 'caption-side', 'image-rendering', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-opacity', 'text-anchor', 'paint-order', '-webkit-text-fill-color', '-webkit-font-smoothing',
]
const OWN = [
  'display', 'position', 'box-sizing', 'width', 'height', 'float', 'clear', 'z-index', 'zoom', 'opacity', 'overflow-x', 'overflow-y', 'vertical-align', 'unicode-bidi',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-origin', 'background-clip', 'box-shadow',
  'transform', 'translate', 'rotate', 'scale', 'filter', 'mix-blend-mode', 'isolation', 'clip-path', 'mask-image', 'mask-size', 'mask-position', 'mask-repeat', 'object-fit', 'object-position',
  'flex-direction', 'flex-wrap', 'align-items', 'align-content', 'align-self', 'justify-content', 'justify-items', 'justify-self', 'order', 'row-gap', 'column-gap',
  'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-auto-columns', 'grid-auto-rows', 'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end',
  'column-count', 'column-width', 'text-decoration-line', 'text-overflow', 'table-layout', 'stroke-dashoffset', 'vector-effect', 'stop-color', 'stop-opacity',
  '-webkit-line-clamp', '-webkit-box-orient',
]
const SIDES = ['top', 'right', 'bottom', 'left'] as const
/** Tags whose own layout the styles cannot give to a plain box. */
const KEPT_TAGS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col', 'ol', 'ul', 'li', 'br', 'wbr'])
const KEPT_ATTRIBUTES = ['colspan', 'rowspan', 'span', 'start', 'reversed', 'value']
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
/** Characters XML does not allow; one of them would make the whole picture unreadable. */
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu

export type PaintJob = { image: HTMLElement; run: (scale: number) => Promise<string | null>; required: boolean }
export type SheetCopy = { node: HTMLElement; jobs: PaintJob[]; families: Set<string>; texts: Array<() => string> }

type Context = { map: PlaneMap; area: Box; doc: Document; base: (tag: string) => CSSStyleDeclaration; jobs: PaintJob[]; families: Set<string>; texts: Array<() => string> }

/** Initial styles per tag, read in an empty page where none of the app's rules apply. */
const makeBaseline = () => {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
  document.body.append(frame)
  const inner = frame.contentDocument as Document
  const view = frame.contentWindow as Window
  const cache = new Map<string, CSSStyleDeclaration>()
  return {
    styleOf: (tag: string) => {
      let style = cache.get(tag)
      if (!style) {
        const element = inner.createElement(tag)
        inner.body.append(element)
        style = view.getComputedStyle(element)
        cache.set(tag, style)
      }
      return style
    },
    dispose: () => frame.remove(),
  }
}

const zoomOf = (element: Element) => (element as Element & { currentCSSZoom?: number }).currentCSSZoom ?? 1

const boxOf = (element: Element, map: PlaneMap): Box => {
  const bounds = element.getBoundingClientRect()
  const zoom = zoomOf(element)
  const size = map.rotation % 90 !== 0 && element instanceof HTMLElement ? { width: element.offsetWidth * zoom, height: element.offsetHeight * zoom } : null
  return map.elementBox(bounds, size)
}

const hasSize = (value: string) => value !== '' && value !== 'auto'

/** The sides whose margin is `auto` (a centred column, for one). The computed style reports those as 0px. */
const autoMargins = (element: Element) => {
  const map = element.computedStyleMap()
  return SIDES.filter((side) => map.get(`margin-${side}`)?.toString() === 'auto')
}

const writeStyle = (target: HTMLElement | SVGElement, style: CSSStyleDeclaration, parent: CSSStyleDeclaration | null, base: CSSStyleDeclaration, plain: CSSStyleDeclaration, auto: readonly string[] = []) => {
  const out: string[] = []
  for (const name of INHERITED) {
    const value = style.getPropertyValue(name)
    if (!value) continue
    if (name === '-webkit-text-fill-color') { if (value !== style.color) out.push(`${name}:${value}`); continue }
    // The tag's own rule (a table cell's alignment, say) would win over what the parent hands down.
    if (!parent || value !== parent.getPropertyValue(name) || base.getPropertyValue(name) !== plain.getPropertyValue(name)) out.push(`${name}:${value}`)
  }
  for (const name of OWN) {
    const value = style.getPropertyValue(name)
    if (!value || (value === base.getPropertyValue(name) && name !== 'width' && name !== 'height')) continue
    if ((name === 'width' || name === 'height') && !hasSize(value)) continue
    // Where the box really is does not depend on a scroll position inside the picture.
    out.push(`${name}:${name === 'position' && value === 'sticky' ? 'relative' : value}`)
  }
  for (const side of SIDES) {
    if (style.getPropertyValue(`border-${side}-style`) !== 'none') out.push(`border-${side}-color:${style.getPropertyValue(`border-${side}-color`)}`)
  }
  if (style.position === 'absolute' || style.position === 'relative') {
    const { left, top, right, bottom } = style
    if (hasSize(left)) out.push(`left:${left}`)
    else if (hasSize(right)) out.push(`right:${right}`)
    if (hasSize(top)) out.push(`top:${top}`)
    else if (hasSize(bottom)) out.push(`bottom:${bottom}`)
    // A box centred between its two sides needs both of them.
    if (style.position === 'absolute' && auto.includes('left') && hasSize(left) && hasSize(right)) out.push(`right:${right}`)
    if (style.position === 'absolute' && auto.includes('top') && hasSize(top) && hasSize(bottom)) out.push(`bottom:${bottom}`)
  }
  for (const side of auto) out.push(`margin-${side}:auto`)
  if (style.transform !== 'none' || style.rotate !== 'none' || style.scale !== 'none') out.push(`transform-origin:${style.transformOrigin}`)
  if (style.textDecorationLine !== 'none') out.push(`text-decoration-color:${style.textDecorationColor}`, `text-decoration-style:${style.textDecorationStyle}`, `text-decoration-thickness:${style.getPropertyValue('text-decoration-thickness')}`)
  // The used sizes are final: nothing may grow or shrink a second time.
  out.push('flex:0 0 auto', 'min-width:0', 'min-height:0', 'max-width:none', 'max-height:none')
  target.setAttribute('style', out.join(';'))
}

const percent = (value: number) => `${(value * 100).toFixed(5)}%`

/** The job that paints one canvas or picture, placed inside `holder` (a box as large as `frame`). */
const addWindow = (context: Context, holder: HTMLElement, frame: Box, paint: (window: { left: number; top: number; width: number; height: number }, width: number, height: number) => Promise<HTMLCanvasElement | null>, options: { box?: Box; required?: boolean } = {}) => {
  const hit = intersect(options.box ?? frame, context.area)
  const window = hit && windowOf(frame, hit)
  if (!hit || !window) return
  const placed = windowOf(options.box ?? frame, hit)!
  const image = context.doc.createElement('img')
  image.setAttribute('style', `position:absolute;display:block;margin:0;padding:0;border:0;max-width:none;max-height:none;left:${percent(placed.left)};top:${percent(placed.top)};width:${percent(placed.width)};height:${percent(placed.height)}`)
  holder.append(image)
  context.jobs.push({
    image,
    required: options.required !== false,
    run: async (scale) => {
      const canvas = await paint(window, Math.max(1, Math.round(hit.width * scale)), Math.max(1, Math.round(hit.height * scale)))
      if (!canvas) return null
      const url = canvas.toDataURL('image/png')
      canvas.width = 0
      canvas.height = 0
      return url
    },
  })
}

const freshCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

const cloneCanvas = (element: HTMLCanvasElement, style: CSSStyleDeclaration, holder: HTMLElement, context: Context) => {
  const source = areaSourceOf(element)
  if (source === AREA_SKIP) return false
  const own = boxOf(element, context.map)
  if (source) {
    const frameElement = source.frame()
    if (!frameElement) return false
    const frame = boxOf(frameElement, context.map)
    if (source.whole) holder.style.cssText += ';left:0;top:0;width:100%;height:100%;visibility:visible'
    addWindow(context, holder, frame, source.paint, { box: source.whole ? frame : own })
    addText(source, frame, context)
    return true
  }
  if (style.visibility === 'hidden' || !element.width || !element.height) return false
  addWindow(context, holder, own, (window, width, height) => {
    const canvas = freshCanvas(width, height)
    canvas.getContext('2d')?.drawImage(element, window.left * element.width, window.top * element.height, window.width * element.width, window.height * element.height, 0, 0, width, height)
    return Promise.resolve(canvas)
  })
  return true
}

const addText = (source: AreaSource, frame: Box, context: Context) => {
  const window = source.text && windowOf(frame, context.area)
  if (window) context.texts.push(() => source.text?.(window) ?? '')
}

const readAsDataUrl = async (url: string): Promise<string | null> => {
  if (url.startsWith('data:')) return url
  try {
    const blob = await (await fetch(url)).blob()
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
  } catch { return null }
}

const cloneImage = (element: HTMLImageElement, style: CSSStyleDeclaration, context: Context): HTMLElement | null => {
  if (!element.complete || !element.currentSrc) return null
  const box = boxOf(element, context.map)
  const image = context.doc.createElement('img')
  context.jobs.push({
    image,
    required: true,
    run: async (scale) => {
      const natural = { width: element.naturalWidth || box.width, height: element.naturalHeight || box.height }
      // At most the pixels the picture can show here; never more than the file has, unless it is a vector file.
      const wanted = Math.max(box.width / natural.width, box.height / natural.height) * scale
      const factor = /^data:image\/svg|\.svg(?:$|[?#])/iu.test(element.currentSrc) ? wanted : Math.min(1, wanted * 1.5)
      const canvas = freshCanvas(Math.max(1, Math.round(natural.width * factor)), Math.max(1, Math.round(natural.height * factor)))
      const paint = canvas.getContext('2d')
      if (paint) {
        paint.imageSmoothingQuality = 'high'
        paint.drawImage(element, 0, 0, canvas.width, canvas.height)
        try { return canvas.toDataURL('image/png') } catch { /* a picture from another origin: read the file itself */ }
      }
      return readAsDataUrl(element.currentSrc)
    },
  })
  return image
}

/** An imported page shown in a script-free frame: printed again by the app's export window, like in a PDF export. */
const cloneFrame = (element: HTMLIFrameElement, holder: HTMLElement, context: Context) => {
  const html = element.srcdoc
  const own = boxOf(element, context.map)
  if (!html) return
  addWindow(context, holder, own, async (window, width, height) => {
    const render = globalThis.window.fanotes?.renderNoteHtmlToPdf
    if (!render) return null
    const { exportHtmlWorksheetPage } = await import('../noteExport/worksheetExport')
    const pageWidth = Number.parseFloat(element.style.width) || element.offsetWidth
    const page = await exportHtmlWorksheetPage({ title: '', pageWidth, pageHeight: Number.parseFloat(element.style.height) || element.offsetHeight, textBoxes: [], highlights: [] } as unknown as Parameters<typeof exportHtmlWorksheetPage>[0], html, pageWidth, render)
    if (!page) return null
    const bitmap = await createImageBitmap(new Blob([page.bytes as BlobPart], { type: page.mime }))
    const canvas = freshCanvas(width, height)
    const paint = canvas.getContext('2d')
    if (paint) {
      paint.imageSmoothingQuality = 'high'
      paint.drawImage(bitmap, window.left * bitmap.width, window.top * bitmap.height, window.width * bitmap.width, window.height * bitmap.height, 0, 0, width, height)
    }
    bitmap.close()
    return canvas
  })
}

/** Generated content with plain text or an empty box; anything else (counters, pictures) is decoration. */
const pseudoText = (content: string): string | null => {
  if (!content || content === 'none' || content === 'normal') return null
  const parts = content.match(/"(?:[^"\\]|\\.)*"/gu)
  if (!parts) return null
  return parts.map((part) => part.slice(1, -1).replace(/\\(["\\])/gu, '$1')).join('')
}

const addPseudo = (element: Element, which: '::before' | '::after', parent: CSSStyleDeclaration, clone: HTMLElement, context: Context) => {
  const style = getComputedStyle(element, which)
  const text = pseudoText(style.content)
  if (text === null || style.display === 'none') return
  const node = context.doc.createElement('span')
  writeStyle(node, style, parent, context.base('span'), context.base('div'))
  node.textContent = text.replace(INVALID_XML, '')
  if (text) context.families.add(style.fontFamily)
  if (which === '::before') clone.prepend(node)
  else clone.append(node)
}

const boardKeeps = (element: Element) => element.matches(BOARD_CONTENT) || element.querySelector(BOARD_CONTENT) !== null

const cloneElement = (element: Element, parent: CSSStyleDeclaration | null, context: Context): Element | null => {
  if (element.matches(CHROME)) return null
  const board = element.closest(BOARD)
  if (board && board !== element && !element.closest(BOARD_CONTENT) && !boardKeeps(element)) return null
  const style = getComputedStyle(element)
  const shownForCopy = element.getAttribute('data-snapshot') === 'show'
  if ((style.display === 'none' && !shownForCopy) || style.position === 'fixed') return null

  if (element instanceof SVGElement) {
    const clone = context.doc.createElementNS(SVG_NAMESPACE, element.localName) as SVGElement
    for (const attribute of element.attributes) {
      if (/^on|^style$|^class$|^id$/iu.test(attribute.name) && attribute.name !== 'id') continue
      if (/^(?:xlink:)?href$/iu.test(attribute.name) && !/^#|^data:/iu.test(attribute.value)) continue
      clone.setAttribute(attribute.name, attribute.value)
    }
    const base = context.base('div')
    if (element.localName === 'svg') writeStyle(clone, style, parent, base, base)
    else clone.setAttribute('style', INHERITED.concat('opacity', 'transform', 'stop-color').flatMap((name) => { const value = style.getPropertyValue(name); return value && (!parent || parent.getPropertyValue(name) !== value) ? [`${name}:${value}`] : [] }).join(';'))
    for (const child of element.childNodes) {
      if (child instanceof Element) { const next = cloneElement(child, style, context); if (next) clone.append(next) }
      else if (child.nodeType === Node.TEXT_NODE && child.textContent) clone.append(child.textContent.replace(INVALID_XML, ''))
    }
    return clone
  }
  if (!(element instanceof HTMLElement)) return null

  const tag = element.localName
  const inline = style.display === 'inline' || style.display === 'contents'
  const box = inline ? null : boxOf(element, context.map)
  const outside = Boolean(box && box.width > 0 && box.height > 0 && !intersect(box, context.area))

  if (element instanceof HTMLImageElement) {
    const image = outside ? context.doc.createElement('div') : cloneImage(element, style, context) ?? context.doc.createElement('div')
    const base = context.base('div')
    writeStyle(image, style, parent, base, base, autoMargins(element))
    if (image.localName === 'div' && inline) image.style.display = 'inline-block'
    if (inline) { image.style.width = `${element.offsetWidth}px`; image.style.height = `${element.offsetHeight}px` }
    return image
  }

  const kept = KEPT_TAGS.has(tag)
  const name = kept ? tag : inline ? 'span' : 'div'
  const clone = context.doc.createElement(name)
  if (kept) for (const attribute of KEPT_ATTRIBUTES) { const value = element.getAttribute(attribute); if (value !== null) clone.setAttribute(attribute, value) }
  writeStyle(clone, style, parent, context.base(name), context.base('div'), autoMargins(element))
  if (shownForCopy && style.display === 'none') clone.style.display = 'block'

  if (element instanceof HTMLCanvasElement) return cloneCanvas(element, style, clone, context) ? clone : null
  if (outside && !style.display.startsWith('table') && !style.transform.startsWith('matrix') && !hasOverflowInside(element, context)) return clone
  if (element instanceof HTMLIFrameElement) { cloneFrame(element, clone, context); return clone }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement || element instanceof HTMLSelectElement) {
    const toggle = element instanceof HTMLInputElement && /^(?:checkbox|radio)$/u.test(element.type)
    const value = toggle ? (element.checked ? '✓' : '') : element instanceof HTMLSelectElement ? element.selectedOptions[0]?.text ?? '' : element.value
    clone.textContent = value.replace(INVALID_XML, '')
    if (toggle) clone.style.cssText += ';border:1px solid currentColor;border-radius:3px;box-sizing:border-box;font-size:.8em;line-height:1;text-align:center;overflow:hidden'
    else { clone.style.whiteSpace = element instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre'; clone.style.overflow = 'hidden' }
    if (inline || style.display === 'inline-block') { clone.style.display = 'inline-block'; clone.style.width = style.width; clone.style.height = style.height }
    if (value) context.families.add(style.fontFamily)
    return clone
  }

  // A part scrolled inside its own box shows its scrolled position.
  let host: HTMLElement = clone
  if (element.scrollLeft || element.scrollTop) {
    host = context.doc.createElement('div')
    const flex = /flex|grid/u.test(style.display)
    host.setAttribute('style', `position:relative;left:${-element.scrollLeft}px;top:${-element.scrollTop}px;${flex ? `display:${style.display};width:100%;height:100%` : ''}`)
    clone.append(host)
  }
  for (const child of element.childNodes) {
    if (child instanceof Element) {
      const next = cloneElement(child, style, context)
      if (next) host.append(next)
    } else if (child.nodeType === Node.TEXT_NODE && child.textContent) {
      host.append(child.textContent.replace(INVALID_XML, ''))
      if (child.textContent.trim()) context.families.add(style.fontFamily)
    }
  }
  addPseudo(element, '::before', style, host, context)
  addPseudo(element, '::after', style, host, context)
  return clone
}

/** Whether something positioned inside a block reaches the area although the block itself does not. */
const hasOverflowInside = (element: HTMLElement, context: Context) => {
  if (element.childElementCount === 0 || getComputedStyle(element).overflowY !== 'visible') return false
  for (const child of element.children) if (intersect(boxOf(child, context.map), context.area)) return true
  return false
}

/** Copies the sheet (`.paper-sheet-plane`) synchronously; what has to be painted or read afterwards is in `jobs`. */
export const copySheet = (plane: HTMLElement, map: PlaneMap, area: Box): SheetCopy => {
  const baseline = makeBaseline()
  try {
    const context: Context = { map, area, doc: document.implementation.createHTMLDocument(''), base: baseline.styleOf, jobs: [], families: new Set(), texts: [] }
    const node = cloneElement(plane, null, context) as HTMLElement | null
    if (!node) throw new Error('sheet')
    // The caller places and turns the sheet itself.
    node.style.cssText += ';position:absolute;left:0;top:0;margin:0;transform:none;rotate:none;translate:none'
    return { node, jobs: context.jobs, families: context.families, texts: context.texts }
  } finally { baseline.dispose() }
}
