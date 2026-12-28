// "Insert a note into this note" for PDF notes: pages into a PDF note, a PDF note into a typed one, a typed note onto
// new pages of a PDF note. A *pages part* keeps every object on its page (1-based in the part): ink points in page
// widths from the page's top-left corner inside its border, boxes and links in page fractions like the file has them.
// The PDF bytes themselves are put together by the window (src/lib/pdfInsert.ts); nothing here reads a PDF.
import {
  LIMITS, NoteInsertError, PAPER, TEXT_LEFT, TEXT_SLACK, blockGeometry, checkCounts, flowBlocksHeight, freshId, joinAnnotations, mapAnnotation, partFromNote, partIsEmpty, placedBounds,
  hiddenBox, placedTextEdited, readableSection, readInkParts, withReadEdges, withNewIds, worksheetIdsIn, inkAfterInsert, inkAfterRemove, markersOf,
} from './core.mjs'

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const finite = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
/** The desktop's PDF sheet (pdfInkLayout.ts, pdfInkSheet.ts). */
const LAYOUT = Object.freeze({ top: 18, gap: 16, border: 1 })
const SHEET_BOTTOM = 36
const COLUMN = 820
/** Font sizes of a text box on a page count at this page width (NoteTextFieldLayer). */
export const PAGE_FONT_WIDTH = 820
const A4 = { width: 595.28, height: 841.89 }
const MAX_PAGE_POINTS = 14_400

// ---- the page frame of saved ink ------------------------------------------------------------------------------------

const layoutOf = (ink) => {
  const value = isRecord(ink?.pdfLayout) ? ink.pdfLayout : null
  if (!value || !(value.column >= 100 && value.column <= 4000)) return null
  const part = (key) => (value[key] === undefined ? LAYOUT[key] : typeof value[key] === 'number' && value[key] >= 0 && value[key] <= 400 ? value[key] : null)
  const [top, gap, border] = [part('top'), part('gap'), part('border')]
  return top === null || gap === null || border === null || border * 2 >= value.column ? null : { column: value.column, top, gap, border }
}

/** The column of ink saved without a layout: the rule of `guessPdfSheetColumn`, Android and the web. */
const guessColumn = (width, height, ratios) => {
  for (let column = 560; column <= Math.min(900, width + 0.5); column += 20) {
    const rows = ratios.reduce((sum, ratio) => sum + (column - 2 * LAYOUT.border) * ratio + 2 * LAYOUT.border, 0)
    if (Math.abs(LAYOUT.top + rows + LAYOUT.gap * (ratios.length - 1) + SHEET_BOTTOM - height) <= Math.max(2, ratios.length * 1.5)) return column
  }
  return Math.min(COLUMN, width)
}

/** `ratios`: height over width of every page as the note shows it. */
export const pageFrame = (ink, ratios) => {
  const width = finite(ink?.sourceWidth, PAPER)
  const layout = layoutOf(ink) ?? { ...LAYOUT, column: ink ? guessColumn(width, finite(ink.sourceHeight, 0), ratios) : COLUMN }
  const inner = layout.column - 2 * layout.border
  const tops = []
  let top = layout.top
  for (const ratio of ratios) {
    tops.push(top)
    top += inner * ratio + 2 * layout.border + layout.gap
  }
  return { ...layout, inner, left: Math.max(0, (width - layout.column) / 2), tops, bottom: top - layout.gap, width }
}

/** The page a height on the sheet belongs to (a gap splits in the middle). */
const rowAt = (frame, y) => {
  let low = 0
  for (let index = 1; index < frame.tops.length; index += 1) {
    if (y < frame.tops[index] - frame.gap / 2) break
    low = index
  }
  return low
}

const centreY = (stroke) => {
  let min = Infinity
  let max = -Infinity
  for (const point of stroke.points) { if (point.y < min) min = point.y; if (point.y > max) max = point.y }
  return (min + max) / 2
}
const mapPoints = (stroke, map) => ({ ...stroke, points: stroke.points.map(map) })
const scaleWidth = (stroke, factor) => ({
  ...stroke,
  ...(typeof stroke.baseWidth === 'number' ? { baseWidth: stroke.baseWidth * factor } : {}),
  ...(typeof stroke.figureLineWidth === 'number' ? { figureLineWidth: stroke.figureLineWidth * factor } : {}),
})

