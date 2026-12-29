// "Insert a note into this note": the pure part (no files, no window). A source note becomes a *part* whose places are
// paper px (900 px = one paper width) from the source's text origin. The part is planned below everything the target
// holds (`planNoteInsert`), written into the target's text and payload (`applyPlaced`) and taken out of it again
// (`removePlaced`). Undo and redo are the same two functions, so they also work on a note that a sync or another
// window changed in between. Nothing here changes the note format: the result is what the app itself would have saved.
//
// Used by the main process worker (worker.mjs) and by scripts/check-note-insert.mjs.

import { readSectionEdges } from '../sectionEdges.mjs'

export const PAPER = 900
/** Padding above the first text line and below the last one on a typed sheet (styles.css --paper-text-pad-y, --paper-write-slack). */
export const TEXT_TOP = 78
export const TEXT_SLACK = 144
/** The same room on a sheet that holds a picture or block: what a block stands below the text (.has-worksheet). */
export const FLOW_SLACK = 34
/** Bottom edge of a sheet with blocks (styles.css `.has-worksheet`), and the space below each block. */
export const SHEET_PAD = 24
export const BLOCK_GAP = 26
export const TEXT_LEFT = 72
export const DEFAULT_LINE = 27.52
/** Where the blocks begin: below the text's last line, or on a sheet without text. */
export const FLOW_TOP = { afterText: FLOW_SLACK, alone: TEXT_TOP + DEFAULT_LINE + FLOW_SLACK }
/** Free paper between what the note holds and the inserted part. */
export const INSERT_GAP = 28

export const LIMITS = Object.freeze({
  boxes: 200,
  boxChars: 8000,
  boxWidthMin: 0.12,
  boxWidthMax: 0.92,
  marks: 300,
  annotations: 600,
  annotationImages: 12,
  annotationImageChars: 8_000_000,
  terms: 80,
  layers: 32,
  sheetHeight: 1273 * 40,
  sheetWidth: 900 * 20,
  textBytes: 16 * 1024 * 1024,
  historyRefs: 60_000,
  pages: 5_000,
})

/** An insertion that cannot be done. `code` picks the sentence shown to the user (src/lib/noteInsert/messages.ts). */
export class NoteInsertError extends Error {
  constructor(code, detail = {}) {
    super(code)
    this.name = 'NoteInsertError'
    this.code = code
    this.detail = detail
  }
}

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const finite = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const round6 = (value) => Math.round(value * 1e6) / 1e6
const DEFAULT_LAYER = 'construction'

let serial = 0
/** A new id, unique in this process and (by its random part) across devices. */
export const freshId = (prefix) => {
  serial = (serial + 1) % 46_656
  return `${prefix}${Date.now().toString(36)}${serial.toString(36).padStart(3, '0')}${Math.random().toString(36).slice(2, 8)}`
}

// ---- text -------------------------------------------------------------------------------------------------------

const ANY_MARKER = /<!--\s*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}\s*-->/u
const INK_MARKER_LINE = /(?:\r?\n)?[ \t]*<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->[ \t]*/gu
const WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->/gu
const TRAILING_MARKERS = new RegExp(`(?:\\s*${ANY_MARKER.source})+\\s*$`, 'u')

export const worksheetIdsIn = (text) => [...new Set([...text.matchAll(WORKSHEET_MARKER)].map((match) => match[1]))]

/** Where inserted text goes: after the last written line, before the hidden marker lines that end most notes. */
export const insertionOffset = (body) => {
  const tail = TRAILING_MARKERS.exec(body)
  return body.slice(0, tail ? tail.index : body.length).replace(/\s+$/u, '').length
}

const retargetWorksheets = (text, ids) => text.replace(WORKSHEET_MARKER, (full, id) => (ids.has(id) ? `<!-- fanotes-worksheet:${ids.get(id)} -->` : full))

