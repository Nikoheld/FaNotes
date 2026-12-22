/**
 * Worksheets (pasted pictures and PDF worksheets) as export pictures. Renderer only.
 *
 * A worksheet page becomes one PNG or JPEG with its legacy text boxes and marks painted in, so the exporters need
 * no new drawing code: the handwriting export places the picture at its on-screen box, the text-note export puts
 * it into the reading order next to the text it floats beside.
 */
import type { Root, RootContent } from 'mdast'
import { stripFamdPayload } from '../famd'
import type { WorksheetDocument, WorksheetPlacement } from '../../types'
import { jpegOrientation } from '../pictureImport'
import { parseNoteMarkdown } from './ast'
import { renderPdfPagesToPng } from './pdfRaster'

export type WorksheetExportPage = {
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg'
  width: number
  height: number
}

export type WorksheetExportItem = {
  id: string
  kind: WorksheetDocument['kind']
  placement?: WorksheetPlacement
  pages: WorksheetExportPage[]
}

const sniff = (bytes: Uint8Array): 'image/png' | 'image/jpeg' | null => {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

const toBytes = async (canvas: HTMLCanvasElement) => {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG encoding failed.')
  return new Uint8Array(await blob.arrayBuffer())
}

const hasMarks = (document: WorksheetDocument, page: number) => (
  document.textBoxes.some((box) => box.page === page && box.text.trim() !== '')
  || (document.highlights ?? []).some((mark) => mark.page === page)
)

/** Wraps `text` into lines no wider than `maxWidth` (canvas measuring), keeping explicit line breaks. */
const wrapLines = (context: CanvasRenderingContext2D, text: string, maxWidth: number) => {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/(\s+)/u)) {
      const candidate = line + word
      if (line && context.measureText(candidate).width > maxWidth) {
        lines.push(line.replace(/\s+$/u, ''))
        line = word.replace(/^\s+/u, '')
      } else line = candidate
    }
    lines.push(line.replace(/\s+$/u, ''))
  }
  return lines
}

/**
 * Draws the legacy marks of one page over a canvas that already holds the page. `displayWidth` is the page's width
 * in CSS px on the sheet: text boxes keep their pixel font size there, so the font scales with the bitmap.
 */
export const paintWorksheetMarks = (canvas: HTMLCanvasElement, document: WorksheetDocument, page: number, displayWidth: number) => {
  const context = canvas.getContext('2d')
  if (!context) return
  const scale = canvas.width / Math.max(1, displayWidth)
  for (const mark of document.highlights ?? []) {
    if (mark.page !== page) continue
    context.save()
    context.globalCompositeOperation = 'multiply'
    context.fillStyle = mark.color
    context.fillRect(mark.x * canvas.width, mark.y * canvas.height, mark.width * canvas.width, mark.height * canvas.height)
    context.restore()
  }
  for (const box of document.textBoxes) {
    if (box.page !== page || !box.text.trim()) continue
    const size = Math.max(6, box.fontSize * scale)
    const padding = 6 * scale
    const left = box.x * canvas.width
    const top = box.y * canvas.height
    const width = Math.max(90 * scale, box.width * canvas.width)
    context.save()
    context.font = `${size}px "Segoe UI", "Noto Sans", "DejaVu Sans", Arial, sans-serif`
    const lines = wrapLines(context, box.text, width - padding * 2)
    const lineHeight = size * 1.35
    context.fillStyle = 'rgba(255,255,255,0.78)'
    context.fillRect(left, top, width, lines.length * lineHeight + padding * 2)
    context.fillStyle = '#20222b'
    context.textBaseline = 'top'
    lines.forEach((line, index) => context.fillText(line, left + padding, top + padding + index * lineHeight))
    context.restore()
  }
}

/**
 * A picture worksheet page: the original bytes when nothing is drawn over it, else a PNG with the marks painted in.
 * A photo turned by its EXIF orientation is redrawn upright (as a JPEG): PDF and Word ignore that tag, so the original
 * bytes came out sideways and stretched into the box of the upright picture.
 */