// ---- marks and text -------------------------------------------------------------------------------------------------

const MARKS_START = '<!-- fanotes-pdf-marks-v1'

/** The JSON block with the text marks of a PDF note: its place in the text and its content with every key kept. */
export const marksIn = (body) => {
  const start = body.indexOf(MARKS_START)
  if (start < 0) return null
  const jsonStart = body.indexOf('{', start)
  if (jsonStart < 0) return null
  let depth = 0
  let inString = false
  for (let index = jsonStart; index < body.length; index += 1) {
    const char = body[index]
    if (inString) {
      if (char === '\\') index += 1
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}' && (depth -= 1) === 0) {
      const close = /^\s*-->/u.exec(body.slice(index + 1))
      if (!close) return null
      try {
        const value = JSON.parse(body.slice(jsonStart, index + 1))
        return { start, end: index + 1 + close[0].length, value, marks: Array.isArray(value.marks) ? value.marks.filter(isRecord) : [] }
      } catch { return null }
    }
  }
  return null
}

const withMarks = (body, marks) => {
  const found = marksIn(body)
  if (!found && !marks.length) return body
  if (found && !marks.length) return `${body.slice(0, found.start).replace(/\n$/u, '')}${body.slice(found.end).replace(/^\n/u, '')}`
  const block = `${MARKS_START}\n${JSON.stringify({ ...(found?.value ?? {}), marks }, null, 2).replace(/>/gu, '\\u003e')}\n-->`
  return found ? `${body.slice(0, found.start)}${block}${body.slice(found.end)}` : `${body.replace(/\s*$/u, '')}\n${block}\n`
}

// ---- parts ----------------------------------------------------------------------------------------------------------

/** A PDF note as a pages part. `side` is its parsed side-page store (`{ ink: [{ page, width, height, ink }] }`) or null. */
export const partFromPdf = ({ body, payload, worksheets = [], side = null, ratios }) => {
  const ink = isRecord(payload?.ink) ? payload.ink : null
  const frame = pageFrame(ink, ratios)
  const { strokes, sections, layers, fields } = readInkParts(ink)
  if (sections.some((section) => isRecord(section.hidden) && section.hidden.strokes?.length)) throw new NoteInsertError('folded')
  const height = finite(ink?.sourceHeight, 1)
  const onPages = strokes.map((stroke) => {
    const px = mapPoints(stroke, (point) => ({ ...point, x: point.x * frame.width, y: point.y * height }))
    const row = rowAt(frame, centreY(px))
    const top = frame.tops[row] + frame.border
    // Ink entirely in the margin below the last page has no page under it there: it moves up onto the page's end.
    const least = Math.min(...px.points.map((point) => point.y))
    const lift = row === ratios.length - 1 && least > frame.bottom ? centreY(px) - frame.bottom + (Math.max(...px.points.map((point) => point.y)) - least) / 2 : 0
    return { ...scaleWidth(mapPoints(px, (point) => ({ ...point, x: (point.x - frame.left - frame.border) / frame.inner, y: (point.y - lift - top) / frame.inner })), 1 / frame.inner), page: row + 1 }
  })
  const found = marksIn(body)
  const wanted = new Set(worksheetIdsIn(body))
  const documents = worksheets.filter((document) => wanted.has(document.id))
  const prose = markersOf.strip(found ? `${body.slice(0, found.start)}\n${body.slice(found.end)}` : body)
  const page = (item) => clamp(Math.round(finite(item.page, 1)), 1, ratios.length)
  return {
    kind: 'pages',
    ratios,
    text: prose.trim() ? prose.trim() : '',
    tail: documents.map((document) => document.id),
    missing: [...wanted].filter((id) => !documents.some((document) => document.id === id)),
    inkFields: fields,
    strokes: onPages,
    sections: [],
    layers,
    boxes: (payload?.textFields ?? []).filter((box) => box.text?.trim()).map((box) => ({ ...box, page: page(box) })),
    links: (payload?.noteLinks ?? []).map((link) => ({ ...link, page: page(link) })),
    annotations: (payload?.annotations ?? []).map((item) => (item.kind === 'terms' ? item : { ...item, page: page(item) })),
    worksheets: documents.map((document) => {
      const placement = document.placement
      if (!isRecord(placement)) return { document, flow: false, page: ratios.length }
      if (placement.page) return { document, flow: false, page: page(placement) }
      // A picture of an older version, placed on the whole sheet: onto the page it lies on.
      const y = placement.y * PAPER
      const row = rowAt(frame, y)
      return { document: { ...document, placement: {
        page: row + 1,
        x: clamp((placement.x * PAPER - frame.left) / frame.column, 0, 1),
        y: Math.max(0, (y - frame.tops[row]) / frame.column),
        width: clamp(placement.width * PAPER / frame.column, 0.08, 1),
      } }, flow: false, page: row + 1 }
    }),
    marks: found?.marks ?? [],
    side: (side?.ink ?? []).filter((entry) => entry.page >= 1 && entry.page <= ratios.length),
  }
}

