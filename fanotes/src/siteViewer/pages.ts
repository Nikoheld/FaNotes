// Builds the pages of a note for the website viewer: a text/handwriting sheet, the pages of a PDF note with their ink,
// text boxes, annotations and side pages, or a writing project. Everything runs in the browser on bytes the user opened.
import { annotationsHaveContent } from '../../electron/noteAnnotation.mjs'
import { readSavedInkStrokes } from '../lib/inkDocument'
import { savedPdfSheetFrame, type PdfSheetFrame } from '../lib/pdfInkSheet'
import { pdfMarkPieces } from '../lib/pdfMarkGeometry'
import { readPdfPageTones } from '../lib/pdfMarkPaint'
import { isPaperStyle } from '../lib/paperStyles'
import type { PaperStyle } from '../types'
import { Box, dpr, type PageItem } from './box'
import { buildAnnotations, buildFloatingPicture, buildNoteLinks, buildPdfMarkLayers, buildSandboxedHtml, buildTextFields, type RenderInline } from './layers'
import { cleanHtml, imageSourcesOf, isSafeImageData, placeWorksheetMarkers, prepareText, renderText, sheetImageSource, worksheetMarkerIds } from './markdown'
import { ENTRY_CAPS, sniffImage, type PictureInfo, type ViewerNote } from './note'
import { openPdf, pageAspect, paintPdfPage, pdfPageBlob, type PdfDocument, type PdfPage, type PdfPainter } from './pdf'
import { INK_SMOOTHING, adoptConstructionLayers, buildViewInk, paintPaper, paintStrokes, type ViewInk, type ViewStroke } from './ink'
import { ART_SYMBOL_PATHS } from './symbols'
import { buildStory } from './story'

export type PageContext = {
  note: ViewerNote
  language: 'de' | 'en'
  allowRemoteImages: boolean
  t: (source: string, vars?: Record<string, string | number>) => string
  /** A blob URL the viewer revokes when the note is closed. */
  url: (data: Uint8Array | Blob, mime: string) => string
  renderInline: RenderInline
  /** Something could not be shown; the viewer then offers preview.pdf. */
  problem: (message: string) => void
  blockedRemoteImages: { count: number }
}

const REFERENCE_WIDTH = 820
const PAGE_BORDER = 1
const SYMBOL_IDS = new Set<string>(Object.keys(ART_SYMBOL_PATHS))
const BRUSH_IDS = new Set<string>(['fineliner', 'pencil', 'marker', 'paintbrush', 'calligraphy', 'highlighter', 'watercolor', 'spray', 'fill'])
const EFFECT_IDS = new Set<string>(['solid', 'rainbow', 'aurora', 'sunset', 'ocean', 'gold', 'silver', 'neon'])

const parseStrokes = (value: unknown) => readSavedInkStrokes(value, '#20222b', { clampToSheet: false }, {
  symbolIds: SYMBOL_IDS,
  brushIds: BRUSH_IDS,
  effectIds: EFFECT_IDS,
}) as unknown as ViewStroke[]

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

// ---- pictures ------------------------------------------------------------------------------------------------------

type PictureMarks = Pick<PictureInfo, 'textBoxes' | 'highlights'>

const hasMarks = (marks: PictureMarks, page: number) => (
  marks.textBoxes.some((box) => box.page === page && box.text.trim()) || marks.highlights.some((mark) => mark.page === page)
)

/** The picture's own text boxes and highlights drawn into it, so a placed or inline picture shows them. */
const bakeMarks = (canvas: HTMLCanvasElement, marks: PictureMarks, page: number) => {
  const context = canvas.getContext('2d')
  if (!context) return
  const { width, height } = canvas
  for (const mark of marks.highlights) {
    if (mark.page !== page) continue
    context.save()
    context.globalAlpha = 0.45
    context.globalCompositeOperation = 'multiply'
    context.fillStyle = mark.color
    context.fillRect(mark.x * width, mark.y * height, mark.width * width, mark.height * height)
    context.restore()
  }
  for (const box of marks.textBoxes) {
    if (box.page !== page || !box.text.trim()) continue
    const size = Math.max(8, box.fontSize * width / 900)
    context.save()
    context.font = `${size}px "Segoe UI", "Noto Sans", sans-serif`
    context.fillStyle = '#20222b'
    context.textBaseline = 'top'
    const maxWidth = Math.max(20, box.width * width)
    let y = box.y * height
    for (const paragraph of box.text.split('\n')) {
      let line = ''
      for (const word of paragraph.split(' ')) {
        const next = line ? `${line} ${word}` : word
        if (line && context.measureText(next).width > maxWidth) {
          context.fillText(line, box.x * width, y)
          y += size * 1.3
          line = word
        } else line = next
      }
      context.fillText(line, box.x * width, y)
      y += size * 1.3
    }
    context.restore()
  }
}

