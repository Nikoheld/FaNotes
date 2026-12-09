/** DOM helpers for the table editor: inline Markdown rendering of a cell and HTML table paste. */
import { wikiLinkHref } from './hyperlinks'
import { joinRuns } from './markdownRuns'
import { escapeTableCell, serializeTable, type TableAlign, type TableModel } from './markdownTable'

export type InlineRenderContext = {
  /** Fills `node` with the rendered formula (KaTeX is loaded lazily by the caller). */
  math: (node: HTMLElement, source: string) => void
}

const TOKEN = new RegExp([
  '(?<!`)(`+)(?!`)(.+?)(?<!`)\\1(?!`)', // 1,2 code (a longer fence holds shorter backtick runs)
  '(?<!\\$)\\$([^$\\n]+?)\\$(?!\\$)', // 3 math
  '\\[\\[([^\\]\\n|]+)(?:\\|([^\\]\\n]+))?\\]\\]', // 4,5 wikilink
  '\\[([^\\]\\n]+)\\]\\(([^)\\n]+)\\)', // 6,7 link
  '(\\*\\*|__)(?=\\S)(.+?\\S)\\8', // 8,9 strong
  '~~(?=\\S)(.+?\\S)~~', // 10 strike
  '(?<!\\*)\\*(?!\\*)(\\S(?:.*?\\S)?)\\*(?!\\*)', // 11 emphasis
  '(?<!_)_(?!_)(\\S(?:.*?\\S)?)_(?!_)', // 12 emphasis
  '<br\\s*\\/?>', // line break
  '\\\\([|\\\\*_`~\\[\\]$])', // 13 escaped character
].join('|'), 'gu')

/** Renders the inline Markdown of one cell into `parent` without touching innerHTML. */
export function renderInlineMarkdown(raw: string, parent: HTMLElement, context: InlineRenderContext): void {
  const doc = parent.ownerDocument
  let last = 0
  const text = (value: string) => { if (value) parent.append(doc.createTextNode(value)) }
  const wrap = (tag: string, className: string, inner: string) => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    renderInlineMarkdown(inner, node, context)
    parent.append(node)
    return node
  }
  TOKEN.lastIndex = 0
  for (const match of raw.matchAll(TOKEN)) {
    text(raw.slice(last, match.index))
    last = match.index + match[0].length
    if (match[2] !== undefined) {
      const code = doc.createElement('code')
      code.className = 'cm-live-code'
      // One space inside each fence only keeps a leading or trailing backtick apart from it.
      code.textContent = /^ .*[^ ].* $/u.test(match[2]) ? match[2].slice(1, -1) : match[2]
      parent.append(code)
    } else if (match[3] !== undefined) {
      const math = doc.createElement('span')
      math.className = 'cm-live-math-inline'
      math.textContent = match[3]
      context.math(math, match[3])
      parent.append(math)
    } else if (match[4] !== undefined) {
      wrap('span', 'cm-live-link', match[5] || match[4]).dataset.href = wikiLinkHref(match[4])
    } else if (match[6] !== undefined) {
      const link = wrap('span', 'cm-live-link', match[6])
      link.title = match[7]
      link.dataset.href = match[7]
    } else if (match[9] !== undefined) {
      wrap('strong', 'cm-live-strong', match[9])
    } else if (match[10] !== undefined) {
      wrap('s', 'cm-live-strike', match[10])
    } else if (match[11] !== undefined || match[12] !== undefined) {
      wrap('em', 'cm-live-emphasis', match[11] ?? match[12])
    } else if (match[13] !== undefined) {
      text(match[13])
    } else {
      parent.append(doc.createElement('br'))
    }
  }
  text(raw.slice(last))
}