export const exportImageWorksheetPage = async (
  document: WorksheetDocument,
  bytes: Uint8Array,
  displayWidth: number,
): Promise<WorksheetExportPage | null> => {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'from-image' })
  } catch {
    return null
  }
  try {
    const mime = sniff(bytes)
    const turned = mime === 'image/jpeg' && jpegOrientation(bytes) !== 1
    const marked = hasMarks(document, 1)
    if (mime && !marked && !turned) return { bytes, mime, width: bitmap.width, height: bitmap.height }
    const canvas = window.document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    if (turned && !marked) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      canvas.width = 0
      canvas.height = 0
      if (!blob) return null
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg', width: bitmap.width, height: bitmap.height }
    }
    paintWorksheetMarks(canvas, document, 1, displayWidth)
    const png = await toBytes(canvas)
    canvas.width = 0
    canvas.height = 0
    return { bytes: png, mime: 'image/png', width: bitmap.width, height: bitmap.height }
  } finally {
    bitmap.close()
  }
}

/**
 * Resolution of a PDF worksheet's pages in an export: a few pages are sharp enough to print at 220 dpi, a long PDF steps
 * down so all its pictures fit in memory.
 */
export const worksheetExportDpi = (pageCount: number) => (pageCount <= 24 ? 220 : pageCount <= 120 ? 170 : 130)

/** The pages of a PDF worksheet as pictures (`worksheetExportDpi`), with the marks of each page painted in. */
export const exportPdfWorksheetPages = async (
  document: WorksheetDocument,
  pdfBytes: Uint8Array,
  displayWidths: readonly number[],
): Promise<WorksheetExportPage[]> => {
  const rendered = await renderPdfPagesToPng(pdfBytes, worksheetExportDpi)
  const pages: WorksheetExportPage[] = []
  for (let index = 0; index < rendered.length; index += 1) {
    const page = rendered[index]
    if (!hasMarks(document, index + 1)) {
      pages.push({ bytes: page.png, mime: 'image/png', width: page.widthPx, height: page.heightPx })
      continue
    }
    const bitmap = await createImageBitmap(new Blob([page.png as BlobPart]))
    const canvas = window.document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    bitmap.close()
    paintWorksheetMarks(canvas, document, index + 1, displayWidths[index] ?? displayWidths[0] ?? 800)
    pages.push({ bytes: await toBytes(canvas), mime: 'image/png', width: canvas.width, height: canvas.height })
    canvas.width = 0
    canvas.height = 0
  }
  return pages
}

const A4_WIDTH_CSS_PX = 793.7
const HTML_DPI = 150

const escapeAttribute = (value: string) => value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;')

/**
 * An imported OneNote page as one tall picture. The page (already verified and guarded by the main process) is
 * printed by the hidden export window inside a sandboxed, script-free frame, scaled to the A4 width; the PDF pages
 * are rendered and stacked, cut to the height of the page. Needs the desktop app's export window.
 */