/** Folded sections of a typed note opened again (a PDF page cannot fold): everything below moves down as in the app. */
const openSections = (source) => {
  // A box without a size and a section without a place in it cannot be opened, here or in the app: their handwriting
  // stays in the note it is copied from.
  let part = { ...source, sections: source.sections.map((section) => (isRecord(section.hidden) && !hiddenBox(section.hidden) ? { ...section, hidden: null, collapsed: false } : section)) }
  for (let guard = 0; guard < 2000; guard += 1) {
    const index = part.sections.findIndex((section) => isRecord(section.hidden))
    if (index < 0) return part
    const section = part.sections[index]
    const { hidden, bodyTop } = section
    const push = (y) => (y > bodyTop + 1e-6 ? y + hidden.heightPx : y)
    const pictures = new Map((hidden.pictures ?? []).map((entry) => [entry.id, entry.y]))
    const boxes = new Map((hidden.textFields ?? []).map((entry) => [entry.id, entry.y]))
    const strokes = (Array.isArray(hidden.strokes) ? hidden.strokes : []).filter((stroke) => Array.isArray(stroke?.points)).map((stroke) => mapPoints(stroke, (point) => ({ ...point, x: point.x * hidden.widthPx - hidden.originX, y: bodyTop + point.y * hidden.heightPx })))
    part = {
      ...part,
      strokes: [...part.strokes.map((stroke) => (centreY(stroke) > bodyTop ? mapPoints(stroke, (point) => ({ ...point, y: point.y + hidden.heightPx })) : stroke)), ...strokes],
      sections: [
        ...part.sections.map((entry, at) => (at === index ? { ...entry, hidden: null, collapsed: false } : { ...entry, top: push(entry.top), bodyTop: push(entry.bodyTop) })),
        ...(Array.isArray(hidden.sections) ? hidden.sections : []).filter(readableSection).map(withReadEdges).map((child) => ({ ...child, left: null, width: null, top: bodyTop + child.top * hidden.heightPx, bodyTop: bodyTop + child.bodyTop * hidden.heightPx, ...(hiddenBox(child.hidden) ? { hidden: { ...child.hidden, originX: hidden.originX } } : { hidden: null }) })),
      ],
      boxes: part.boxes.map((box) => ({ ...box, y: boxes.has(box.id) ? bodyTop + boxes.get(box.id) * hidden.heightPx : push(box.y) })),
      links: part.links.map((link) => ({ ...link, y: push(link.y) })),
      annotations: part.annotations.map((item) => mapAnnotation(item, (x, y) => [x, push(y)], 1)),
      worksheets: part.worksheets.map((item) => (item.flow ? item : { ...item, y: pictures.has(item.document.id) ? bodyTop + pictures.get(item.document.id) * hidden.heightPx : push(item.y) })),
    }
  }
  throw new NoteInsertError('folded')
}

const spansOf = (part, blocks) => {
  const spans = []
  const add = (top, bottom) => { if (Number.isFinite(top) && Number.isFinite(bottom)) spans.push([top, Math.max(bottom, top + 1)]) }
  const one = { strokes: [], sections: [], boxes: [], links: [], annotations: [], worksheets: [] }
  for (const key of ['strokes', 'boxes', 'links', 'annotations', 'worksheets']) {
    for (const item of part[key]) { const box = placedBounds({ ...one, [key]: [item] }); add(box.minY, box.maxY) }
  }
  for (const block of blocks) add(block.top, block.top + block.height)
  spans.sort((left, right) => left[0] - right[0])
  const merged = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1])
    else merged.push([...span])
  }
  return merged
}