const inlineMarkdown = (node: Node): string => {
  if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/gu, ' ').replace(/([*_`~[\]$\\])/gu, '\\$1')
  if (node.nodeType !== 1) return ''
  const element = node as HTMLElement
  const tag = element.tagName.toLowerCase()
  if (tag === 'script' || tag === 'style') return ''
  if (tag === 'br') return '<br>'
  const inner = joinRuns(Array.from(element.childNodes).map(inlineMarkdown))
  const style = element.getAttribute('style') ?? ''
  const bold = tag === 'b' || tag === 'strong' || /font-weight\s*:\s*(?:bold|[6-9]00)/iu.test(style)
  const italic = tag === 'i' || tag === 'em' || /font-style\s*:\s*italic/iu.test(style)
  const strike = tag === 's' || tag === 'del' || /line-through/iu.test(style)
  if (!inner.trim()) return inner
  if (tag === 'code' || tag === 'kbd') {
    const code = (element.textContent ?? '').replace(/\s+/gu, ' ')
    // A fence one backtick longer than the longest run inside; padded when the code touches a backtick.
    const fence = '`'.repeat(Math.max(0, ...(code.match(/`+/gu) ?? []).map((run) => run.length)) + 1)
    return code.includes('`') ? `${fence} ${code} ${fence}` : `${fence}${code}${fence}`
  }
  if (tag === 'a') {
    const href = element.getAttribute('href') ?? ''
    return /^(?:https?:|mailto:)/iu.test(href) ? `[${inner}](${href})` : inner
  }
  let out = inner
  const pad = /^(\s*)([\s\S]*?)(\s*)$/u.exec(out)!
  out = pad[2]
  if (strike) out = `~~${out}~~`
  if (italic) out = `*${out}*`
  if (bold) out = `**${out}**`
  const block = tag === 'p' || tag === 'div' || tag === 'li'
  return `${pad[1]}${out}${pad[3]}${block ? '<br>' : ''}`
}

const cellMarkdown = (cell: Element): string => {
  const raw = joinRuns(Array.from(cell.childNodes).map(inlineMarkdown))
  return escapeTableCell(raw.replace(/(?:<br>\s*)+$/u, '').replace(/^(?:\s*<br>)+/u, '').replace(/\s+/gu, ' ').replace(/ ?<br> ?/gu, '<br>'))
}

const cellAlign = (cell: Element): TableAlign => {
  const value = `${cell.getAttribute('align') ?? ''} ${cell.getAttribute('style') ?? ''}`.toLowerCase()
  if (/text-align\s*:\s*center|align[ =]*center|^\s*center/u.test(value)) return 'center'
  if (/text-align\s*:\s*right|^\s*right/u.test(value)) return 'right'
  if (/text-align\s*:\s*left|^\s*left/u.test(value)) return 'left'
  return null
}

/**
 * Turns clipboard HTML that is one table (Word, Excel, a web page) into a pipe table.
 * Returns null when the HTML holds other content as well, so the normal paste runs.
 */
export function htmlTableToMarkdown(html: string): string | null {
  if (!/<table[\s>]/iu.test(html)) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const tables = doc.body.querySelectorAll('table')
  if (tables.length !== 1) return null
  const table = tables[0]
  if (table.querySelector('table')) return null
  const rest = (doc.body.textContent ?? '').replace(/\s+/gu, '')
  const inside = (table.textContent ?? '').replace(/\s+/gu, '')
  if (rest !== inside || !inside) return null
  const rowElements = Array.from(table.querySelectorAll('tr'))
  const grid = rowElements.map((row) => Array.from(row.children).filter((cell) => /^t[dh]$/iu.test(cell.tagName)))
    .filter((cells) => cells.length > 0)
  if (grid.length === 0) return null
  // One copied spreadsheet cell is a value, not a table.
  if (grid.length === 1 && grid[0].length === 1 && Number(grid[0][0].getAttribute('colspan') || 1) <= 1) return null
  const spanOf = (cell: Element) => Math.min(1000, Math.max(1, Number(cell.getAttribute('colspan')) || 1))
  const rowspanOf = (cell: Element) => Math.min(1000, Math.max(1, Number(cell.getAttribute('rowspan')) || 1))
  // Cells covered by a rowspan from above are skipped, so the cells of this row keep their column.
  const lines: string[][] = []
  const align: TableAlign[] = []
  const covered: number[] = []
  grid.forEach((cells, rowIndex) => {
    const values: string[] = []
    const blocked = covered.map((rows) => rows > 0)
    const started: Array<[number, number]> = []
    const put = (column: number, value: string) => { while (values.length < column) values.push(''); values[column] = value }
    let column = 0
    for (const cell of cells) {
      while (blocked[column]) column += 1
      const span = spanOf(cell)
      put(column, cellMarkdown(cell))
      if (rowIndex === 0) { align[column] = cellAlign(cell); for (let extra = 1; extra < span; extra += 1) align[column + extra] = null }
      for (let extra = 0; extra < span; extra += 1) { put(column + extra, extra === 0 ? values[column] : ''); started.push([column + extra, rowspanOf(cell) - 1]) }
      column += span
    }
    blocked.forEach((was, at) => { if (was) covered[at] -= 1 })
    for (const [at, rows] of started) covered[at] = rows
    lines.push(values)
  })
  const columns = Math.max(1, ...lines.map((values) => values.length))
  for (const values of lines) while (values.length < columns) values.push('')
  const [header, ...rows] = lines
  for (let at = 0; at < columns; at += 1) align[at] ??= null
  const model: TableModel = { indent: '', header, align: align.slice(0, columns), rows }
  if (rows.length === 0) model.rows.push(Array.from({ length: columns }, () => ''))
  return serializeTable(model)
}

/**
 * Tab- or line-separated clipboard text (spreadsheets) as a grid, or null for ordinary text.
 * Fields in double quotes (how spreadsheets copy cells with line breaks) may hold tabs and newlines.
 */
export function tabularText(text: string): string[][] | null {
  const input = text.replace(/\r\n?/gu, '\n').replace(/\n+$/u, '')
  if (!input.includes('\t')) return null
  const rows: string[][] = [[]]
  let field = ''
  let quoted = false
  let fieldStart = true
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') { field += '"'; index += 1 } else quoted = false
      } else field += char
      continue
    }
    if (char === '"' && fieldStart) { quoted = true; fieldStart = false; continue }
    if (char === '\t' || char === '\n') {
      rows[rows.length - 1].push(field)
      field = ''
      fieldStart = true
      if (char === '\n') rows.push([])
      continue
    }
    fieldStart = false
    field += char
  }
  // An unbalanced quote means the text was not quoted data after all.
  if (quoted) return input.split('\n').map((line) => line.split('\t'))
  rows[rows.length - 1].push(field)
  return rows
}