export const exportHtmlWorksheetPage = async (
  document: WorksheetDocument,
  pageHtml: string,
  displayWidth: number,
  render: (payload: { id: string; html: string; title: string; pageSize: 'A4'; margins: { top: number; bottom: number; left: number; right: number }; pageNumbers: boolean }) => Promise<Uint8Array>,
): Promise<WorksheetExportPage | null> => {
  const width = Math.max(100, document.pageWidth ?? 900)
  const height = Math.max(100, document.pageHeight ?? 1200)
  const zoom = A4_WIDTH_CSS_PX / width
  const wrapper = `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">`
    + `<style>@page{margin:0}html,body{margin:0;background:#fff}iframe{display:block;border:0;width:${width}px;height:${height}px;zoom:${zoom}}</style></head>`
    + `<body><iframe sandbox="" srcdoc="${escapeAttribute(pageHtml)}"></iframe></body></html>`
  const id = `onenote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const pdf = await render({ id, html: wrapper, title: document.title, pageSize: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 }, pageNumbers: false })
  const rendered = await renderPdfPagesToPng(pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf as ArrayLike<number>), HTML_DPI)
  if (!rendered.length) return null
  const canvasWidth = rendered[0].widthPx
  const wanted = Math.round(height * zoom * HTML_DPI / 96)
  const canvas = window.document.createElement('canvas')
  canvas.width = canvasWidth
  canvas.height = Math.min(wanted, rendered.reduce((sum, page) => sum + page.heightPx, 0))
  const context = canvas.getContext('2d')
  if (!context) return null
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  let top = 0
  for (const page of rendered) {
    if (top >= canvas.height) break
    const bitmap = await createImageBitmap(new Blob([page.png as BlobPart]))
    context.drawImage(bitmap, 0, top)
    bitmap.close()
    top += page.heightPx
  }
  paintWorksheetMarks(canvas, document, 1, displayWidth)
  const bytes = await toBytes(canvas)
  const out: WorksheetExportPage = { bytes, mime: 'image/png', width: canvas.width, height: canvas.height }
  canvas.width = 0
  canvas.height = 0
  return out
}

/**
 * Every picture and PDF worksheet of the open note as export pictures. Layers are asked to save first, so a text box
 * typed a moment ago is included. A worksheet that cannot be read is left out; the export still runs.
 */
export const collectWorksheetExportItems = async (
  ids: readonly string[],
  api: {
    readWorksheet: (id: string) => Promise<WorksheetDocument>
    readAssetBytes: (relativePath: string) => Promise<Uint8Array>
    readWorksheetHtml?: (id: string) => Promise<string>
    renderNoteHtmlToPdf?: Parameters<typeof exportHtmlWorksheetPage>[3]
  },
  root: ParentNode = window.document,
): Promise<WorksheetExportItem[]> => {
  const items: WorksheetExportItem[] = []
  for (const id of ids) {
    try {
      const document = await api.readWorksheet(id)
      if (document.kind === 'html') {
        if (!api.readWorksheetHtml || !api.renderNoteHtmlToPdf) continue
        const layer = root.querySelector<HTMLElement>(`[data-worksheet-id="${CSS.escape(id)}"] .worksheet-onenote-page`)
        const page = await exportHtmlWorksheetPage(document, await api.readWorksheetHtml(id), layer?.offsetWidth || document.pageWidth || 900, api.renderNoteHtmlToPdf)
        if (page) items.push({ id, kind: 'html', pages: [page] })
        continue
      }
      const raw = await api.readAssetBytes(document.sourceRelativePath)
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayLike<number>)
      const layer = root.querySelector<HTMLElement>(`[data-worksheet-id="${CSS.escape(id)}"]`)
      const pageWidths = [...(layer?.querySelectorAll<HTMLElement>('.worksheet-page') ?? [])].map((node) => node.offsetWidth).filter((value) => value > 0)
      if (document.kind === 'image') {
        const page = await exportImageWorksheetPage(document, bytes, pageWidths[0] ?? 900)
        if (page) items.push({ id, kind: 'image', placement: document.placement, pages: [page] })
      } else {
        const pages = await exportPdfWorksheetPages(document, bytes, pageWidths)
        if (pages.length) items.push({ id, kind: 'pdf', pages })
      }
    } catch {
      // Left out.
    }
  }
  return items
}

/** The picture source the text-note exporters resolve for a worksheet page (no scheme: the HTML sanitizer keeps relative sources). */
export const worksheetImageSource = (id: string, page: number) => `fanotes-sheet/${id}/${page}`

const SHEET_SOURCE = /^fanotes-sheet\/([a-zA-Z0-9_-]+)\/(\d+)$/u

/** A resolver that serves worksheet pages and defers everything else to `fallback`. */
export const withWorksheetImages = (
  items: readonly WorksheetExportItem[],
  fallback: ((source: string) => Promise<{ bytes: Uint8Array; mime: string; width: number; height: number } | null>) | undefined,
) => async (source: string) => {
  const match = SHEET_SOURCE.exec(source)
  if (!match) return fallback ? fallback(source) : null
  const page = items.find((item) => item.id === match[1])?.pages[Number(match[2]) - 1]
  return page ? { bytes: page.bytes, mime: page.mime, width: page.width, height: page.height } : null
}

/** Alt text of a placed worksheet picture: `fanotes-sheet x=0.1 w=0.5`. Both are fractions of the text width. */
export const sheetAlt = (placement?: WorksheetPlacement) => (
  placement ? `fanotes-sheet x=${placement.x.toFixed(4)} w=${placement.width.toFixed(4)}` : 'fanotes-sheet'
)

export { parseSheetAlt } from './sheetAlt'

const WORKSHEET_MARKER_LINE = /^\s*<!--\s*fanotes-worksheet:[a-zA-Z0-9_-]{1,96}\s*-->\s*$/u

type LineBlock = { start: number; end: number }

/** The code blocks, formulas (`$$`) and pieces of HTML of a note, as the exporters read them: first and last line, 0-based. */
const lineBlocks = (markdown: string): LineBlock[] => {
  const blocks: LineBlock[] = []
  const walk = (node: Root | RootContent) => {
    if ((node.type === 'code' || node.type === 'math' || node.type === 'html') && node.position) blocks.push({ start: node.position.start.line - 1, end: node.position.end.line - 1 })
    if ('children' in node) for (const child of node.children as RootContent[]) walk(child)
  }
  walk(parseNoteMarkdown(markdown))
  return blocks
}

/** Index of the line after which a picture may be inserted without cutting a paragraph, a code block, a formula or an HTML comment. */
const safeInsertLine = (lines: readonly string[], blocks: readonly LineBlock[], after: number) => {
  let end = Math.min(after, lines.length - 1)
  for (;;) {
    const from = end
    // Inside a code block or a formula, which may have blank lines: to its last line.
    end = Math.max(end, ...blocks.filter((block) => block.start <= from && from < block.end).map((block) => block.end))
    // Inside a paragraph, list or table: after its last line (a blank line is already between two blocks).
    if (lines[end]?.trim() !== '') while (end + 1 < lines.length && lines[end + 1].trim() !== '') end += 1
    if (end === from) return end
  }
}

/** Elements whose content is not Markdown any more, or is not shown at all: left open, they take what follows with them. */
const HTML_OPENER = /<(?:(!--)|(\?)|(!\[CDATA\[)|(![a-z])|(script|style|textarea|pre|title|iframe|noframes|noembed|xmp|plaintext|template|select)(?=[\s/>]|$))/giu

/** The end of the element `tag` whose content starts at `from`, as a browser reads it (`</script >` ends it, `</scriptx>` does not); -1 when it has none. */
const elementEnd = (html: string, tag: string, from: number): number => {
  const marks = new RegExp(tag === 'script' ? '<!--|-->|<script(?=[\\s/>])|</script(?:[\\s/][^>]*)?>' : `</${tag}(?:[\\s/][^>]*)?>`, 'giu')
  marks.lastIndex = from
  // In a script, `<!--` and then `<script>` make the next `</script>` end only the inner one.
  let depth = 0
  for (let match = marks.exec(html); match; match = marks.exec(html)) {
    const mark = match[0].toLowerCase()
    if (mark === '<!--') {
      depth = Math.max(depth, 1)
      // `<!-->` is a whole comment.
      marks.lastIndex -= 2
    } else if (mark === '-->') depth = 0
    else if (!mark.startsWith('</')) depth = depth ? 2 : 0
    else if (depth < 2) return marks.lastIndex
    else depth = 1
  }
  return -1
}

/** Where in a piece of HTML something starts that it does not end (a comment, `<?`, `<!`, one of the elements above); -1 when all is closed. */
const openHtmlAt = (html: string, closedLater: (tag: string) => boolean): number => {
  HTML_OPENER.lastIndex = 0
  for (let match = HTML_OPENER.exec(html); match; match = HTML_OPENER.exec(html)) {
    const tag = match[5]?.toLowerCase()
    const end = match[1] ? /-->/gu : match[2] ? /\?>/gu : match[3] ? /\]\]>/gu : />/gu
    // `<!-->` is a whole comment.
    end.lastIndex = match.index + (match[1] ? 2 : match[0].length)
    const at = tag ? elementEnd(html, tag, end.lastIndex) : end.test(html) ? end.lastIndex : -1
    if (at < 0) {
      if (tag && closedLater(tag)) continue
      return match.index
    }
    HTML_OPENER.lastIndex = at
  }
  return -1
}

/** Whether one of the pieces after an opening tag closes it; every further opening tag needs a closing one of its own. */
const closedByLater = (later: readonly RootContent[], tag: string) => {
  const mark = new RegExp(`^<(/?)${tag}[\\s/>]`, 'iu')
  let open = 1
  return later.some((piece) => {
    const match = piece.type === 'html' ? mark.exec(piece.value) : null
    if (match) open += match[1] ? -1 : 1
    return open === 0
  })
}

/** Markdown ends such a block only at one of these tags written exactly like this; `</script >` leaves it open. */
const openMarkdownBlock = (html: string) => /^<(?:script|pre|style|textarea)(?:[\s>]|$)/iu.test(html) && !/<\/(?:script|pre|style|textarea)>/iu.test(html)

/** The offsets of the `<` that open such a piece of HTML and leave it open. */
const openHtml = (markdown: string, tree: Root): number[] => {
  const found: number[] = []
  const walk = (node: Root | RootContent) => {
    if (!('children' in node)) return
    const children = node.children as RootContent[]
    // In a line of text the opening and the closing tag are pieces of their own; as a block, HTML has to end in itself.
    const block = node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem' || node.type === 'footnoteDefinition'
    children.forEach((child, index) => {
      if (child.type !== 'html' || child.position?.start.offset === undefined) return walk(child)
      const at = block && openMarkdownBlock(child.value) ? 0
        : openHtmlAt(child.value, (tag) => !block && closedByLater(children.slice(index + 1), tag))
      if (at < 0) return
      // In a quote or a list the source has marks the piece itself does not have: the same `<`, counted from its start.
      let offset = markdown.indexOf('<', child.position.start.offset)
      for (let left = child.value.slice(0, at).split('<').length - 1; left > 0; left -= 1) offset = markdown.indexOf('<', offset + 1)
      found.push(offset)
    })
  }
  walk(tree)
  return found
}

/**
 * Nothing that follows becomes part of what is still open at the end: a code block or formula is closed there, and HTML
 * that never ends (`<!--`, `<?php`, `<script>`) is written as the characters it is.
 */
const closeOpenBlock = (source: string) => {
  let markdown = source
  let tree = parseNoteMarkdown(markdown)
  // What comes after an opener is read as Markdown once the opener is text, and may hold the next one.
  for (let round = 0, open = openHtml(markdown, tree); open.length; round += 1, open = openHtml(markdown, tree)) {
    // One after the other in a text made of nothing else: from here on every opener after the first at once.
    HTML_OPENER.lastIndex = 0
    if (round === 12) open = [...markdown.slice(open[0]).matchAll(HTML_OPENER)].map((match) => open[0] + match.index)
    for (const offset of open.reverse()) markdown = `${markdown.slice(0, offset)}&lt;${markdown.slice(offset + 1)}`
    tree = parseNoteMarkdown(markdown)
  }
  const lines = markdown.split('\n')
  const last = lines.length - 1
  let closing = ''
  const walk = (node: Root | RootContent) => {
    if ((node.type === 'code' || node.type === 'math') && node.position && node.position.end.line - 1 === last) {
      const first = node.position.start.line - 1
      const column = node.position.start.column - 1
      const fence = /^(`{3,}|~{3,}|\${2,}(?!.*\$))/u.exec(lines[first].slice(column))?.[1]
      const end = lines[last].replace(/^[\s>]*/u, '').trimEnd()
      // The closing line stands where the opening one does: below a list item it is indented, in a quote it has its mark.
      if (fence && !(last > first && end.length >= fence.length && end === fence[0].repeat(end.length))) closing = `${lines[first].slice(0, column).replace(/[^\s>]/gu, ' ')}${fence}`
    }
    if ('children' in node) for (const child of node.children as RootContent[]) walk(child)
  }
  walk(tree)
  return closing ? `${markdown}\n${closing}` : markdown
}