/**
 * A typed note as pages: A4 sheets (as wide as its paper), broken only where nothing is cut; a piece higher than a
 * sheet gets a longer page. `textBlocks` is the note's text with the place of every block on its sheet.
 */
export const pagesFromNote = (source, textBlocks, fontSize = 16) => {
  if (source.worksheets.some((item) => item.flow)) throw new NoteInsertError('blocks-into-pages')
  const part = openSections(source)
  const blocks = textBlocks.filter((block) => block.text.trim())
  const bounds = placedBounds(part)
  const left = bounds.minX < -0.5 && Number.isFinite(bounds.minX) ? Math.floor(bounds.minX - 8) : 0
  const right = bounds.maxX > PAPER + 0.5 ? Math.ceil(bounds.maxX + 8) : PAPER
  const width = right - left
  const sheet = width * A4.height / A4.width
  const spans = spansOf(part, blocks)
  const margin = 36
  const pages = []
  let start = Math.min(0, spans.length ? spans[0][0] - margin : 0)
  let end = null
  for (const span of spans) {
    if (end !== null && span[1] - start > sheet - margin) {
      pages.push({ top: start, height: Math.max(sheet, end + margin - start) })
      start = span[0] - margin
    }
    end = span[1]
  }
  pages.push({ top: start, height: Math.max(sheet, (end ?? 0) + margin - start) })
  const points = A4.width * width / PAPER
  if (pages.some((page) => page.height / width * A4.width > MAX_PAGE_POINTS)) throw new NoteInsertError('sheet-too-long')
  const pageOf = (y) => { let found = 0; for (let index = 1; index < pages.length; index += 1) if (y >= pages[index].top - 1e-6) found = index; return found }
  const ratios = pages.map((page) => page.height / width)
  const at = (x, y) => {
    const index = pageOf(y)
    return { page: index + 1, x: clamp((x - left) / width, 0, 1), y: clamp((y - pages[index].top) / pages[index].height, 0, 1) }
  }
  const font = (size) => clamp(Math.round(size * PAGE_FONT_WIDTH / width * 10) / 10, 8, 96)
  const textBoxes = blocks.map((block) => ({ id: freshId('src-'), ...at(TEXT_LEFT, block.top), width: clamp(finite(block.width, PAPER - 2 * TEXT_LEFT) / width, LIMITS.boxWidthMin, LIMITS.boxWidthMax), fontSize: font(block.fontSize ?? fontSize), text: block.text }))
  return {
    kind: 'pages',
    ratios,
    blank: pages.map((page) => ({ width: Math.round(points * 100) / 100, height: Math.round(points * page.height / width * 100) / 100, offset: page.top, scale: points / width, left: -left })),
    text: '',
    tail: [...new Set([...worksheetIdsIn(source.text), ...source.tail])],
    missing: source.missing,
    inkFields: part.inkFields,
    strokes: part.strokes.map((stroke) => {
      const index = pageOf(Math.min(...stroke.points.map((point) => point.y)))
      return { ...scaleWidth(mapPoints(stroke, (point) => ({ ...point, x: (point.x - left) / width, y: (point.y - pages[index].top) / width })), 1 / width), page: index + 1 }
    }),
    sections: [],
    layers: part.layers,
    boxes: [...textBoxes, ...part.boxes.map(({ aspect: _aspect, ...box }) => ({ ...box, ...at(box.x, box.y), width: clamp(box.width / width, LIMITS.boxWidthMin, LIMITS.boxWidthMax), fontSize: font(finite(box.fontSize, 16)) }))],
    links: part.links.map(({ aspect: _aspect, ...link }) => ({ ...link, ...at(link.x, link.y) })),
    annotations: part.annotations.map((item) => {
      if (item.kind === 'terms') return item
      const ys = item.pts ? item.pts.map((point) => point[1]) : item.kind === 'callout' ? [item.ay, item.ly] : [item.y]
      const index = pageOf(Math.min(...ys))
      return { ...mapAnnotation(item, (x, y) => [clamp((x - left) / width, 0, 1), clamp((y - pages[index].top) / pages[index].height, 0, 1)], 1 / width), page: index + 1 }
    }),
    worksheets: part.worksheets.map((item) => {
      const index = pageOf(item.y)
      return { flow: false, page: index + 1, document: { ...item.document, placement: { page: index + 1, x: clamp((item.x - left) / width, 0, 1), y: Math.max(0, (item.y - pages[index].top) / width), width: clamp(item.width / width, 0.04, 1) } } }
    }),
    marks: [],
    side: [],
  }
}