/** Code (fences and spans) keeps its text: a link inside it is not a link. */
const outsideCode = (text, replace) => {
  let fence = null
  return text.split('\n').map((line) => {
    const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line)
    if (match && (fence === null || (match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()))) {
      fence = fence === null ? match[1] : null
      return line
    }
    if (fence !== null) return line
    return line.split(/(`+[^`]*`+)/u).map((piece, index) => (index % 2 ? piece : replace(piece))).join('')
  }).join('\n')
}

/**
 * Links of the inserted text. `links` maps a Markdown destination or wiki target as written in the source to the one
 * to write in the target (the same file seen from another folder, a copied attachment).
 */
export const retargetLinks = (text, links) => {
  if (!links || !links.size) return text
  return outsideCode(text, (piece) => piece
    .replace(/(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^\s)]+)/gu, (full, lead, destination) => {
      const bare = destination.startsWith('<') ? destination.slice(1, -1) : destination
      const next = links.get(bare)
      if (next === undefined) return full
      return `${lead}${/[\s()]/u.test(next) ? `<${next}>` : next}`
    })
    .replace(/(!?\[\[)([^[\]\n|]+)/gu, (full, lead, target) => {
      const next = links.get(`[[${target.trim()}`)
      return next === undefined ? full : `${lead}${next}`
    }))
}

/** Markdown image and file destinations and wiki targets (`[[...`) of a text, as written. */
export const linkTargetsIn = (text) => {
  const found = new Set()
  outsideCode(text, (piece) => {
    for (const match of piece.matchAll(/!?\[[^\]\n]*\]\((<[^>\n]+>|[^\s)]+)/gu)) found.add(match[1].startsWith('<') ? match[1].slice(1, -1) : match[1])
    for (const match of piece.matchAll(/!?\[\[([^[\]\n|]+)/gu)) found.add(`[[${match[1].trim()}`)
    return piece
  })
  return [...found]
}

// ---- ink --------------------------------------------------------------------------------------------------------

export const sheetOf = (ink) => ({
  width: Math.max(1, finite(ink?.sourceWidth, PAPER)),
  height: Math.max(1, finite(ink?.sourceHeight, 1273)),
  originX: Math.max(0, finite(ink?.sourceOriginX, 0)),
  originY: Math.max(0, finite(ink?.sourceOriginY, 0)),
})

export const leastPart = (column) => clamp(finite(column, PAPER), 200, PAPER) / PAPER
/**
 * What the documents of a note make of its sheet: 'placed' when a picture was placed freely, 'flow' when all of them
 * stand below the text, '' without any.
 */
const sheetKind = (body, worksheets) => {
  const ids = new Set(worksheetIdsIn(body))
  if (!ids.size) return ''
  return worksheets.some((document) => ids.has(document.id) && !isFlowWorksheet(document)) ? 'placed' : 'flow'
}
/** The same for the note as it is now: another insertion may have come or gone since. `planned` while a document is not at hand. */
const kindNow = (state, body, planned) => {
  const known = new Set((state.worksheets ?? []).map((document) => document.id))
  return worksheetIdsIn(body).every((id) => known.has(id)) ? sheetKind(body, state.worksheets ?? []) : planned
}
/**
 * How much of its stored height a note's ink page is shown in. A sheet with a placed picture is at least `column` / 900
 * of it high (styles.css `[data-sheet-images]`), and higher when its text, its PDF pages or the window are: `shown` is
 * the px the stored page really covers, when that is known. Every other sheet is drawn in its stored size
 * (src/lib/inkSheetHeight.ts).
 */
const drawnPart = (column, kind, ink, shown) => {
  if (kind !== 'placed') return 1
  const least = leastPart(column)
  const part = clamp(finite(shown, 0) / sheetOf(ink).height, least, 1)
  return part - least < 0.002 ? least : 1 - part < 0.002 ? 1 : part
}
/**
 * The same for a note that is not open, from the height its content needs. The app stores the page as high as a content
 * that outgrew it, so about as high means equally high; a content still higher was not stored yet, and the board then
 * keeps the ink where the sheet had it before its pages were there.
 */
const contentShown = (ink, content) => {
  const { height } = sheetOf(ink)
  return !(content > 0) || content > height * 1.01 ? 0 : content > height * 0.99 ? height : content
}
const scaleHidden = (hidden, factor) => ({
  ...hidden,
  heightPx: round6(finite(hidden.heightPx, 0) * factor),
  ...(Array.isArray(hidden.sections) ? { sections: hidden.sections.map((section) => (isRecord(section?.hidden) ? { ...section, hidden: scaleHidden(section.hidden, factor) } : section)) } : {}),
})
/** The note with its ink page measured in the px it is drawn in (`factor` drawnPart), or back (1 / drawnPart). */
const scaleInkPage = (payload, factor) => {
  if (!isRecord(payload?.ink) || Math.abs(factor - 1) < 1e-9) return payload
  const { ink } = payload
  return { ...payload, ink: {
    ...ink,
    sourceHeight: round6(sheetOf(ink).height * factor),
    ...(Array.isArray(ink.sections) ? { sections: ink.sections.map((section) => (isRecord(section?.hidden) ? { ...section, hidden: scaleHidden(section.hidden, factor) } : section)) } : {}),
  } }
}

/**
 * The note as it is stored, from one measured in drawn px. A sheet with a picture or a page gets a page long enough that
 * `needed` px of content fit on it: only then is it shown in the same part whatever is loaded first, text or pages.
 */
const storeInkPage = (payload, kind, { column, pane }, needed, paintedHeight = 0) => {
  const part = drawnPart(column, kind)
  if (!isRecord(payload?.ink) || !kind) return payload
  const sheet = sheetOf(payload.ink)
  return scaleInkPage(resizeSheet(payload, { width: sheet.width, height: Math.max(sheet.height, Math.ceil(needed)), padX: 0 }, pane, paintedHeight), 1 / part)
}

/** A stored section as the app reads it: its head never above the page. */
const withReadEdges = (section) => ({ ...section, ...readSectionEdges(section.top, section.bodyTop) })
const readableSection = (section) => isRecord(section) && readSectionEdges(section.top, section.bodyTop) !== null
/** The app opens and shows what is folded away in it. */
const hiddenBox = (hidden) => isRecord(hidden) && finite(hidden.widthPx, 0) > 0 && finite(hidden.heightPx, 0) > 0

/**
 * The sections of a note that is copied, as the app shows them: without entries it cannot read, subsections without their
 * section, and handwriting no section can open. All that stays in the note it is stored in.
 */
const shownSections = (list, depth = 0) => {
  const read = (Array.isArray(list) ? list : []).filter(readableSection).map((section) => {
    const { hidden } = withReadEdges(section)
    return { ...withReadEdges(section), hidden: section.collapsed === true && hiddenBox(hidden)
      ? { ...hidden, strokes: usableStrokes(hidden.strokes), ...(hidden.sections === undefined ? {} : { sections: depth < 1 ? shownSections(hidden.sections, depth + 1) : [] }) }
      : null }
  })
  if (depth) return read
  const parents = new Set(read.filter((section) => !section.parentId).map((section) => section.id))
  return read.filter((section) => !section.parentId || parents.has(section.parentId))
}

const mapStroke = (stroke, map) => ({ ...stroke, points: (Array.isArray(stroke.points) ? stroke.points : []).map((point) => map(point)) })
const usableStrokes = (value) => (Array.isArray(value) ? value.filter((stroke) => isRecord(stroke) && Array.isArray(stroke.points) && stroke.points.length) : [])

/** A placed figure, symbol or graph is as large as its width; an ordinary line reaches half its width past its points. */
const strokeReach = (stroke) => Math.max(1, finite(stroke.baseWidth, 4)) / 2

export const strokeBounds = (strokes) => {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const stroke of strokes) {
    const reach = strokeReach(stroke)
    for (const point of stroke.points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
      if (point.x - reach < box.minX) box.minX = point.x - reach
      if (point.x + reach > box.maxX) box.maxX = point.x + reach
      if (point.y - reach < box.minY) box.minY = point.y - reach
      if (point.y + reach > box.maxY) box.maxY = point.y + reach
    }
  }
  return box
}

/** How a stroke was drawn, without its place and look. */
export const strokeRhythm = (stroke) => {
  let hash = 0x811c9dc5
  const feed = (value) => { hash = Math.imul(hash ^ (Math.round((Number(value) || 0) * 1000) | 0), 0x01000193) >>> 0 }
  for (const point of stroke.points) { feed(point.pressure || 0.5); feed(point.t) }
  return `${stroke.points.length}:${hash}`
}
/** Everything of a stroke but its place: the same on every sheet size, so an inserted stroke is found again. */
const strokeSignature = (stroke) => {
  return `${strokeRhythm(stroke)}:${stroke.color ?? ''}:${stroke.layerId ?? ''}:${stroke.symbolId ?? stroke.figureId ?? ''}`
}

const inkFields = (ink) => {
  const { strokes: _strokes, sections: _sections, inkHistory: _history, constructionLayers: _layers, activeConstructionLayer: _active, pdfLayout: _layout, id: _id, imageRelativePath: _image, dataRelativePath: _data, ...rest } = ink
  return rest
}

const readLayers = (ink, strokes) => {
  const layers = []
  const seen = new Set()
  for (const entry of Array.isArray(ink?.constructionLayers) ? ink.constructionLayers : []) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 64 || seen.has(entry.id)) continue
    seen.add(entry.id)
    layers.push({ ...entry })
  }
  layers.sort((left, right) => finite(left.order, 0) - finite(right.order, 0))
  for (const stroke of strokes) {
    if (stroke.construction !== true && !stroke.layerId) continue
    const id = stroke.layerId || DEFAULT_LAYER
    if (seen.has(id)) continue
    seen.add(id)
    layers.push({ id, name: '', visible: true, locked: false, order: layers.length })
  }
  return layers
}

const hiddenStrokes = (sections) => sections.flatMap((section) => (isRecord(section.hidden)
  ? [...usableStrokes(section.hidden.strokes), ...hiddenStrokes(Array.isArray(section.hidden.sections) ? section.hidden.sections.filter(isRecord) : [])]
  : []))

/** The strokes, sections, layers and other fields of a stored ink document, for the page rules (pages.mjs). */
export const readInkParts = (ink) => {
  const strokes = usableStrokes(ink?.strokes)
  return { strokes, sections: shownSections(ink?.sections), layers: ink ? readLayers(ink, strokes) : [], fields: ink ? inkFields(ink) : null }
}

export const markersOf = { strip: (text) => text.replace(INK_MARKER_LINE, '').replace(WORKSHEET_MARKER, '') }

// ---- the part ---------------------------------------------------------------------------------------------------

const boxesOf = (payload) => (Array.isArray(payload?.textFields) ? payload.textFields.filter(isRecord) : [])
const linksOf = (payload) => (Array.isArray(payload?.noteLinks) ? payload.noteLinks.filter(isRecord) : [])
const annotationsOf = (payload) => (Array.isArray(payload?.annotations) ? payload.annotations.filter(isRecord) : [])

/** Painted sheet: the saved ink page, at least as wide as the pane the notes are shown in. */
const paintedSheet = (payload, pane, height) => {
  const sheet = sheetOf(payload?.ink)
  return { ...sheet, paintedWidth: Math.max(sheet.width, finite(pane, PAPER)), paintedHeight: Math.max(payload?.ink ? sheet.height : 0, finite(height, 0)) || 1273 }
}

const placeOnSheet = (item, sheet) => ({
  x: finite(item.x, 0) * sheet.paintedWidth - sheet.originX,
  y: finite(item.y, 0) * (item.aspect > 0 ? item.aspect * sheet.paintedWidth : sheet.paintedHeight) - sheet.originY,
})

/** Maps every coordinate of a study annotation (0-1 of a page or sheet). */
const mapAnnotation = (item, at, scale) => {
  switch (item.kind) {
    case 'callout': {
      const [ax, ay] = at(item.ax, item.ay)
      const [lx, ly] = at(item.lx, item.ly)
      return { ...item, ax, ay, lx, ly }
    }
    case 'stroke':
    case 'measure':
      return { ...item, pts: item.pts.map(([x, y]) => at(x, y)) }
    case 'image': {
      const [x, y] = at(item.x, item.y)
      return { ...item, x, y, w: item.w * scale }
    }
    case 'terms':
      return item
    default: {
      const [x, y] = at(item.x, item.y)
      return { ...item, x, y }
    }
  }
}
const annotationYs = (item) => (item.kind === 'callout' ? [item.ay, item.ly] : item.pts ? item.pts.map((point) => point[1]) : item.kind === 'terms' ? [] : [item.y])
export { mapAnnotation }

/**
 * Left edge (from the text origin) and width of the block a PDF has on a typed sheet, the space between its pages
 * (styles.css .worksheet-layer). The 18 px inset is only for a sheet without an ink page; what is written on the PDF brings one.
 */
export const blockGeometry = (pane) => ({ left: 0, width: Math.min(PAPER, Math.max(200, pane - 36)), gap: 24, border: 1 })

/** Px the blocks below the text take, with the space after each; one list of page ratios (height / width) per block. */
export const flowBlocksHeight = (blocks, pane) => {
  const { width, gap, border } = blockGeometry(pane)
  return blocks.reduce((sum, ratios) => sum + ratios.reduce((all, ratio) => all + (width - 2 * border) * ratio + 2 * border, 0) + gap * Math.max(0, ratios.length - 1) + BLOCK_GAP, 0)
}

/** True for a worksheet that stands in the flow below the text (a PDF, a web page, a picture never placed). */
export const isFlowWorksheet = (document) => document.kind !== 'image' || !isRecord(document.placement)

/**
 * A typed or handwritten note as a part. `worksheets` are its worksheet documents; `pane` the paper px the open sheet
 * is wide now, `sheetHeight` the height its content needs when it is shown (contentShown; also for old boxes without a basis).
 */
export const partFromNote = ({ body, payload: stored, worksheets = [], pane = PAPER, sheetHeight = 0, column = PAPER }) => {
  const payload = scaleInkPage(stored, drawnPart(column, sheetKind(body, worksheets), stored?.ink, contentShown(stored?.ink, sheetHeight)))
  const ink = isRecord(payload?.ink) ? payload.ink : null
  const sheet = paintedSheet(payload, pane, sheetHeight)
  const strokes = usableStrokes(ink?.strokes).map((stroke) => mapStroke(stroke, (point) => ({ ...point, x: finite(point.x, 0) * sheet.width - sheet.originX, y: finite(point.y, 0) * sheet.height - sheet.originY })))
  const sections = shownSections(ink?.sections).map((section) => ({
    ...section,
    top: finite(section.top, 0) * sheet.height - sheet.originY,
    bodyTop: finite(section.bodyTop, 0) * sheet.height - sheet.originY,
    ...(finite(section.left, 0) > 0 ? { left: section.left * sheet.width - sheet.originX } : { left: null }),
    ...(finite(section.width, 1) < 1 ? { width: section.width * sheet.width - sheet.originX } : { width: null }),
    ...(isRecord(section.hidden) ? { hidden: { ...section.hidden, originX: sheet.originX } } : {}),
  }))
  const wanted = new Set(worksheetIdsIn(body))
  const usedWorksheets = worksheets.filter((document) => wanted.has(document.id))
  const missing = [...wanted].filter((id) => !usedWorksheets.some((document) => document.id === id))
  const text = body.replace(INK_MARKER_LINE, '').replace(TRAILING_MARKERS, '').replace(/^(?:[ \t]*\r?\n)+/u, (lead) => lead.replace(/[ \t\r]/gu, '')).replace(/\s+$/u, '')
  return {
    text: text.trim() ? text : '',
    /** Worksheets whose marker stood at the end of the text (the others keep their line in the text). */
    tail: worksheetIdsIn(body).filter((id) => !worksheetIdsIn(text).includes(id)),
    missing,
    inkFields: ink ? inkFields(ink) : null,
    strokes,
    sections,
    layers: ink ? readLayers(ink, [...strokes, ...hiddenStrokes(sections)]) : [],
    boxes: boxesOf(payload).filter((box) => typeof box.text === 'string' && box.text.trim()).map((box) => ({ ...box, ...placeOnSheet(box, sheet), width: finite(box.width, 0.32) * sheet.paintedWidth })),
    links: linksOf(payload).map((link) => ({ ...link, ...placeOnSheet(link, sheet) })),
    annotations: annotationsOf(payload).map((item) => mapAnnotation(item, (x, y) => [x * sheet.paintedWidth - sheet.originX, y * sheet.paintedHeight - sheet.originY], sheet.paintedWidth)),
    worksheets: usedWorksheets.map((document) => (isFlowWorksheet(document) ? { document, flow: true } : {
      document,
      flow: false,
      x: document.placement.x * column - sheet.originX,
      y: document.placement.y * column - sheet.originY,
      width: document.placement.width * column,
      height: document.placement.width * column * finite(document.aspect, 0.75),
    })),
    /** Where the blocks below the text begin when the part has no text of its own. */
    flowTop: FLOW_TOP.alone,
  }
}

/** Highest and lowest paper px of what is placed freely (text in the flow is not counted). */
export const placedBounds = (part) => {
  const box = strokeBounds(part.strokes)
  const add = (x1, y1, x2, y2) => {
    box.minX = Math.min(box.minX, x1); box.minY = Math.min(box.minY, y1)
    box.maxX = Math.max(box.maxX, x2); box.maxY = Math.max(box.maxY, y2)
  }
  for (const section of part.sections) add(0, section.top, 0, section.bodyTop)
  for (const item of part.boxes) add(item.x, item.y, item.x + item.width, item.y + (item.height ?? boxHeight(item)))
  for (const link of part.links) add(link.x, link.y, link.x + 24, link.y + 24)
  for (const item of part.worksheets) if (!item.flow) add(item.x, item.y, item.x + item.width, item.y + item.height)
  for (const item of part.annotations) for (const y of annotationYs(item)) { box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y + 24) }
  return box
}

/** A rough height of a box (its real one is the browser's): lines of about half a character width per px of font. */
const boxHeight = (box) => {
  const size = finite(box.fontSize, 16)
  const perLine = Math.max(6, Math.floor(finite(box.width, 288) / (size * 0.52)))
  const lines = String(box.text ?? '').split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0)
  return lines * size * 1.5 + 12
}

export const partIsEmpty = (part) => !part.text && !part.strokes.length && !part.sections.length && !part.boxes.length
  && !part.links.length && !part.worksheets.length && !part.annotations.some((item) => item.kind !== 'terms' || item.list?.length)

// ---- limits -----------------------------------------------------------------------------------------------------

/** Throws before anything is written when the two notes together are more than one note may hold. */
export const checkCounts = (payload, part) => {
  const boxes = boxesOf(payload).length
  if (boxes + part.boxes.length > LIMITS.boxes) throw new NoteInsertError('too-many-boxes', { have: boxes, add: part.boxes.length, max: LIMITS.boxes })
  if (part.boxes.some((box) => box.text.length > LIMITS.boxChars)) throw new NoteInsertError('box-too-long')
  const annotations = annotationsOf(payload)
  const own = annotations.filter((item) => item.kind !== 'terms')
  const added = part.annotations.filter((item) => item.kind !== 'terms')
  if (own.length + added.length + 1 > LIMITS.annotations && added.length) throw new NoteInsertError('too-many-annotations', { max: LIMITS.annotations })
  const images = [...own, ...added].filter((item) => item.kind === 'image')
  if (added.some((item) => item.kind === 'image')
    && (images.length > LIMITS.annotationImages || images.reduce((sum, item) => sum + String(item.src ?? '').length, 0) > LIMITS.annotationImageChars)) throw new NoteInsertError('too-many-annotations', { max: LIMITS.annotationImages })
  const terms = new Set([...annotations, ...part.annotations].filter((item) => item.kind === 'terms').flatMap((item) => item.list ?? []))
  if (terms.size > LIMITS.terms && part.annotations.some((item) => item.kind === 'terms')) throw new NoteInsertError('too-many-annotations', { max: LIMITS.terms })
  if (part.layers.length) {
    const have = readLayers(payload?.ink, [...usableStrokes(payload?.ink?.strokes)]).length
    if (Math.max(have, 1) + part.layers.length > LIMITS.layers) throw new NoteInsertError('too-many-layers', { have, add: part.layers.length, max: LIMITS.layers })
  }
}

// ---- planning ---------------------------------------------------------------------------------------------------

/**
 * Gives every object of the part a new identity. The ids of a source that already went into this note (or of the note
 * itself) are in the note, and an id that is free today may be taken by another device tomorrow, so all are replaced.
 * The construction layers keep their names; the default layer of the source becomes a layer of its own.
 */
const withNewIds = (part, worksheetIds) => {
  const boxIds = new Map(part.boxes.map((box) => [box.id, freshId('tf-')]))
  const sectionIds = new Map()
  const collect = (sections) => { for (const section of sections) { sectionIds.set(section.id, freshId('section-')); if (isRecord(section.hidden)) collect((section.hidden.sections ?? []).filter(isRecord)) } }
  collect(part.sections)
  const layerIds = new Map(part.layers.map((layer) => [layer.id, freshId('l')]))
  const stroke = (item) => ({
    ...item,
    ...(typeof item.id === 'string' ? { id: freshId('s-') } : {}),
    ...(item.construction === true || item.layerId ? { construction: true, layerId: layerIds.get(item.layerId || DEFAULT_LAYER) } : {}),
  })
  const section = (item) => ({
    ...item,
    id: sectionIds.get(item.id),
    ...(item.parentId ? { parentId: sectionIds.get(item.parentId) ?? null } : {}),
    ...(isRecord(item.hidden) ? { hidden: {
      ...item.hidden,
      strokes: usableStrokes(item.hidden.strokes).map(stroke),
      ...(item.hidden.sections ? { sections: item.hidden.sections.filter(isRecord).map(section) } : {}),
      ...(item.hidden.pictures ? { pictures: item.hidden.pictures.flatMap((entry) => (worksheetIds.has(entry?.id) ? [{ ...entry, id: worksheetIds.get(entry.id) }] : [])) } : {}),
      ...(item.hidden.textFields ? { textFields: item.hidden.textFields.flatMap((entry) => (boxIds.has(entry?.id) ? [{ ...entry, id: boxIds.get(entry.id) }] : [])) } : {}),
    } } : {}),
  })
  return {
    ...part,
    text: retargetWorksheets(part.text, worksheetIds),
    tail: part.tail.flatMap((id) => (worksheetIds.has(id) ? [worksheetIds.get(id)] : [])),
    strokes: part.strokes.map(stroke),
    sections: part.sections.map(section),
    layers: part.layers.map((layer) => ({ ...layer, id: layerIds.get(layer.id) })),
    boxes: part.boxes.map((box) => ({ ...box, id: boxIds.get(box.id) })),
    links: part.links.map((link) => ({ ...link, id: freshId('nl-') })),
    annotations: part.annotations.map((item) => (item.kind === 'terms' ? item : { ...item, id: freshId('an-') })),
    worksheets: part.worksheets.map((item) => ({ ...item, document: { ...item.document, id: worksheetIds.get(item.document.id) } })),
  }
}
export { withNewIds }

const shiftPart = (part, dx, dy) => ({
  ...part,
  strokes: part.strokes.map((stroke) => mapStroke(stroke, (point) => ({ ...point, x: point.x + dx, y: point.y + dy }))),
  sections: part.sections.map((section) => ({
    ...section,
    top: section.top + dy,
    bodyTop: section.bodyTop + dy,
    left: section.left === null ? null : section.left + dx,
    width: section.width === null ? null : section.width + dx,
  })),
  boxes: part.boxes.map((box) => ({ ...box, x: box.x + dx, y: box.y + dy })),
  links: part.links.map((link) => ({ ...link, x: link.x + dx, y: link.y + dy })),
  annotations: part.annotations.map((item) => mapAnnotation(item, (x, y) => [x + dx, y + dy], 1)),
  worksheets: part.worksheets.map((item) => (item.flow ? item : { ...item, x: item.x + dx, y: item.y + dy })),
})
export { shiftPart }

/** The blocks of Markdown text as text boxes at the heights they had in the source (a target that cannot take lines). */
export const textAsBoxes = (blocks, fontSize) => blocks.filter((block) => block.text.trim()).map((block) => ({
  id: freshId('src-'),
  page: 1,
  x: TEXT_LEFT - 8,
  y: block.top - 6,
  width: finite(block.width, PAPER - 2 * TEXT_LEFT) + 16,
  height: block.height + 12,
  fontSize: clamp(Math.round(finite(fontSize, 16)), 10, 48),
  text: block.text,
}))

/**
 * Where the part goes on a typed note and what it looks like there. `geometry` is measured on the open sheet, in paper
 * px from its top-left corner: `textBottom` (bottom edge of the last written line), `lineHeight`, `contentBottom`
 * (lowest edge of everything on the sheet), `flowBottom` (end of the blocks below the text, when there are any), `pane`,
 * `sheetHeight`, `shown` (what the stored ink page covers) and `room` (the least height of any sheet in this window).
 * `flowHeight` and `textBottom` are the height of the source's blocks and the end of its text on its own sheet, when
 * known. `textBlocks` (the source's text with the place of each block) is needed when the target has such blocks.
 */
export const planNoteInsert = ({ target: stored, part: source, geometry, worksheetIds = new Map(), textBlocks = null, fontSize = 16, flowHeight = 0, textBottom: sourceTextBottom = 0 }) => {
  const column = clamp(finite(geometry.column, PAPER), 200, PAPER)
  const kindBefore = sheetKind(stored.body, stored.worksheets)
  const target = { ...stored, payload: scaleInkPage(stored.payload, drawnPart(column, kindBefore, stored.payload?.ink, geometry.shown)) }
  if (source.missing.length) throw new NoteInsertError('missing-picture')
  if (partIsEmpty(source)) throw new NoteInsertError('empty')
  const body = target.body
  const sheet = paintedSheet(target.payload, geometry.pane, geometry.sheetHeight)
  const targetFlows = target.worksheets.some(isFlowWorksheet)
  const sourceFlows = source.worksheets.some((item) => item.flow)
  let part = source
  if (targetFlows && source.text) {
    // Blocks (PDF pages, web pages) always stand below all text: lines put above them would push them off their ink.
    if (sourceFlows || !textBlocks) throw new NoteInsertError('blocks-in-both')
    const boxes = textAsBoxes(textBlocks, fontSize)
    part = { ...source, text: '', tail: [...worksheetIdsIn(source.text), ...source.tail], boxes: [...boxes, ...source.boxes] }
  }
  checkCounts(target.payload, part)
  part = withNewIds(part, worksheetIds)

  const line = clamp(finite(geometry.lineHeight, DEFAULT_LINE), 8, 200)
  const own = strokeBounds(usableStrokes(target.payload?.ink?.strokes).map((stroke) => mapStroke(stroke, (point) => ({ x: point.x * sheet.width, y: point.y * sheet.height }))))
  // Measured on the open sheet; ink and boxes that arrived by sync since then are counted from the note itself.
  const boxBottom = Math.max(0, ...boxesOf(target.payload).map((box) => placeOnSheet(box, sheet).y + sheet.originY + 24))
  const noteBottom = Math.max(0, ...annotationsOf(target.payload).flatMap(annotationYs).map((y) => y * sheet.paintedHeight + 24))
  const contentBottom = Math.max(finite(geometry.contentBottom, 0), boxBottom, noteBottom, Number.isFinite(own.maxY) ? own.maxY : 0) - sheet.originY
  const textBottom = finite(geometry.textBottom, TEXT_TOP + line) - sheet.originY
  const blank = !body.slice(0, insertionOffset(body)).trim()
  const bounds = placedBounds(part)
  const untouched = blank && contentBottom <= Math.max(TEXT_TOP, textBottom) + 1 && !target.worksheets.length
  const partTop = Math.min(part.text ? TEXT_TOP : Infinity, bounds.minY, sourceFlows ? part.flowTop : Infinity)

  let newlines = 0
  let dy = 0
  if (!untouched) {
    const wanted = contentBottom + INSERT_GAP - partTop
    if (part.text || (sourceFlows && !targetFlows)) {
      // Whole empty lines push the part below everything that stands on the sheet. The line the text ends on counts.
      const firstLine = (count) => textBottom + (count - 1) * line
      // In a part without text the blocks start below the last empty line.
      const offsetOf = (count) => (part.text ? firstLine(count) - TEXT_TOP : firstLine(count) + FLOW_SLACK - part.flowTop)
      newlines = Math.max(part.text ? 2 : 1, Math.ceil((wanted - offsetOf(0)) / line - 1e-6))
      dy = offsetOf(newlines)
    } else if (sourceFlows) {
      const next = finite(geometry.flowBottom, NaN) - sheet.originY
      if (!Number.isFinite(next)) throw new NoteInsertError('blocks-in-both')
      dy = next - part.flowTop
      if (dy + partTop < contentBottom - 1) throw new NoteInsertError('blocks-in-both')
    } else {
      dy = wanted
    }
  }
  if (newlines > 4000) throw new NoteInsertError('sheet-too-long')
  const moved = shiftPart(part, 0, dy)
  const offset = insertionOffset(body)
  const head = body.slice(0, offset)
  const rest = body.slice(offset)
  const tail = part.tail.map((id) => `<!-- fanotes-worksheet:${id} -->`).join('\n')
  const chunk = part.text ? `${'\n'.repeat(newlines)}${part.text}` : tail && newlines ? '\n'.repeat(newlines) : ''
  // One contiguous piece; every character the note had stays, also the white space before its hidden markers.
  const lead = tail && (chunk ? !chunk.endsWith('\n') : Boolean(head)) ? '\n' : ''
  const piece = `${chunk}${lead}${tail}`
  const inserted = piece && rest && !/^\r?\n/u.test(rest) ? `${piece}\n` : piece && !rest ? `${piece}\n` : piece
  const afterBody = `${head}${inserted}${rest}`
  const { text: _text, tail: _tail, missing: _missing, flowTop: _flowTop, flowHeight: _flowHeight, ...objects } = moved
  const blocksTop = part.text ? (sourceTextBottom > 0 ? dy + sourceTextBottom + FLOW_SLACK : 0) : sourceFlows ? dy + part.flowTop : 0
  const contentEnd = blocksTop > 0 ? blocksTop + (part.flowHeight ?? flowHeight) + SHEET_PAD + sheet.originY : 0
  return {
    id: freshId('ins-'),
    kind: 'note',
    beforeBody: body,
    afterBody,
    inserted,
    /** Where it was put in the text. */
    offset,
    chunk,
    tail,
    dy,
    /** Paper px from the text origin where the inserted text (or else the part) begins, for scrolling there and for checks. */
    top: part.text ? dy + TEXT_TOP : dy + partTop,
    /** What the app measures after the insertion to correct a wrong estimate: the first line, the first block, nothing. */
    anchor: part.text ? { kind: 'text', offset: head.length + newlines, y: dy + TEXT_TOP } : sourceFlows ? { kind: 'flow', id: moved.worksheets.find((item) => item.flow).document.id, y: dy + part.flowTop } : null,
    ...objects,
    textBoxes: part !== source && targetFlows && Boolean(source.text),
    worksheetIds: moved.worksheets.map((item) => item.document.id),
    pane: finite(geometry.pane, PAPER),
    /** Paper px the text column is wide: the unit of placed pictures, and of the ink page (drawnPart). */
    column,
    /** The sheet without and with the part (sheetKind). */
    kindBefore,
    kindAfter: kindBefore === 'placed' || moved.worksheets.some((item) => !item.flow) ? 'placed' : worksheetIdsIn(afterBody).length ? 'flow' : '',
    sheetHeight: finite(geometry.sheetHeight, 0),
    /** Paper px the sheet needs for what stands on it (storeInkPage). */
    needed: Math.max(contentEnd, finite(geometry.room, 0), worksheetIdsIn(body).length ? finite(geometry.sheetHeight, 0) : 0),
    termsBefore: annotationsOf(target.payload).find((item) => item.kind === 'terms')?.list ?? [],
    before: beforeOf(target.payload),
    ownPlaces: ownPlaces(target.payload),
  }
}

const beforeOf = (payload) => (payload?.ink ? { ...sheetOf(payload.ink), hadInk: true, transcript: payload.ink.searchTranscript ?? '' } : { hadInk: false })
/** Where the note's own boxes, links and annotations stand before the insertion, as they are stored: an undo gives exactly that back. */
const ownPlaces = (payload) => ({
  items: Object.fromEntries([...boxesOf(payload), ...linksOf(payload)].filter((item) => item.id).map(({ id, x, y, width, aspect }) => [id, { x, y, width, aspect }])),
  annotations: Object.fromEntries(annotationsOf(payload).filter((item) => item.id && item.kind !== 'terms').map((item) => [item.id, item])),
})
const NEAR_SHARE = 2e-5
const near = (left, right) => (typeof left === 'number' && typeof right === 'number' ? Math.abs(left - right) < NEAR_SHARE
  : isRecord(left) && isRecord(right) ? [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => near(left[key], right[key]))
    : Array.isArray(left) && Array.isArray(right) ? left.length === right.length && left.every((value, index) => near(value, right[index])) : left === right)

/** What stands where it stood before (the sheet grew and shrank, which rounds) gets its stored place back to the last digit. */
const withOwnPlaces = (payload, placed) => {
  const { items = {}, annotations = {} } = placed.ownPlaces ?? {}
  const old = (placed.before.hadInk ? placed.before.height : placed.sheetHeight || 1273) / Math.max(placed.before.width ?? PAPER, placed.pane)
  const item = (entry) => {
    const before = Object.hasOwn(items, entry.id) ? items[entry.id] : null
    if (!before || !near(entry.x, before.x) || !near(entry.width, before.width) || !near(entry.y * finite(entry.aspect, old), before.y * finite(before.aspect, old))) return entry
    const { x: _x, y: _y, width: _width, aspect: _aspect, ...rest } = entry
    return { ...rest, ...Object.fromEntries(Object.entries(before).filter(([, value]) => value !== undefined)) }
  }
  return {
    ...payload,
    ...(payload.textFields ? { textFields: boxesOf(payload).map(item) } : {}),
    ...(payload.noteLinks ? { noteLinks: linksOf(payload).map(item) } : {}),
    ...(payload.annotations ? { annotations: annotationsOf(payload).map((entry) => (Object.hasOwn(annotations, entry.id) && near(entry, annotations[entry.id]) ? annotations[entry.id] : entry)) } : {}),
  }
}

const sameText = (left, right) => String(left ?? '').replace(/\r\n?/gu, '\n').trimEnd() === String(right ?? '').replace(/\r\n?/gu, '\n').trimEnd()
/** Whether somebody wrote in an inserted text box or callout since. One that was only moved may go with the rest. */
export const placedTextEdited = (payload, placed) => {
  const added = new Map([...placed.boxes, ...placed.annotations].filter((item) => item.kind !== 'terms').map((item) => [item.id, item]))
  return [...boxesOf(payload), ...annotationsOf(payload)].some((item) => added.has(item.id) && !sameText(item.text, added.get(item.id).text))
}

/** The worksheet documents of a placed part, as they are stored (new ids, new places). `originOf` the sheet they land on. */
export const placedWorksheets = (placed, payload) => {
  const sheet = sheetOf(payload?.ink)
  const page = placed.kind === 'pages'
  const unit = finite(placed.column, PAPER)
  return placed.worksheets.map((item) => {
    if (item.flow || page) return item.document
    return { ...item.document, placement: { x: clamp((item.x + sheet.originX) / unit, 0, 1), y: clamp((item.y + sheet.originY) / unit, 0, 2000), width: clamp(item.width / unit, 0.08, 1) } }
  })
}

// ---- writing ----------------------------------------------------------------------------------------------------

/**
 * Gives the sheet another size without moving anything on it: ink, undo history, folded sections, text boxes, links and
 * study annotations keep their paper px (what the board does when the sheet grows while writing).
 */
export const resizeSheet = (payload, next, pane, paintedHeight) => {
  const ink = payload.ink
  if (!ink) return payload
  const from = sheetOf(ink)
  const padX = finite(next.padX, 0)
  const width = next.width
  const height = next.height
  if (width === from.width && height === from.height && !padX) return payload
  const move = (point) => ({ ...point, x: (point.x * from.width + padX) / width, y: (point.y * from.height) / height })
  const strokes = (list) => usableStrokes(list).map((stroke) => mapStroke(stroke, move))
  const edge = (value, full) => (value === undefined || value === full ? value : clamp((value * from.width + padX) / width, 0, 1))
  // What the app cannot read either is kept as it is stored.
  const sections = Array.isArray(ink.sections) ? ink.sections.map((stored) => (readableSection(stored) ? withReadEdges(stored) : stored)).map((section) => (!readableSection(section) ? section : {
    ...section,
    top: section.top * from.height / height,
    bodyTop: section.bodyTop * from.height / height,
    ...(section.left ? { left: edge(section.left, 0) } : {}),
    ...(section.width !== undefined ? { width: edge(section.width, 1) } : {}),
    ...(padX && hiddenBox(section.hidden) ? { hidden: padHidden(section.hidden, padX) } : {}),
  })) : undefined
  const oldPainted = Math.max(from.width, pane)
  const newPainted = Math.max(width, pane)
  const oldHeight = Math.max(from.height, finite(paintedHeight, 0))
  const newHeight = Math.max(height, finite(paintedHeight, 0))
  const history = isRecord(ink.inkHistory) ? { ...ink.inkHistory, extras: Array.isArray(ink.inkHistory.extras) ? strokes(ink.inkHistory.extras) : [] } : undefined
  return {
    ...movePlaced(payload, { oldPainted, newPainted, oldHeight, newHeight, padX }),
    ink: {
      ...ink,
      sourceWidth: width,
      sourceHeight: height,
      ...(padX || ink.sourceOriginX !== undefined ? { sourceOriginX: Math.max(0, from.originX + padX) } : {}),
      strokes: strokes(ink.strokes),
      ...(sections ? { sections } : {}),
      ...(history ? { inkHistory: history } : {}),
    },
  }
}

const padHidden = (hidden, padX) => {
  const width = hidden.widthPx + padX
  return {
    ...hidden,
    widthPx: width,
    ...(Array.isArray(hidden.strokes) ? { strokes: hidden.strokes.map((stroke) => (usableStrokes([stroke]).length ? mapStroke(stroke, (point) => ({ ...point, x: (point.x * hidden.widthPx + padX) / width })) : stroke)) } : {}),
    ...(Array.isArray(hidden.sections) ? { sections: hidden.sections.map((section) => (hiddenBox(section?.hidden) ? { ...section, hidden: padHidden(section.hidden, padX) } : section)) } : {}),
  }
}

/** Text boxes, links and annotations of a typed note after its painted sheet changed size. */
const movePlaced = (payload, { oldPainted, newPainted, oldHeight, newHeight, padX }) => {
  const x = (value) => clamp((value * oldPainted + padX) / newPainted, 0, 1)
  const item = (entry) => {
    const aspect = entry.aspect > 0 ? entry.aspect : oldHeight / oldPainted
    const y = entry.y * aspect * oldPainted
    const basis = clamp(round6(Math.max(aspect * oldPainted, newHeight) / newPainted), 0.05, 200)
    return { ...entry, x: x(entry.x), y: clamp(y / (basis * newPainted), 0, 1), aspect: basis, ...(entry.width !== undefined ? { width: clamp(entry.width * oldPainted / newPainted, LIMITS.boxWidthMin, LIMITS.boxWidthMax) } : {}) }
  }
  return {
    ...payload,
    ...(payload.textFields ? { textFields: boxesOf(payload).map(item) } : {}),
    ...(payload.noteLinks ? { noteLinks: linksOf(payload).map(item) } : {}),
    ...(payload.annotations ? { annotations: annotationsOf(payload).map((entry) => mapAnnotation(entry, (px, py) => [x(px), clamp(py * oldHeight / newHeight, 0, 1)], oldPainted / newPainted)) } : {}),
  }
}

const insertBody = (body, placed) => {
  // A save may have added or dropped line ends at the very end of the file.
  if (body.trimEnd() === placed.beforeBody.trimEnd()) return placed.afterBody
  if (!placed.chunk && !placed.tail) return body
  // The note's text changed since (a sync, typing): the part was planned below the old text.
  throw new NoteInsertError('changed')
}

/**
 * Where `piece` of the insertion stands in `body`; -1 when it is gone. The same note inserted twice leaves the same text
 * twice: the one whose surroundings are those of this insertion is meant; when that does not tell them apart, none is.
 */
const findPlacedText = (body, piece, placed) => {
  const start = finite(placed.offset, 0)
  const before = placed.afterBody.slice(0, start)
  const after = placed.afterBody.slice(start + placed.inserted.length)
  const alike = (at) => {
    const end = at + piece.length
    let same = 0
    while (same < before.length && same < at && before[before.length - 1 - same] === body[at - 1 - same]) same += 1
    let next = 0
    while (next < after.length && end + next < body.length && after[next] === body[end + next]) next += 1
    return same + next
  }
  let best = -1
  let score = -1
  let tie = false
  for (let at = body.indexOf(piece); at >= 0; at = body.indexOf(piece, at + 1)) {
    const found = alike(at)
    if (found > score) { best = at; score = found; tie = false } else if (found === score) tie = true
  }
  if (tie) throw new NoteInsertError('changed')
  return best
}

const removeBody = (body, placed) => {
  if (body.trimEnd() === placed.afterBody.trimEnd()) return placed.beforeBody
  const whole = placed.inserted ? findPlacedText(body, placed.inserted, placed) : -1
  if (whole >= 0) return `${body.slice(0, whole)}${body.slice(whole + placed.inserted.length)}`
  // A picture of the part was deleted since (its marker is gone): the rest still goes.
  let next = body
  if (placed.chunk) {
    const at = findPlacedText(next, placed.chunk, placed)
    if (at < 0) throw new NoteInsertError('changed')
    next = `${next.slice(0, at)}${next.slice(at + placed.chunk.length)}`
  }
  for (const marker of placed.tail ? placed.tail.split('\n') : []) next = next.replace(`\n${marker}`, '').replace(marker, '')
  return next
}

const uniqueName = (name, used) => {
  const base = name || ''
  if (!base || !used.has(base)) { if (base) used.add(base); return base }
  for (let count = 2; ; count += 1) {
    const candidate = `${base.slice(0, 54)} (${count})`
    if (!used.has(candidate)) { used.add(candidate); return candidate }
  }
}

/** First point of a stroke in the px its ink page is stored in. */
const storedPoint = (stroke, sheet) => [stroke.points[0].x * sheet.width - sheet.originX, stroke.points[0].y * sheet.height - sheet.originY]
const ownInkKey = (signature, x, y) => `${signature}@${Math.round(x)}:${Math.round(y)}`
/**
 * The note's own strokes as an insertion stores them. A sheet with a placed picture may turn out higher than planned (its
 * text is laid out late), and is then drawn stretched, the ink with it: that is no place anybody gave these strokes.
 */
const ownInkOf = (ink, placed) => {
  const own = usableStrokes(ink?.strokes)
  return inkKeys(ink, [...own.slice(0, own.length - placed.strokes.length), ...usableStrokes(ink?.inkHistory?.extras)])
}
const inkKeys = (ink, strokes = [...usableStrokes(ink?.strokes), ...usableStrokes(ink?.inkHistory?.extras)]) => {
  const sheet = sheetOf(ink)
  return strokes.map((stroke) => ownInkKey(strokeRhythm(stroke), ...storedPoint(stroke, sheet)))
}
/** Whether a stroke of `ink` stands where `keys` has it (inkKeys). */
const standsIn = (keys, ink) => {
  const known = new Set(keys)
  const sheet = sheetOf(ink)
  return (stroke) => {
    const rhythm = strokeRhythm(stroke)
    const [x, y] = storedPoint(stroke, sheet)
    return [0, -0.1, 0.1].some((dx) => [0, -0.1, 0.1].some((dy) => known.has(ownInkKey(rhythm, x + dx, y + dy))))
  }
}
/** The strokes of the page, and those its drawing history keeps, times `factor` in height where `which` says so. */
const stretchStrokes = (ink, factor, which) => {
  const each = (list) => usableStrokes(list).map((stroke) => (which(stroke) ? mapStroke(stroke, (point) => ({ ...point, y: point.y * factor })) : stroke))
  return { ...ink, strokes: each(ink.strokes), ...(Array.isArray(ink.inkHistory?.extras) ? { inkHistory: { ...ink.inkHistory, extras: each(ink.inkHistory.extras) } } : {}) }
}
/**
 * The note measured in drawn px, for taking the part out. What was written or moved since stands where the sheet showed
 * it; the strokes that stand as the insertion stored them go back to where they were before it.
 */
const drawnInkPage = (payload, placed, { shown, drawn } = {}) => {
  const factor = drawnPart(placed.column, placed.kindAfter, payload?.ink, shown)
  const scaled = scaleInkPage(payload, factor)
  const back = drawnPart(placed.column, placed.kindAfter) / factor
  if (!placed.ownInk?.length || !isRecord(payload?.ink) || Math.abs(back - 1) < 1e-9) return scaled
  const untouched = standsIn(placed.ownInk, payload.ink)
  return { ...scaled, ink: stretchStrokes(scaled.ink, back, (stroke) => untouched(stroke) || Boolean(drawn && !drawn.includes(strokeRhythm(stroke)))) }
}

/** What `fitPlaced` needs to know of a page this module just wrote; null without ink. */
export const fitOf = (payload, placed) => (isRecord(payload?.ink) ? { column: placed.column, pane: placed.pane, ink: inkKeys(payload.ink) } : null)
/**
 * The note as an undo or a redo just wrote it (`fit`, see fitOf), on a sheet that turned out higher than its page: the
 * page gets that height, so that nothing is shown stretched any longer. All that is stored stands where it was meant to,
 * what came from another device too; only what was drawn in this window since (`shown.drawn`) is measured on the sheet as
 * it was shown. `shown.column`: the window can have been resized since the insertion.
 */
export const fitPlaced = (state, fit, shown) => {
  const kind = kindNow(state, state.body, '')
  const column = shown.column > 0 ? shown.column : fit.column
  const least = drawnPart(column, kind)
  if (!kind || !isRecord(state.payload?.ink) || !(shown.height > 0) || shown.height / least > LIMITS.sheetHeight) return null
  const factor = drawnPart(column, kind, state.payload.ink, shown.shown) / least
  const payload = scaleInkPage(state.payload, least)
  if (Math.abs(factor - 1) > 1e-9 && shown.drawn?.length) {
    const written = standsIn(fit.ink, state.payload.ink)
    payload.ink = stretchStrokes(payload.ink, factor, (stroke) => shown.drawn.includes(strokeRhythm(stroke)) && !written(stroke))
  }
  return { body: state.body, payload: storeInkPage(payload, kind, { ...fit, column }, shown.height) }
}

/** The note with the placed part in it; `placed` keeps how its own ink is stored now (ownInkOf). `now` stamps the boxes, so a sync keeps them over an older delete (a redo). */
export const applyPlaced = (state, placed, now = Date.now(), shown = 0) => {
  const body = insertBody(state.body, placed)
  placed.kindBefore = kindNow(state, state.body, placed.kindBefore)
  placed.kindAfter = placed.kindBefore === 'placed' || placed.worksheets.some((item) => !item.flow) ? 'placed' : worksheetIdsIn(body).length ? 'flow' : ''
  let payload = { ...scaleInkPage(state.payload, drawnPart(placed.column, placed.kindBefore, state.payload?.ink, shown)) }
  const drawnAs = drawnPart(placed.column, placed.kindAfter)
  const bounds = placedBounds(placed)
  const drawn = placed.strokes.length > 0 || placed.sections.length > 0
  const reaches = drawn || placed.boxes.length > 0 || placed.links.length > 0 || placed.annotations.length > 0
  const had = isRecord(payload.ink)
  if (reaches) {
    if (!had) {
      payload.ink = {
        schemaVersion: 1,
        title: 'Handschrift',
        ...(placed.inkFields ?? {}),
        sourceWidth: Math.max(PAPER, Math.round(placed.pane)),
        sourceHeight: 1273 * drawnAs,
        sourceOriginX: 0,
        sourceOriginY: 0,
        strokes: [],
        searchTranscript: '',
      }
      if (payload.paperStyle) payload.ink.paperStyle = payload.paperStyle
    }
    const sheet = sheetOf(payload.ink)
    const padX = Number.isFinite(bounds.minX) ? Math.max(0, Math.ceil(-(bounds.minX + sheet.originX))) : 0
    const hiddenWidth = Math.max(0, ...placed.sections.map((section) => (hiddenBox(section.hidden) ? section.hidden.widthPx - section.hidden.originX + sheet.originX : 0)))
    const width = Math.max(sheet.width + padX, Math.ceil(Math.max(bounds.maxX, 0) + sheet.originX + padX), Math.min(hiddenWidth, LIMITS.sheetWidth))
    const height = Math.max(sheet.height, Math.ceil(bounds.maxY + sheet.originY + TEXT_SLACK))
    if (height / drawnAs > LIMITS.sheetHeight) throw new NoteInsertError('sheet-too-long')
    if (width > LIMITS.sheetWidth) throw new NoteInsertError('sheet-too-wide')
    payload = resizeSheet(payload, { width, height, padX }, placed.pane, had ? 0 : placed.sheetHeight)
    const now2 = sheetOf(payload.ink)
    if (drawn) payload.ink = withPlacedInk(payload.ink, placed, now2)
    const painted = Math.max(now2.width, placed.pane)
    const aspect = clamp(round6(now2.height / painted), 0.05, 200)
    const at = (item) => ({ x: clamp((item.x + now2.originX) / painted, 0, 1), y: clamp((item.y + now2.originY) / (aspect * painted), 0, 1), aspect })
    if (placed.boxes.length) {
      payload.textFields = [...boxesOf(payload), ...placed.boxes.map(({ height: _height, side: _side, form: _form, ...box }) => ({ ...box, page: 1, ...at(box), width: clamp(box.width / painted, LIMITS.boxWidthMin, LIMITS.boxWidthMax), updatedAt: now }))]
      const added = new Set(placed.boxes.map((box) => box.id))
      if (payload.textFieldTombstones) payload.textFieldTombstones = payload.textFieldTombstones.filter((entry) => !added.has(entry?.id))
    }
    if (placed.links.length) payload.noteLinks = [...linksOf(payload), ...placed.links.map(({ side: _side, ...link }) => ({ ...link, page: 1, ...at(link) }))]
    if (placed.annotations.length) {
      payload.annotations = joinAnnotations(annotationsOf(payload), placed.annotations.map((item) => (item.kind === 'terms' ? item : { ...mapAnnotation(item, (x, y) => [clamp((x + now2.originX) / painted, 0, 1), clamp((y + now2.originY) / now2.height, 0, 1)], 1 / painted), page: 1 })))
    }
  }
  if (isRecord(payload.ink) && worksheetIdsIn(body).length && placed.needed / drawnAs > LIMITS.sheetHeight) throw new NoteInsertError('sheet-too-long')
  const stored = storeInkPage(payload, placed.kindAfter, placed, placed.needed, had ? 0 : placed.sheetHeight)
  placed.ownInk = had && placed.kindAfter === 'placed' ? ownInkOf(stored.ink, placed) : []
  placed.after = stored.ink ? { ...sheetOf(stored.ink), height: sheetOf(stored.ink).height * drawnAs } : null
  return { body, payload: stored }
}

/** The sheet a placed part is about to be put on again: what an undo goes back to. `height` of the open sheet, when known. */
export const beforeAgain = (state, placed, sheet = {}) => {
  const payload = scaleInkPage(state.payload, drawnPart(placed.column, kindNow(state, state.body, placed.kindBefore), state.payload?.ink, sheet.shown))
  return { ...placed, before: beforeOf(payload), ownPlaces: ownPlaces(payload), sheetHeight: sheet.height > 0 ? sheet.height : placed.sheetHeight }
}

/**
 * `later`, put on the sheet while the part `other` was on it, now that `other` is gone (or, `back`, there again): the sheet
 * its own undo goes back to is another one. What was added to the sheet in between stays added.
 */
export const withoutOther = (later, other, back = false) => {
  if (!other.after || !later.before.hadInk) return later
  const base = other.before.hadInk ? other.before : null
  if (!base) return back ? later : { ...later, before: other.before, ownPlaces: other.ownPlaces, sheetHeight: Math.min(later.sheetHeight, other.sheetHeight || later.sheetHeight) }
  const [from, to] = back ? [base, other.after] : [other.after, base]
  const move = (sheet) => (sheet ? { ...sheet, ...Object.fromEntries(['width', 'height', 'originX', 'originY'].map((side) => {
    const more = sheet[side] - from[side]
    return [side, to[side] + (more > from[side] * 0.01 ? more : 0)]
  })) } : sheet)
  const high = (value) => { const more = value - from.height; return to.height + (more > from.height * 0.01 ? more : 0) }
  return { ...later, before: { ...move(later.before), transcript: back ? later.before.transcript : base.transcript }, after: move(later.after), sheetHeight: back ? later.sheetHeight : Math.min(later.sheetHeight, high(later.sheetHeight)), ...(back ? {} : { ownPlaces: other.ownPlaces }) }
}

export const joinAnnotations = (own, added) => {
  const terms = added.find((item) => item.kind === 'terms')
  const rest = added.filter((item) => item.kind !== 'terms')
  if (!terms) return [...own, ...rest]
  const mine = own.find((item) => item.kind === 'terms')
  const list = [...new Set([...(mine?.list ?? []), ...(terms.list ?? [])])]
  return [...own.filter((item) => item.kind !== 'terms'), ...rest, { ...(mine ?? terms), list }]
}

const withPlacedInk = (ink, placed, sheet) => {
  const own = usableStrokes(ink.strokes)
  const stroke = (item) => mapStroke(item, (point) => ({ ...point, x: clamp((point.x + sheet.originX) / sheet.width, 0, 1), y: clamp((point.y + sheet.originY) / sheet.height, 0, 1) }))
  const added = placed.strokes.map(stroke)
  const strokes = [...own, ...added]
  const next = { ...ink, strokes }
  if (placed.sections.length) {
    const own = Array.isArray(ink.sections) ? ink.sections : []
    next.sections = [...[...own.filter(readableSection), ...placed.sections.map(({ left, width, hidden, ...section }) => ({
      ...section,
      top: (section.top + sheet.originY) / sheet.height,
      bodyTop: (section.bodyTop + sheet.originY) / sheet.height,
      ...(left === null ? {} : { left: clamp((left + sheet.originX) / sheet.width, 0, 1) }),
      ...(width === null ? {} : { width: clamp((width + sheet.originX) / sheet.width, 0, 1) }),
      hidden: isRecord(hidden) ? hiddenAt(hidden, sheet.originX) : null,
    }))].sort((left, right) => left.top - right.top), ...own.filter((section) => !readableSection(section))]
  }
  return inkAfterInsert(next, { strokes: [], layers: placed.layers, transcript: placed.inkFields?.searchTranscript, before: own })
}

/**
 * `ink` with strokes behind its own and their construction layers. The drawing history stays: a step back of the
 * note's own writing never takes the inserted ink along; what had been undone before is gone, as after any edit.
 */
export const inkAfterInsert = (ink, { strokes: added, layers: addedLayers, transcript: addedText, before = null }) => {
  const own = before ?? usableStrokes(ink.strokes)
  const strokes = before ? ink.strokes : [...own, ...added]
  const next = { ...ink, strokes }
  if (addedLayers.length) {
    const layers = readLayers(ink, own)
    const list = layers.length ? layers : [{ id: DEFAULT_LAYER, name: '', visible: true, locked: false, order: 0 }]
    const used = new Set(list.map((layer) => layer.name).filter(Boolean))
    next.constructionLayers = [...list, ...addedLayers.map((layer) => ({ ...layer, name: uniqueName(layer.name, used) }))].map((layer, order) => ({ ...layer, order }))
    next.activeConstructionLayer = ink.activeConstructionLayer && list.some((layer) => layer.id === ink.activeConstructionLayer) ? ink.activeConstructionLayer : list[0].id
  }
  const history = isRecord(ink.inkHistory) && Array.isArray(ink.inkHistory.undo) ? ink.inkHistory : null
  if (history) {
    const refs = strokes.slice(own.length).map((_, index) => ({ live: own.length + index }))
    const steps = Math.floor(LIMITS.historyRefs / Math.max(1, strokes.length))
    const undo = history.undo.slice(Math.max(0, history.undo.length - Math.max(5, steps))).map((step) => [...step, ...refs])
    next.inkHistory = { ...history, undo, redo: [] }
  }
  const transcript = [ink.searchTranscript, addedText].filter((value) => typeof value === 'string' && value.trim())
  if (transcript.length) next.searchTranscript = transcript.join('\n')
  next.updatedAt = new Date().toISOString()
  return next
}

const hiddenAt = ({ originX, ...hidden }, targetOrigin) => {
  const pad = targetOrigin - finite(originX, 0)
  return pad > 0 && hiddenBox(hidden) ? padHidden(hidden, pad) : hidden
}

const NEAR_PX = 1.5
/** Indexes of `strokes` that are the placed ones: by what they are, the nearest first when several match. */
const findPlacedStrokes = (strokes, placed, apart) => {
  const bySignature = new Map()
  strokes.forEach((stroke, index) => {
    const key = strokeSignature(stroke)
    const list = bySignature.get(key)
    if (list) list.push(index)
    else bySignature.set(key, [index])
  })
  const found = new Set()
  for (const stroke of placed.strokes) {
    let best = -1
    let distance = Infinity
    for (const index of bySignature.get(strokeSignature(stroke)) ?? []) {
      if (found.has(index)) continue
      const away = apart(strokes[index], stroke)
      if (away < distance) { best = index; distance = away }
      if (away < NEAR_PX) break
    }
    if (best >= 0) found.add(best)
  }
  return found
}

/** `ink` without the placed strokes, sections and unused placed layers; its drawing history points to the same strokes. */
export const inkAfterRemove = (ink, placed, apart) => {
  const own = usableStrokes(ink.strokes)
  const found = placed.strokes.length ? findPlacedStrokes(own, placed, apart) : new Set()
  // Only the sections of the part go: an entry without an id is never one of them.
  const sectionIds = new Set(placed.sections.map((section) => section.id).filter((id) => typeof id === 'string'))
  const strokes = own.filter((_, index) => !found.has(index))
  const sections = (Array.isArray(ink.sections) ? ink.sections : []).filter((section) => !isRecord(section) || (!sectionIds.has(section.id) && !sectionIds.has(section.parentId)))
  const { inkHistory, constructionLayers: _layers, activeConstructionLayer, sections: _sections, ...rest } = ink
  const next = { ...rest, strokes, ...(sections.length ? { sections } : {}) }
  const layerIds = new Set(placed.layers.map((layer) => layer.id))
  const stillUsed = new Set(strokes.map((stroke) => stroke.layerId).filter(Boolean))
  const layers = (Array.isArray(ink.constructionLayers) ? ink.constructionLayers : []).filter((layer) => !layerIds.has(layer?.id) || stillUsed.has(layer.id))
  const plain = layers.length === 1 && layers[0].id === DEFAULT_LAYER && !layers[0].name && !layers[0].color && layers[0].visible !== false && !layers[0].locked
  if (layers.length && !(plain && placed.layers.length)) {
    next.constructionLayers = layers.map((layer, order) => ({ ...layer, order }))
    next.activeConstructionLayer = layers.some((layer) => layer.id === activeConstructionLayer) ? activeConstructionLayer : layers[0].id
  }
  if (isRecord(inkHistory) && Array.isArray(inkHistory.undo) && Array.isArray(inkHistory.redo)) {
    const index = new Map()
    own.forEach((_, at) => { if (!found.has(at)) index.set(at, index.size) })
    const clean = (stack) => stack.map((step) => step.flatMap((ref) => (ref && 'live' in ref ? (index.has(ref.live) ? [{ live: index.get(ref.live) }] : []) : [ref])))
    next.inkHistory = { ...inkHistory, undo: clean(inkHistory.undo), redo: clean(inkHistory.redo) }
  }
  next.updatedAt = new Date().toISOString()
  return { next, removed: found.size > 0 }
}

/** The note without the placed part. What was written since stays; `changed` when the inserted text itself was edited. `sheet`: the open sheet now. */
export const removePlaced = (state, step, now = Date.now(), sheet = {}) => {
  if (placedTextEdited(state.payload, step)) throw new NoteInsertError('changed')
  const body = removeBody(state.body, step)
  const placed = { ...step, kindBefore: kindNow(state, body, step.kindBefore), kindAfter: kindNow(state, state.body, step.kindAfter) }
  let payload = { ...drawnInkPage(state.payload, placed, sheet) }
  const boxes = new Set(placed.boxes.map((box) => box.id))
  if (boxes.size) {
    const gone = boxesOf(payload).filter((box) => boxes.has(box.id))
    payload.textFields = boxesOf(payload).filter((box) => !boxes.has(box.id))
    payload.textFieldTombstones = [...gone.map((box) => ({ id: box.id, deletedAt: Math.max(now, finite(box.updatedAt, 0) + 1) })), ...(Array.isArray(payload.textFieldTombstones) ? payload.textFieldTombstones : [])]
  }
  const links = new Set(placed.links.map((link) => link.id))
  if (links.size) payload.noteLinks = linksOf(payload).filter((link) => !links.has(link.id))
  const annotations = new Set(placed.annotations.map((item) => item.id))
  if (annotations.size) {
    const terms = new Set(placed.annotations.find((item) => item.kind === 'terms')?.list ?? [])
    const kept = new Set(placed.termsBefore ?? [])
    payload.annotations = annotationsOf(payload).flatMap((item) => {
      if (item.kind !== 'terms') return annotations.has(item.id) ? [] : [item]
      if (!terms.size) return [item]
      const list = (item.list ?? []).filter((term) => !terms.has(term) || kept.has(term))
      return list.length ? [{ ...item, list }] : []
    })
  }
  if (isRecord(payload.ink)) payload = withoutPlacedInk(payload, placed)
  const left = worksheetIdsIn(body)
  const before = new Set(worksheetIdsIn(placed.beforeBody))
  const needed = left.every((id) => before.has(id)) ? placed.sheetHeight : Math.max(placed.sheetHeight, finite(sheet.height, 0))
  return { body, payload: withOwnPlaces(storeInkPage(payload, placed.kindBefore, placed, Math.min(needed, LIMITS.sheetHeight * leastPart(placed.column))), placed) }
}

const withoutPlacedInk = (payload, placed) => {
  const sheet = sheetOf(payload.ink)
  const { next } = inkAfterRemove(payload.ink, placed, (stroke, item) => Math.hypot(stroke.points[0].x * sheet.width - sheet.originX - item.points[0].x, stroke.points[0].y * sheet.height - sheet.originY - item.points[0].y))
  const strokes = next.strokes
  const lowestBox = (items) => Math.max(0, ...boxesOf(items).map((box) => box.y * (box.aspect > 0 ? box.aspect * Math.max(sheet.width, placed.pane) : sheet.height)))
  if (!placed.before.hadInk && !strokes.length && !next.sections?.length) {
    // Boxes, links and annotations go back to the sheet as it was before it got an ink page, which then goes.
    const first = { width: Math.max(PAPER, Math.round(placed.pane)), height: Math.max(1273 * drawnPart(placed.column, placed.kindAfter), Math.ceil(lowestBox(payload))), padX: -sheet.originX }
    return { ...resizeSheet({ ...payload, ink: next }, first, placed.pane, placed.sheetHeight), ink: null }
  }
  if (placed.strokes.length && placed.before.hadInk) next.searchTranscript = placed.before.transcript
  // The sheet goes back to the size it had, unless something written since needs the new room.
  const cleared = { ...payload, ink: next }
  if (!placed.before.hadInk) return cleared
  const bounds = strokeBounds(strokes.map((stroke) => mapStroke(stroke, (point) => ({ x: point.x * sheet.width, y: point.y * sheet.height }))))
  const pad = Math.max(0, sheet.originX - placed.before.originX)
  const padX = pad && bounds.minX >= pad ? -pad : 0
  const below = Math.max(Number.isFinite(bounds.maxY) ? bounds.maxY : 0, lowestBox(cleared))
  return resizeSheet(cleared, {
    width: Math.max(placed.before.width, Number.isFinite(bounds.maxX) ? Math.ceil(bounds.maxX + padX) : 0),
    height: Math.max(placed.before.height, Math.ceil(below)),
    padX,
  }, placed.pane, 0)
}

/** The placed part moved by `dy` paper px (the sheet laid the text out a little differently than planned). */
export const movePlacedPart = (placed, dy) => {
  const moved = shiftPart({ ...placed }, 0, dy)
  return { ...moved, needed: placed.needed + Math.max(0, dy), dy: placed.dy + dy, top: placed.top + dy, anchor: placed.anchor ? { ...placed.anchor, y: placed.anchor.y + dy } : null }
}