const canvasBlob = (canvas: HTMLCanvasElement): Promise<Blob | null> => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))

/** One URL per page of a picture worksheet (an image has one, a PDF worksheet one per page). Never throws. */
const pictureUrls = async (ctx: PageContext, info: PictureInfo): Promise<string[]> => {
  try {
    const bytes = await ctx.note.read(info.entry, ENTRY_CAPS.picture)
    if (info.kind === 'image') {
      const mime = sniffImage(bytes)
      if (!mime) {
        ctx.problem(`Bild ${info.id}`)
        return []
      }
      if (!hasMarks(info, 1)) return [ctx.url(bytes, mime)]
      const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }))
      const scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
      const canvas = el('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      bakeMarks(canvas, info, 1)
      const blob = await canvasBlob(canvas)
      return blob ? [ctx.url(blob, 'image/png')] : [ctx.url(bytes, mime)]
    }
    if (info.kind === 'pdf') {
      const document = await openPdf(bytes)
      const urls: string[] = []
      for (let number = 1; number <= Math.min(document.numPages, 80); number += 1) {
        const page = await document.getPage(number)
        const canvas = el('canvas')
        const painter = paintPdfPage(canvas, page, 1000, 1)
        if (!(await painter.done)) continue
        bakeMarks(canvas, info, number)
        const blob = await canvasBlob(canvas)
        if (blob) urls.push(ctx.url(blob, 'image/png'))
      }
      await document.destroy().catch(() => undefined)
      return urls
    }
  } catch {
    ctx.problem(`Bild ${info.id}`)
  }
  return []
}

// ---- Markdown images -----------------------------------------------------------------------------------------------

const decodePath = (source: string) => {
  try { return decodeURIComponent(source) } catch { return source }
}

const archiveCandidates = (source: string): string[] => {
  const cleaned = decodePath(source).replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/^\/+/u, '')
  if (!cleaned || cleaned.split('/').includes('..')) return []
  const out = [cleaned]
  const base = cleaned.slice(cleaned.lastIndexOf('/') + 1)
  for (const folder of ['pictures/', 'files/', 'assets/']) out.push(`${folder}${cleaned}`, `${folder}${base}`)
  return out
}

const resolveImages = async (ctx: PageContext, sources: string[], sheetUrls: Map<string, string>): Promise<Map<string, string>> => {
  const map = new Map<string, string>()
  const names = new Set(ctx.note.entries.map((entry) => entry.name))
  for (const source of sources) {
    const sheet = sheetUrls.get(source)
    if (sheet) { map.set(source, sheet); continue }
    if (source.startsWith('data:')) {
      if (isSafeImageData(source)) map.set(source, source)
      continue
    }
    if (/^https?:\/\//iu.test(source)) {
      if (ctx.allowRemoteImages) map.set(source, source)
      else ctx.blockedRemoteImages.count += 1
      continue
    }
    for (const candidate of archiveCandidates(source)) {
      if (!names.has(candidate)) continue
      try {
        const bytes = await ctx.note.read(candidate, ENTRY_CAPS.picture)
        const mime = sniffImage(bytes)
        if (mime) map.set(source, ctx.url(bytes, mime))
      } catch {
        // The next candidate.
      }
      if (map.has(source)) break
    }
  }
  return map
}

// ---- the sheet (text note, handwriting page) -----------------------------------------------------------------------

const noteHasPlacedContent = (note: ViewerNote) => Boolean(
  note.payload && ((note.payload.textFields?.length ?? 0) > 0 || annotationsHaveContent(note.payload.annotations)),
)