/**
 * A PDF note as a part of a typed note: the PDF as one block below the text (`documentId`), everything written on its
 * pages at the same spot. `markRects` are the places of its text marks, found by the window (`[{ page, x, y, width, height }]`).
 */
export const notePartFromPages = (part, { documentId, document, pane, markRects = [] }) => {
  if (part.side.length) throw new NoteInsertError('side-pages')
  const block = blockGeometry(pane)
  const inner = block.width - 2 * block.border
  const flowTop = partFromNote({ body: '', payload: null }).flowTop
  // The block stands a text line and the writing room below the sheet's top; text of the PDF note goes in front of it.
  const tops = []
  let top = flowTop
  for (const ratio of part.ratios) { tops.push(top); top += inner * ratio + 2 * block.border + block.gap }
  const at = (page, x, yWidths) => [block.left + block.border + x * inner, tops[page - 1] + block.border + yWidths * inner]
  const place = (item) => { const [x, y] = at(item.page, item.x, item.y * part.ratios[item.page - 1]); return { x, y } }
  const pictures = part.worksheets.map((item) => {
    const spot = item.document.placement ?? { x: 0, y: 0, width: 1 }
    const [x, y] = at(item.page, spot.x, spot.y)
    const width = spot.width * inner
    return { document: item.document, flow: false, x, y, width, height: width * finite(item.document.aspect, 0.75) }
  })
  return {
    ...part,
    kind: 'note',
    tail: [...part.tail, documentId],
    strokes: part.strokes.map(({ page, ...stroke }) => scaleWidth(mapPoints(stroke, (point) => { const [x, y] = at(page, point.x, point.y); return { ...point, x, y } }), inner)),
    boxes: part.boxes.map(({ form: _form, side: _side, ...box }) => ({ ...box, ...place(box), width: box.width * inner, fontSize: clamp(Math.round(finite(box.fontSize, 16) * inner / PAGE_FONT_WIDTH * 10) / 10, 8, 96) })),
    links: part.links.map((link) => ({ ...link, ...place(link) })),
    annotations: part.annotations.map((item) => (item.kind === 'terms' ? item : mapAnnotation(item, (x, y) => at(item.page, x, y * part.ratios[item.page - 1]), inner))),
    worksheets: [{ flow: true, document: { ...document, id: documentId, highlights: markRects.map((rect) => ({ ...rect, id: freshId('h-') })) } }, ...pictures],
    flowTop,
    flowHeight: flowBlocksHeight([part.ratios], pane),
  }
}

// ---- pages into a PDF note ------------------------------------------------------------------------------------------

/** Plans the pages part behind page `after` of the target. `frame` 1/2 is the page frame the target's ink has. */
export const planPagesInsert = ({ target, part: source, after, worksheetIds = new Map(), frame }) => {
  if (source.missing.length) throw new NoteInsertError('missing-picture')
  const have = marksIn(target.body)?.marks ?? []
  if (source.marks.length && have.length + source.marks.length > LIMITS.marks) throw new NoteInsertError('too-many-marks', { have: have.length, add: source.marks.length, max: LIMITS.marks })
  if (target.ratios.length + source.ratios.length > LIMITS.pages) throw new NoteInsertError('too-many-pages')
  checkCounts(target.payload, source)
  const part = withNewIds(source, worksheetIds)
  return {
    ...part,
    id: freshId('ins-'),
    kind: 'pages',
    after,
    count: source.ratios.length,
    ratiosBefore: target.ratios,
    marks: part.marks.map((mark) => ({ ...mark, id: freshId('mark-') })),
    marksBefore: Boolean(marksIn(target.body)),
    beforeBody: target.body,
    worksheetIds: part.worksheets.map((item) => item.document.id),
    frame,
    frameBefore: target.payload?.pdfFrame,
    termsBefore: (target.payload?.annotations ?? []).find((item) => item.kind === 'terms')?.list ?? [],
    before: target.payload?.ink ? { hadInk: true, width: finite(target.payload.ink.sourceWidth, PAPER), transcript: target.payload.ink.searchTranscript ?? '' } : { hadInk: false },
  }
}