/** Stored cell text (`<br>` line breaks) as it is edited: a real newline per break. */
export const cellRawToEdit = (raw: string) => raw.replace(/\s*<br\s*\/?>\s*/giu, '\n')

/** Text of an editing cell or fragment: text nodes plus one newline per <br> or block boundary. */
export function cellEditText(node: Node): string {
  let out = ''
  node.childNodes.forEach((child, index) => {
    if (child.nodeType === 3) out += child.textContent ?? ''
    else if (child.nodeType === 1) {
      const tag = (child as Element).tagName.toLowerCase()
      if (tag === 'br') out += '\n'
      else {
        if (index > 0 && (tag === 'div' || tag === 'p') && !out.endsWith('\n')) out += '\n'
        out += cellEditText(child)
      }
    }
  })
  return out
}

/** Text offset of a DOM position inside `cell`, in the same units as cellEditText. */
export function editOffsetOf(cell: HTMLElement, node: Node, offset: number): number {
  const range = cell.ownerDocument.createRange()
  range.selectNodeContents(cell)
  range.setEnd(node, offset)
  const holder = cell.ownerDocument.createElement('div')
  holder.append(range.cloneContents())
  return cellEditText(holder).length
}

/** DOM position for a text offset inside an editing cell (newline = <br> or a newline character). */
export function domPositionAt(cell: HTMLElement, offset: number): { node: Node; offset: number } {
  let left = offset
  const walk = (parent: Node): { node: Node; offset: number } | null => {
    const children = Array.from(parent.childNodes)
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]
      if (child.nodeType === 3) {
        const length = child.textContent?.length ?? 0
        if (left <= length) return { node: child, offset: left }
        left -= length
      } else if (child.nodeType === 1) {
        if ((child as Element).tagName.toLowerCase() === 'br') {
          if (left === 0) return { node: parent, offset: index }
          left -= 1
        } else {
          const found = walk(child)
          if (found) return found
        }
      }
    }
    return null
  }
  return walk(cell) ?? { node: cell, offset: cell.childNodes.length }
}