export const buildSheet = async (ctx: PageContext): Promise<PageItem> => {
  const { note, t } = ctx
  const payload = note.payload
  let ink: ViewInk | null = null
  try {
    // Placed pictures are on the same sheet: opening a folded section moves them like the ink (and brings folded ones back).
    const spans = [...note.pictures.values()].flatMap((info) => (
      info.kind === 'image' && info.placement && !info.placement.page
        ? [{ id: info.id, top: info.placement.y, bottom: info.placement.y + (info.aspect ? info.placement.width * info.aspect : 0) }]
        : []
    ))
    ink = payload?.ink ? buildViewInk(payload.ink, payload.paperStyle, spans, payload.textFields ?? []) : null
  } catch (error) {
    ctx.problem(error instanceof Error ? error.message : 'Tinte')
  }
  const inkStrokes = ink && ink.strokes.length ? ink : null
  const width = ink ? Math.max(320, ink.width) : REFERENCE_WIDTH
  const style: PaperStyle | null = ink?.paperStyle ?? (isPaperStyle(payload?.paperStyle) ? payload!.paperStyle! : null)

  // Worksheets: placed pictures float on the sheet, the others sit in the text where their marker is.
  const pictures = [...note.pictures.values()]
  const markerIds = worksheetMarkerIds(note.markdown)
  const placed: Array<{ info: PictureInfo; url: string }> = []
  const sheetUrls = new Map<string, string>()
  const trailing: Array<{ info: PictureInfo; urls: string[] }> = []
  const markerPages = new Map<string, string[]>()
  const worksheetIds = new Set<string>([...(payload?.worksheets ?? []), ...markerIds])
  for (const info of pictures) {
    if (info.kind === 'html') continue
    // A picture with a placement record, a marker or an entry in the note's worksheet list is a worksheet; a plain
    // picture is shown where the text points at it.
    if (!info.hasRecord && !worksheetIds.has(info.id)) continue
    const urls = await pictureUrls(ctx, info)
    if (!urls.length) continue
    if (info.kind === 'image' && info.placement && !info.placement.page) {
      placed.push({ info, url: urls[0] })
      continue
    }
    urls.forEach((url, index) => sheetUrls.set(sheetImageSource(info.id, index + 1), url))
    if (markerIds.includes(info.id)) markerPages.set(info.id, urls.map((_url, index) => sheetImageSource(info.id, index + 1)))
    else trailing.push({ info, urls })
  }
  const withMarkers = placeWorksheetMarkers(note.markdown, (id) => markerPages.get(id) ?? [])
  const prepared = prepareText(withMarkers)
  const images = await resolveImages(ctx, imageSourcesOf(prepared), sheetUrls)
  const fragment = cleanHtml(renderText(prepared, images, ctx.language), { allowRemoteImages: ctx.allowRemoteImages })

  const box = new Box(width, Math.max(ink?.height ?? 0, 480), 'vw-sheet')
  box.layer.style.minHeight = `${ink?.height ?? 0}px`
  const text = el('div', 'vw-text markdown')
  text.append(fragment)
  box.layer.append(text)
  for (const { info, urls } of trailing) {
    const block = el('div', 'vw-trailing')
    for (const url of urls) {
      const image = el('img')
      image.src = url
      image.alt = info.title
      image.decoding = 'async'
      block.append(image)
    }
    box.layer.append(block)
  }
  for (const info of pictures.filter((entry) => entry.kind === 'html' && (entry.hasRecord || worksheetIds.has(entry.id)))) {
    try {
      const html = new TextDecoder().decode(await note.read(info.entry, ENTRY_CAPS.famd))
      const holder = el('div', 'vw-trailing vw-html')
      holder.append(buildSandboxedHtml(html))
      box.layer.append(holder)
    } catch {
      ctx.problem(`Seite ${info.id}`)
    }
  }
  const overlay = el('div', 'vw-overlay')
  box.layer.append(overlay)
  if (!note.markdown.trim() && !inkStrokes && !placed.length && !trailing.length && !noteHasPlacedContent(note)) {
    text.append(el('p', 'vw-empty', t('Diese Notiz ist leer.')))
  }

  const measure = () => Math.max(ink?.height ?? 0, box.layer.offsetHeight, box.layer.scrollHeight, 480)
  let geometryHeight = 0
  const rebuildOverlay = () => {
    const height = measure()
    if (Math.abs(height - geometryHeight) < 0.5 && overlay.childElementCount) return
    geometryHeight = height
    box.resize(width, height)
    overlay.replaceChildren()
    const geometry = { width, height }
    for (const entry of placed) {
      const node = buildFloatingPicture(entry.info, entry.url, geometry, ink?.pictureTops[entry.info.id])
      if (node) overlay.append(node)
    }
    if (ink) {
      for (const band of ink.sections) {
        const node = el('div', `vw-band${band.depth ? ' is-sub' : ''}`)
        node.style.left = `${band.left * width}px`
        node.style.top = `${band.top * ink.height}px`
        node.style.width = `${band.width * width}px`
        node.style.height = `${Math.max(8, (band.bodyTop - band.top) * ink.height)}px`
        if (band.title) node.textContent = band.title
        overlay.append(node)
      }
    }
    if (payload?.textFields?.length) overlay.append(...buildTextFields(ink?.textFields ?? payload.textFields, geometry, ctx.renderInline, (field) => !field.side))
    if (payload?.noteLinks?.length) overlay.append(...buildNoteLinks(payload.noteLinks, geometry, (link) => !link.side))
    if (payload?.annotations?.length) {
      const layer = buildAnnotations(payload.annotations as never, 1, geometry)
      if (layer) overlay.append(layer)
    }
    box.setScale(box.scale)
  }
  const observer = new ResizeObserver(() => { rebuildOverlay(); void repaint() })
  const item: PageItem = {
    el: box.el,
    label: t('Blatt'),
    naturalWidth: width,
    naturalHeight: () => box.height,
    setScale: (scale) => { box.setScale(scale); stale = true },
    paint: async () => { if (stale) await repaint() },
    release: () => { box.base.width = 0; box.ink.width = 0; stale = true },
    dispose: () => observer.disconnect(),
  }
  let stale = true
  async function repaint() {
    stale = false
    const ratio = dpr()
    if (style && style !== 'blank') paintPaper(box.base, style, box.cssWidth, box.cssHeight, ratio)
    else if (box.base.width) box.base.width = 0
    if (inkStrokes) paintStrokes(box.ink, inkStrokes.strokes, box.cssWidth, inkStrokes.height * box.scale, ratio, inkStrokes.width, INK_SMOOTHING)
  }
  queueMicrotask(() => {
    observer.observe(box.layer)
    rebuildOverlay()
  })
  box.layer.addEventListener('load', () => rebuildOverlay(), true)
  return item
}