const shiftInk = (ink, from, to, rowMap) => {
  const height = finite(ink.sourceHeight, 1)
  // The column is centred in the sheet: a wider sheet moves it, and the ink with it.
  const width = to.width
  const dx = to.left - from.left
  const nextHeight = Math.max(1, Math.ceil(height + to.bottom - from.bottom))
  const move = (stroke) => {
    const centre = centreY({ points: stroke.points.map((point) => ({ y: point.y * height })) })
    // What was written below the last page stays below the last page.
    const dy = centre > from.bottom + from.gap / 2 ? to.bottom - from.bottom : to.tops[rowMap(rowAt(from, centre))] - from.tops[rowAt(from, centre)]
    return mapPoints(stroke, (point) => ({ ...point, x: (point.x * from.width + dx) / width, y: (point.y * height + dy) / nextHeight }))
  }
  return {
    ...ink,
    sourceWidth: width,
    sourceHeight: nextHeight,
    pdfLayout: { ...(isRecord(ink.pdfLayout) ? ink.pdfLayout : {}), column: from.column, top: from.top, gap: from.gap, border: from.border },
    strokes: ink.strokes.map(move),
    ...(isRecord(ink.inkHistory) ? { inkHistory: { ...ink.inkHistory, extras: (ink.inkHistory.extras ?? []).filter((stroke) => Array.isArray(stroke?.points) && stroke.points.length).map(move) } } : {}),
  }
}

const renumber = (payload, body, side, page) => ({
  payload: {
    ...payload,
    ...(payload.textFields ? { textFields: payload.textFields.map((item) => ({ ...item, page: page(item.page) })) } : {}),
    ...(payload.noteLinks ? { noteLinks: payload.noteLinks.map((item) => ({ ...item, page: page(item.page) })) } : {}),
    ...(payload.annotations ? { annotations: payload.annotations.map((item) => (item.kind === 'terms' ? item : { ...item, page: page(item.page) })) } : {}),
  },
  body: marksIn(body) ? withMarks(body, marksIn(body).marks.map((mark) => ({ ...mark, page: page(mark.page) }))) : body,
  side: side ? { ...side, ink: side.ink.map((entry) => ({ ...entry, page: page(entry.page) })) } : null,
  worksheets: (document) => (isRecord(document.placement) && document.placement.page ? { ...document, placement: { ...document.placement, page: page(document.placement.page) } } : document),
})