/** The Markdown of a box between two parts of the note: what is left open in it (a code block, a formula, HTML) ends with the box, not with the note. */
const boxMarkdown = (text: string) => closeOpenBlock(text.replace(/\r\n?/gu, '\n').replace(/^(?:[^\S\n]*\n)+|\s+$/gu, ''))

/** The Markdown of a note that is not laid out, with the text of its boxes after it, from top to bottom. */
export const noteWithTextBoxes = (markdown: string, boxes: ReadonlyArray<{ page: number; x: number; y: number; aspect?: number; text: string }>) => (
  placeWorksheetPagesInMarkdown(markdown, [], () => null, boxes.map((box) => ({ x: box.x, y: box.page * 1000 + box.y * (box.aspect ?? 1), row: null, text: box.text })))
)

/**
 * Takes the worksheet marker lines out of the note and puts a picture line where the sheet shows each picture:
 * after the text line the floating picture sits beside (`lineAt` answers that, 0-based, for a placed picture),
 * pictures without a position and PDF pages at the end, in the order the sheet stacks them. Returns the Markdown
 * for the exporters.
 */
export const placeWorksheetPagesInMarkdown = (
  markdown: string,
  items: readonly WorksheetExportItem[],
  lineAt: (item: WorksheetExportItem) => number | null,
  /** The text boxes of the sheet: their Markdown goes in after the line they stand at (`x`, `y` in sheet widths, as for pictures). */
  boxes: ReadonlyArray<{ x?: number; y: number; row: number | null; text: string }> = [],
): string => {
  if (!items.length && !boxes.length) return markdown
  // The marker lines go first: a comment left open would otherwise seem to end at one.
  const written = stripFamdPayload(markdown).split('\n')
  const markers = new Set(written.flatMap((line, index) => (WORKSHEET_MARKER_LINE.test(line) ? [index] : [])))
  const lines = closeOpenBlock(written.map((line, index) => (markers.has(index) ? '' : line)).join('\n')).split('\n')
  const uncut = lineBlocks(lines.join('\n'))
  const inserts = new Map<number, string[]>()
  const tail: string[] = []
  const blocks = [
    ...items.map((item) => ({
      x: item.placement?.x ?? 0,
      y: item.placement?.y ?? Infinity,
      row: item.placement ? lineAt(item) : null,
      parts: item.pages.map((_page, index) => `![${sheetAlt(item.placement)}](${worksheetImageSource(item.id, index + 1)})`),
    })),
    ...boxes.filter((box) => box.text.trim()).map((box) => ({ x: box.x ?? 0, y: box.y, row: box.row, parts: [boxMarkdown(box.text)] })),
  ].sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y))
  for (const { row, parts } of blocks) {
    const target = row === null || !lines.length ? null : safeInsertLine(lines, uncut, Math.max(0, row))
    if (target === null) tail.push(...parts)
    else inserts.set(target, [...(inserts.get(target) ?? []), ...parts])
  }
  const out: string[] = []
  lines.forEach((line, index) => {
    if (!markers.has(index)) out.push(line)
    const added = inserts.get(index)
    if (added) out.push('', ...added.flatMap((picture) => [picture, '']))
  })
  if (tail.length) out.push('', ...tail.flatMap((picture) => [picture, '']))
  return out.join('\n')
}