// ---- PDF notes -----------------------------------------------------------------------------------------------------

type PdfPageInfo = { page: PdfPage; aspect: number }

const mapLimit = async <T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> => {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await work(items[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

const sheetPlace = (width: number, stroke: ViewStroke, fromX: (x: number) => number, fromY: (y: number) => number): ViewStroke => ({
  ...stroke,
  points: stroke.points.map((point) => ({ ...point, x: fromX(point.x), y: fromY(point.y) })),
})

/** Pages of a PDF note: the PDF page, then its blank side page when there is anything on it. */
export const buildPdfRows = async (ctx: PageContext, bytes: Uint8Array): Promise<{ items: PageItem[]; destroy: () => void }> => {
  const { note, t } = ctx
  const document: PdfDocument = await openPdf(bytes)
  const payload = note.payload
  const count = document.numPages
  const infos: PdfPageInfo[] = []
  const frameKind: 'legacy' | 'page' = payload?.pdfFrame === 1 ? 'legacy' : payload?.pdfFrame === 2 ? 'page' : (noteHasInk(payload?.ink) || noteHasPlacedContent(note) ? 'legacy' : 'page')
  const rotation = frameKind === 'legacy' ? 0 : undefined
  const pages = await mapLimit(Array.from({ length: count }, (_unused, index) => index + 1), 24, async (number) => {
    const page = await document.getPage(number)
    return { page, aspect: pageAspect(page, rotation) }
  })
  infos.push(...pages)

  let ink: ViewInk | null = null
  try {
    ink = payload?.ink ? buildViewInk(payload.ink, payload.paperStyle) : null
  } catch (error) {
    ctx.problem(error instanceof Error ? error.message : 'Tinte')
  }
  const strokes = ink?.strokes ?? []
  // Where the pages sat on the sheet the ink was written on: pdfLayout, or the column the other clients guess.
  const nominal = Math.min(900, ink?.width ?? 900)
  const current: PdfSheetFrame = { left: Math.max(0, ((ink?.width ?? nominal) - nominal) / 2), column: nominal, top: 18, gap: 16, border: PAGE_BORDER, sideLeft: null }
  const guessRatios = infos.map((info) => (info.aspect * (nominal - 2 * PAGE_BORDER) + 2 * PAGE_BORDER) / nominal)
  const frame: PdfSheetFrame = ink
    ? savedPdfSheetFrame({ sourceWidth: ink.width, sourceHeight: ink.height, ink: payload?.ink, current, ratios: guessRatios })
    : current
  const border = frame.border
  const W = Math.max(100, frame.column - 2 * border)
  const tops: number[] = []
  let cursor = frame.top
  for (const info of infos) {
    tops.push(cursor + border)
    cursor += info.aspect * W + 2 * border + frame.gap
  }
  const heights = infos.map((info) => info.aspect * W)

  const sideEntries = new Map<number, NonNullable<ViewerNote['sidePages']>['ink'][number]>()
  for (const entry of note.sidePages?.ink ?? []) sideEntries.set(entry.page, entry)
  const fields = payload?.textFields ?? []
  const links = payload?.noteLinks ?? []
  const annotations = (payload?.annotations ?? []) as unknown[]
  const pictureEntries = [...note.pictures.values()].filter((info) => info.placement?.page)
  const pictureUrlCache = new Map<string, Promise<string[]>>()
  const urlsFor = (info: PictureInfo) => {
    if (!pictureUrlCache.has(info.id)) pictureUrlCache.set(info.id, pictureUrls(ctx, info))
    return pictureUrlCache.get(info.id)!
  }

  const strokeRange = strokes.map((stroke) => {
    let low = Infinity
    let high = -Infinity
    for (const point of stroke.points) {
      if (point.y < low) low = point.y
      if (point.y > high) high = point.y
    }
    return [low * (ink?.height ?? 1), high * (ink?.height ?? 1)] as const
  })
  const strokesOfPage = (index: number): ViewStroke[] => {
    if (!ink) return []
    const top = tops[index] - frame.gap / 2
    const bottom = tops[index] + heights[index] + frame.gap / 2
    const out: ViewStroke[] = []
    strokes.forEach((stroke, strokeIndex) => {
      const [low, high] = strokeRange[strokeIndex]
      if (high < top || low > bottom) return
      out.push(sheetPlace(W, stroke, (x) => (x * ink!.width - (frame.left + border)) / W, (y) => (y * ink!.height - tops[index]) / heights[index]))
    })
    return out
  }

  const sidePaper: PaperStyle | null = isPaperStyle(payload?.paperStyle) ? payload!.paperStyle! : null
  const items: PageItem[] = []
  const marksByPage = new Map<number, typeof note.pdfMarks>()
  for (const mark of note.pdfMarks) marksByPage.set(mark.page, [...(marksByPage.get(mark.page) ?? []), mark])

  infos.forEach((info, index) => {
    const number = index + 1
    const row = el('div', 'vw-row')
    const box = new Box(W, heights[index], 'vw-pdf')
    row.append(box.el)
    const overlay = el('div', 'vw-overlay')
    box.layer.append(overlay)
    const geometry = { width: W, height: heights[index] }
    if (fields.length) overlay.append(...buildTextFields(fields, geometry, ctx.renderInline, (field) => field.page === number && !field.side))
    if (links.length) overlay.append(...buildNoteLinks(links, geometry, (link) => link.page === number && !link.side))
    const layer = annotations.length ? buildAnnotations(annotations as never, number, geometry) : null
    if (layer) overlay.append(layer)
    let pictureTask: Promise<void> | null = null
    const addPictures = (target: HTMLElement, side: boolean, boxGeometry: { width: number; height: number }) => {
      for (const entry of pictureEntries.filter((candidate) => candidate.placement!.page === number && Boolean(candidate.placement!.side) === side)) {
        void urlsFor(entry).then((urls) => {
          const node = urls[0] ? buildFloatingPicture(entry, urls[0], boxGeometry) : null
          if (node) target.prepend(node)
        })
      }
    }
    pictureTask = Promise.resolve()
    addPictures(overlay, false, geometry)

    let side: { box: Box; strokes: ViewStroke[]; paper: PaperStyle | null; sourceWidth: number } | null = null
    const entry = sideEntries.get(number)
    const sideFields = fields.filter((field) => field.page === number && field.side)
    const sideLinks = links.filter((link) => link.page === number && link.side)
    const sidePictures = pictureEntries.filter((candidate) => candidate.placement!.page === number && candidate.placement!.side)
    if (entry || sideFields.length || sideLinks.length || sidePictures.length) {
      const sideBox = new Box(W, heights[index], 'vw-side')
      const sideOverlay = el('div', 'vw-overlay')
      sideBox.layer.append(sideOverlay)
      const sideGeometry = { width: W, height: heights[index] }
      sideOverlay.append(...buildTextFields(fields, sideGeometry, ctx.renderInline, (field) => field.page === number && Boolean(field.side)))
      sideOverlay.append(...buildNoteLinks(links, sideGeometry, (link) => link.page === number && Boolean(link.side)))
      addPictures(sideOverlay, true, sideGeometry)
      let sideStrokes: ViewStroke[] = []
      try { if (entry) adoptConstructionLayers(entry.ink); sideStrokes = entry ? parseStrokes(entry.ink.strokes) : [] } catch { sideStrokes = [] }
      side = { box: sideBox, strokes: sideStrokes, paper: sidePaper, sourceWidth: entry?.ink.sourceWidth ?? W }
      const sideLabel = el('span', 'vw-side-label', t('Daneben'))
      row.append(sideBox.el)
      sideBox.el.append(sideLabel)
    }

    let painter: PdfPainter | null = null
    let stale = true
    let markDone = false
    const paintMarks = async () => {
      if (markDone) return
      markDone = true
      const marks = marksByPage.get(number)
      if (!marks?.length) return
      try {
        const content = await info.page.getTextContent()
        const items2 = content.items.map((item) => ({ str: String(item.str ?? ''), transform: item.transform ?? [1, 0, 0, 1, 0, 0], width: Number(item.width) || 0, height: Number(item.height) || 0 }))
        const viewport = info.page.getViewport({ scale: W / info.page.getViewport({ scale: 1, ...(rotation === undefined ? {} : { rotation }) }).width, ...(rotation === undefined ? {} : { rotation }) })
        const shapes: Array<{ kind: 'highlight' | 'underline'; color?: string; points: Array<[number, number]> }> = []
        for (const piece of pdfMarkPieces(items2, marks)) {
          const item = items2[piece.item]
          if (!item?.str.trim()) continue
          const [ta, tb, tc, td, te, tf] = item.transform
          const xl = Math.hypot(ta, tb) || 1
          const yl = Math.hypot(tc, td) || 1
          const itemHeight = item.height > 0 ? item.height : yl
          const ux = [ta / xl, tb / xl]
          const uy = [tc / yl, td / yl]
          const corner = (along: number, up: number): [number, number] => viewport.convertToViewportPoint(te + ux[0] * along + uy[0] * up, tf + ux[1] * along + uy[1] * up)
          const left = item.width * piece.start
          const right = item.width * piece.end
          shapes.push(piece.kind === 'underline'
            ? { kind: 'underline', color: piece.color, points: [corner(left, -itemHeight * 0.14), corner(right, -itemHeight * 0.14)] }
            : { kind: 'highlight', color: piece.color, points: [corner(left, -itemHeight * 0.22), corner(right, -itemHeight * 0.22), corner(right, itemHeight * 0.95), corner(left, itemHeight * 0.95)] })
        }
        // The painted page tells light paper from dark.
        let used = painter
        while (used && !await used.done) {
          // Cancelled by a zoom step: wait for the paint that replaced it. Released or failed: the next paint asks again.
          if (painter === used) {
            markDone = false
            return
          }
          used = painter
        }
        const tones = readPdfPageTones([{ canvas: box.base }], geometry.height / geometry.width)
        box.base.after(...buildPdfMarkLayers(shapes, geometry, tones))
      } catch {
        // Marks are an extra; the page still shows.
      }
    }
    const pageStrokes = () => strokesOfPage(index)
    let cachedStrokes: ViewStroke[] | null = null
    const item: PageItem = {
      el: row,
      label: t('Seite {n}', { n: number }),
      naturalWidth: W * (side ? 2 : 1) + (side ? 16 : 0),
      naturalHeight: () => box.height,
      setScale: (scale) => { box.setScale(scale); side?.box.setScale(scale); stale = true },
      paint: async () => {
        if (!stale) return
        stale = false
        painter?.cancel()
        painter = paintPdfPage(box.base, info.page, box.cssWidth, dpr(), rotation)
        void paintMarks()
        cachedStrokes ??= pageStrokes()
        if (cachedStrokes.length) paintStrokes(box.ink, cachedStrokes, box.cssWidth, box.cssHeight, dpr(), W, INK_SMOOTHING)
        if (side) {
          if (side.paper && side.paper !== 'blank') paintPaper(side.box.base, side.paper, side.box.cssWidth, side.box.cssHeight, dpr())
          if (side.strokes.length) paintStrokes(side.box.ink, side.strokes, side.box.cssWidth, side.box.cssHeight, dpr(), side.sourceWidth, INK_SMOOTHING)
        }
        await painter.done
      },
      release: () => {
        painter?.cancel()
        box.base.width = 0
        box.ink.width = 0
        if (side) { side.box.base.width = 0; side.box.ink.width = 0 }
        stale = true
      },
      dispose: () => { painter?.cancel() },
    }
    void pictureTask
    items.push(item)
  })
  return { items, destroy: () => { void document.destroy().catch(() => undefined) } }
}

const noteHasInk = (ink: unknown): boolean => {
  const strokes = (ink as { strokes?: unknown } | null)?.strokes
  return Array.isArray(strokes) && strokes.length > 0
}

/** A legacy side-page companion opened on its own: one blank sheet per page that has writing. */
export const buildSidePageSheets = (ctx: PageContext): PageItem[] => {
  const { note, t } = ctx
  return (note.sidePages?.ink ?? []).map((entry) => {
    const width = Math.max(320, entry.ink.sourceWidth)
    const height = Math.max(240, entry.ink.sourceHeight)
    const box = new Box(width, height, 'vw-side')
    let strokes: ViewStroke[] = []
    try { adoptConstructionLayers(entry.ink); strokes = parseStrokes(entry.ink.strokes) } catch { strokes = [] }
    let stale = true
    return {
      el: box.el,
      label: t('Seite {n}', { n: entry.page }),
      naturalWidth: width,
      naturalHeight: () => height,
      setScale: (scale: number) => { box.setScale(scale); stale = true },
      paint: async () => {
        if (!stale) return
        stale = false
        if (strokes.length) paintStrokes(box.ink, strokes, box.cssWidth, box.cssHeight, dpr(), width, INK_SMOOTHING)
      },
      release: () => { box.ink.width = 0; stale = true },
      dispose: () => undefined,
    }
  })
}

/** preview.pdf (or any PDF): plain pages, no marks. */
export const buildPlainPdfPages = async (bytes: Uint8Array, t: PageContext['t']): Promise<{ items: PageItem[]; destroy: () => void }> => {
  const document = await openPdf(bytes)
  const infos = await mapLimit(Array.from({ length: document.numPages }, (_unused, index) => index + 1), 24, async (number) => {
    const page = await document.getPage(number)
    return { page, aspect: pageAspect(page) }
  })
  const W = 820
  const items = infos.map((info, index): PageItem => {
    const box = new Box(W, info.aspect * W, 'vw-pdf')
    let painter: PdfPainter | null = null
    let stale = true
    return {
      el: box.el,
      label: t('Seite {n}', { n: index + 1 }),
      naturalWidth: W,
      naturalHeight: () => box.height,
      setScale: (scale) => { box.setScale(scale); stale = true },
      paint: async () => {
        if (!stale) return
        stale = false
        painter?.cancel()
        painter = paintPdfPage(box.base, info.page, box.cssWidth, dpr())
        await painter.done
      },
      release: () => { painter?.cancel(); box.base.width = 0; stale = true },
      dispose: () => painter?.cancel(),
    }
  })
  return { items, destroy: () => { void document.destroy().catch(() => undefined) } }
}

export const buildStoryPages = async (ctx: PageContext): Promise<PageItem[]> => buildStory(ctx)
export { pdfPageBlob }