/** `state` is `{ body, payload, side }`; gives the same back with the pages in it, and `moveWorksheet` for the pictures that were there. */
export const applyPages = (state, placed, now = Date.now()) => {
  const ratios = placed.ratiosBefore
  const page = (value) => (value > placed.after ? value + placed.count : value)
  const next = renumber(state.payload, state.body, state.side, page)
  const all = [...ratios.slice(0, placed.after), ...placed.ratios, ...ratios.slice(placed.after)]
  let ink = isRecord(next.payload.ink) ? next.payload.ink : null
  if (ink || placed.strokes.length) {
    const base = ink ?? { schemaVersion: 1, title: 'Handschrift', ...(placed.inkFields ?? {}), sourceWidth: PAPER, strokes: [], searchTranscript: '' }
    const from = pageFrame(ink, ratios)
    const layout = { column: from.column, top: from.top, gap: from.gap, border: from.border }
    // Notes in the margin beside a page need a sheet at least as wide as the one they were written on.
    let reach = 0
    for (const stroke of placed.strokes) for (const point of stroke.points) reach = Math.max(reach, Math.abs(point.x - 0.5) * from.inner)
    const width = Math.max(from.width, reach * 2 > from.width ? Math.ceil(reach * 2 + 8) : 0)
    if (width > LIMITS.sheetWidth) throw new NoteInsertError('sheet-too-wide')
    const to = pageFrame({ sourceWidth: width, pdfLayout: layout }, all)
    if (!ink) base.sourceHeight = Math.ceil(from.bottom + SHEET_BOTTOM)
    ink = shiftInk(base, from, to, (row) => page(row + 1) - 1)
    const strokes = placed.strokes.map(({ page: local, ...stroke }) => scaleWidth(mapPoints(stroke, (point) => ({
      ...point,
      x: clamp((to.left + to.border + point.x * to.inner) / to.width, 0, 1),
      y: clamp((to.tops[placed.after + local - 1] + to.border + point.y * to.inner) / ink.sourceHeight, 0, 1),
    })), to.inner))
    ink = inkAfterInsert(ink, { strokes, layers: placed.layers, transcript: placed.inkFields?.searchTranscript })
  }
  const local = (item) => ({ ...item, page: item.page + placed.after })
  const payload = {
    ...next.payload,
    ink,
    pdfFrame: placed.frame,
    ...(placed.boxes.length ? { textFields: [...(next.payload.textFields ?? []), ...placed.boxes.map((box) => ({ ...local(box), updatedAt: now }))] } : {}),
    ...(placed.links.length ? { noteLinks: [...(next.payload.noteLinks ?? []), ...placed.links.map(local)] } : {}),
    ...(placed.annotations.length ? { annotations: joinAnnotations(next.payload.annotations ?? [], placed.annotations.map((item) => (item.kind === 'terms' ? item : local(item)))) } : {}),
  }
  const added = new Set(placed.boxes.map((box) => box.id))
  if (added.size && payload.textFieldTombstones) payload.textFieldTombstones = payload.textFieldTombstones.filter((entry) => !added.has(entry?.id))
  let body = next.body
  if (placed.marks.length) body = withMarks(body, [...(marksIn(body)?.marks ?? []), ...placed.marks.map(local)])
  const markers = placed.tail.map((id) => `<!-- fanotes-worksheet:${id} -->`)
  const extra = [placed.text, ...markers].filter(Boolean).join('\n')
  if (extra) body = `${body}${body && !body.endsWith('\n') ? '\n' : ''}${extra}\n`
  const entries = [...(next.side?.ink ?? []), ...placed.side.map((entry) => ({ ...entry, page: entry.page + placed.after }))].sort((left, right) => left.page - right.page)
  return { body, payload, side: next.side || entries.length ? { ...(next.side ?? {}), ink: entries } : null, moveWorksheet: next.worksheets }
}

/** The worksheet documents of the inserted pages with their page in the target. */
export const placedPageWorksheets = (placed) => placed.worksheets.map(({ document, page }) => (
  isRecord(document.placement) ? { ...document, placement: { ...document.placement, page: page + placed.after } } : document
))

/** Takes the pages out again. `changed` when something that is not part of the insertion was put on them since. */
export const removePages = (state, placed, worksheets = [], now = Date.now()) => {
  const first = placed.after + 1
  const last = placed.after + placed.count
  const ids = new Set([...placed.boxes, ...placed.links, ...placed.annotations, ...placed.marks].map((item) => item.id))
  const own = new Set(placed.worksheetIds)
  const foreign = (item) => item.page >= first && item.page <= last && !ids.has(item.id)
  const payload = state.payload
  const marks = marksIn(state.body)?.marks ?? []
  const sidePages = new Set(placed.side.map((entry) => entry.page + placed.after))
  if (placedTextEdited(payload, placed)) throw new NoteInsertError('changed')
  if ((payload.textFields ?? []).some(foreign) || (payload.noteLinks ?? []).some(foreign) || (payload.annotations ?? []).some((item) => item.kind !== 'terms' && foreign(item)) || marks.some(foreign)
    || worksheets.some((document) => !own.has(document.id) && document.placement?.page >= first && document.placement.page <= last)
    || (state.side?.ink ?? []).some((entry) => {
      if (entry.page < first || entry.page > last || !entry.ink?.strokes?.length) return false
      const before = placed.side.find((item) => item.page + placed.after === entry.page)
      return !sidePages.has(entry.page) || before.ink.strokes.length !== entry.ink.strokes.length
    })) throw new NoteInsertError('changed')
  const all = [...placed.ratiosBefore.slice(0, placed.after), ...placed.ratios, ...placed.ratiosBefore.slice(placed.after)]
  let ink = isRecord(payload.ink) ? payload.ink : null
  if (ink) {
    const from = pageFrame(ink, all)
    const height = finite(ink.sourceHeight, 1)
    const place = (stroke) => { const row = rowAt(from, stroke.points[0].y * height); return { x: (stroke.points[0].x * from.width - from.left) / from.inner, y: (stroke.points[0].y * height - from.tops[row] - from.border) / from.inner, row } }
    const { next, removed } = inkAfterRemove(ink, placed, (stroke, item) => {
      const spot = place(stroke)
      // A placed stroke may start a little outside its page; its own page decides.
      const row = placed.after + item.page - 1
      const y = (stroke.points[0].y * height - from.tops[row] - from.border) / from.inner
      return Math.hypot(spot.x - item.points[0].x, y - item.points[0].y) * from.inner
    })
    ink = next
    const onPages = ink.strokes.some((stroke) => { const row = rowAt(from, centreY(stroke) * height); return row >= placed.after && row < placed.after + placed.count && centreY(stroke) * height <= from.bottom + from.gap / 2 })
    if (onPages) throw new NoteInsertError('changed')
    if (!ink.strokes.length && !placed.before.hadInk) ink = null
    else {
      let reach = 0
      for (const stroke of ink.strokes) for (const point of stroke.points) reach = Math.max(reach, Math.abs(point.x - 0.5) * from.width)
      const width = placed.before.hadInk ? Math.max(placed.before.width, Math.ceil(reach * 2)) : from.width
      const to = pageFrame({ sourceWidth: width, pdfLayout: { column: from.column, top: from.top, gap: from.gap, border: from.border } }, placed.ratiosBefore)
      ink = shiftInk(ink, from, to, (row) => (row >= placed.after + placed.count ? row - placed.count : Math.min(row, placed.ratiosBefore.length - 1)))
      if (removed && placed.before.hadInk) ink.searchTranscript = placed.before.transcript
    }
  }
  const page = (value) => (value > last ? value - placed.count : value)
  const keep = (list) => (list ?? []).filter((item) => !ids.has(item.id) || item.kind === 'terms')
  const gone = (payload.textFields ?? []).filter((box) => ids.has(box.id))
  const terms = new Set(placed.annotations.find((item) => item.kind === 'terms')?.list ?? [])
  const cleared = {
    ...payload,
    ink,
    ...(payload.textFields ? { textFields: keep(payload.textFields) } : {}),
    ...(gone.length ? { textFieldTombstones: [...gone.map((box) => ({ id: box.id, deletedAt: Math.max(now, finite(box.updatedAt, 0) + 1) })), ...(payload.textFieldTombstones ?? [])] } : {}),
    ...(payload.noteLinks ? { noteLinks: keep(payload.noteLinks) } : {}),
    ...(payload.annotations ? { annotations: keep(payload.annotations).flatMap((item) => {
      if (item.kind !== 'terms' || !terms.size) return [item]
      const list = item.list.filter((term) => !terms.has(term) || (placed.termsBefore ?? []).includes(term))
      return list.length ? [{ ...item, list }] : []
    }) } : {}),
  }
  if (placed.frameBefore === undefined) delete cleared.pdfFrame
  else cleared.pdfFrame = placed.frameBefore
  let body = state.body
  if (placed.marks.length) body = withMarks(body, marks.filter((mark) => !ids.has(mark.id)))
  if (placed.text) {
    const at = body.indexOf(placed.text)
    if (at < 0) throw new NoteInsertError('changed')
    body = `${body.slice(0, at)}${body.slice(at + placed.text.length).replace(/^\n/u, '')}`
  }
  for (const id of placed.tail) body = body.replace(new RegExp(`<!--\\s*fanotes-worksheet:${id}\\s*-->\\n?`, 'u'), '')
  const side = state.side ? { ...state.side, ink: state.side.ink.filter((entry) => !(entry.page >= first && entry.page <= last)) } : null
  const next = renumber(cleared, body, side, page)
  return { body: next.body, payload: next.payload, side: next.side, moveWorksheet: next.worksheets }
}

export { partIsEmpty, TEXT_SLACK }
