// Note Markdown -> a LaTeX document. The Markdown is parsed to the same mdast tree as the PDF and Word export
// (CommonMark, GFM tables, task lists, footnotes, `$ math $`) and written as real LaTeX: sections, \textbf,
// itemize/enumerate, longtable, quote, verbatim, \href, \footnote, \includegraphics, and the Word-like inline
// HTML of the editor (<u>, <mark>, <sup>, <sub>). Math is kept byte for byte.
import type { List, PhrasingContent, Root, RootContent, Table } from 'mdast'
import { collectImageSources, leadingTitleHeading, parseNoteMarkdown } from './ast'
import { prepareNoteMarkdown, resolveNoteImages } from './prepare'
import { parseSheetAlt } from './worksheetExport'
import { MARGINS_MM, PAGE_SIZES_MM, type NoteExportInput, type NoteExportOptions, type NoteImageData } from './types'

const TEXT_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '%': '\\%',
  '&': '\\&',
  '#': '\\#',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
}

// Control characters and lone surrogates have no place in a .tex file.
const clean = (value: string) => value
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, '')
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu, '�')

// Greek letters and math signs in running text: Latin Modern has no glyphs for most of them (XeLaTeX leaves a gap,
// pdfLaTeX stops with "Unicode character not set up"). As math they print with every engine and font; the PDF
// bookmarks and title keep the character itself.
const TEXT_SYMBOLS: Record<string, string> = {
  α: '\\alpha', β: '\\beta', γ: '\\gamma', δ: '\\delta', ε: '\\varepsilon', ζ: '\\zeta', η: '\\eta', θ: '\\theta', ι: '\\iota',
  κ: '\\kappa', λ: '\\lambda', μ: '\\mu', ν: '\\nu', ξ: '\\xi', π: '\\pi', ρ: '\\rho', σ: '\\sigma', ς: '\\varsigma', τ: '\\tau',
  υ: '\\upsilon', φ: '\\varphi', χ: '\\chi', ψ: '\\psi', ω: '\\omega', ϑ: '\\vartheta', ϕ: '\\phi', ϵ: '\\epsilon',
  Γ: '\\Gamma', Δ: '\\Delta', Θ: '\\Theta', Λ: '\\Lambda', Ξ: '\\Xi', Π: '\\Pi', Σ: '\\Sigma', Υ: '\\Upsilon', Φ: '\\Phi',
  Ψ: '\\Psi', Ω: '\\Omega',
  '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '≈': '\\approx', '≡': '\\equiv', '∼': '\\sim', '≅': '\\cong', '∝': '\\propto',
  '≪': '\\ll', '≫': '\\gg', '∞': '\\infty', '±': '\\pm', '∓': '\\mp', '×': '\\times', '÷': '\\div', '⋅': '\\cdot', '∘': '\\circ',
  '→': '\\rightarrow', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow', '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow',
  '↑': '\\uparrow', '↓': '\\downarrow', '↦': '\\mapsto', '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∮': '\\oint', '√': '\\surd',
  '∂': '\\partial', '∇': '\\nabla', '∀': '\\forall', '∃': '\\exists', '∄': '\\nexists', '∅': '\\emptyset', '∈': '\\in',
  '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊃': '\\supset', '⊆': '\\subseteq', '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap',
  '∧': '\\wedge', '∨': '\\vee', '¬': '\\neg', '⊥': '\\perp', '∥': '\\parallel', '∠': '\\angle', '′': '\\prime', 'ℝ': '\\mathbb{R}',
  'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}', '∖': '\\setminus', '⊕': '\\oplus', '⊗': '\\otimes',
}
const SYMBOL_PATTERN = new RegExp(`[\\\\{}$%&#_^~<>|${Object.keys(TEXT_SYMBOLS).join('')}]`, 'gu')

/** Text for LaTeX: special characters escaped, Greek letters and math signs as math. */
export const escapeLatex = (value: string) => clean(value).replace(SYMBOL_PATTERN, (char) => TEXT_ESCAPES[char]
  ?? (TEXT_SYMBOLS[char] ? `\\texorpdfstring{\\ensuremath{${TEXT_SYMBOLS[char]}}}{${char}}` : char))

/** A URL inside \href / \url: only the characters hyperref needs escaped. */
const escapeUrl = (value: string) => clean(value).replace(/[\\%#{}]/gu, (char) => `\\${char}`)

const isSafeLink = (url: string) => /^(?:https?:\/\/|mailto:)/iu.test(url.trim())

/** A picture that goes into the export folder next to the .tex file. */
export type LatexImage = { name: string; bytes: Uint8Array }

/** Width of one character of \\small\\ttfamily in an 11 pt document (Latin Modern Mono: 0.525 em of 10 pt). */
const CODE_CHAR_PT = 5.25

type Ctx = {
  images: Map<string, NoteImageData>
  files: Map<string, LatexImage>
  footnotes: Map<string, RootContent[]>
  footnoteDepth: number
  enumerateDepth: number
  /** Text width in pt: a picture is never wider. */
  textWidthPt: number
}

const INLINE_TAGS: Record<string, [string, string]> = {
  u: ['\\uline{', '}'],
  ins: ['\\uline{', '}'],
  mark: ['\\fnhighlight{', '}'],
  sup: ['\\textsuperscript{', '}'],
  sub: ['\\textsubscript{', '}'],
  b: ['\\textbf{', '}'],
  strong: ['\\textbf{', '}'],
  i: ['\\emph{', '}'],
  em: ['\\emph{', '}'],
  s: ['\\sout{', '}'],
  del: ['\\sout{', '}'],
  strike: ['\\sout{', '}'],
  code: ['\\texttt{', '}'],
  kbd: ['\\texttt{', '}'],
}

function inlines(nodes: readonly PhrasingContent[], ctx: Ctx): string {
  // Inline HTML tags arrive as separate opening and closing nodes; every group opened here is closed here.
  const open: string[] = []
  let out = ''
  for (const node of nodes) {
    if (node.type === 'html') {
      const tag = /^<(\/?)([a-z]+)\s*>$/iu.exec(node.value.trim())
      const name = tag?.[2].toLowerCase() ?? ''
      if (tag && INLINE_TAGS[name]) {
        if (!tag[1]) {
          open.push(name)
          out += INLINE_TAGS[name][0]
        } else {
          const at = open.lastIndexOf(name)
          if (at >= 0) {
            while (open.length > at) out += INLINE_TAGS[open.pop()!][1]
          }
        }
        continue
      }
      if (/^<br\s*\/?>$/iu.test(node.value.trim())) { out += '\\newline{}'; continue }
      continue
    }
    out += inline(node, ctx)
  }
  while (open.length) out += INLINE_TAGS[open.pop()!][1]
  return out
}

function inline(node: PhrasingContent, ctx: Ctx): string {
  switch (node.type) {
    case 'text': return escapeLatex(node.value.replace(/\n/gu, ' '))
    case 'strong': return `\\textbf{${inlines(node.children, ctx)}}`
    case 'emphasis': return `\\emph{${inlines(node.children, ctx)}}`
    case 'delete': return `\\sout{${inlines(node.children, ctx)}}`
    case 'inlineCode': return `\\texttt{${escapeLatex(node.value)}}`
    case 'break': return '\\newline{}'
    case 'inlineMath': return `$${clean(node.value)}$`
    case 'image': return imageLatex(node.url, node.alt ?? '', ctx)
    case 'link': {
      const label = inlines(node.children, ctx)
      if (!isSafeLink(node.url)) return label
      const plainLabel = node.children.length === 1 && node.children[0].type === 'text' ? node.children[0].value : null
      return plainLabel === node.url ? `\\url{${escapeUrl(node.url)}}` : `\\href{${escapeUrl(node.url)}}{${label}}`
    }
    case 'linkReference': return inlines(node.children, ctx)
    case 'imageReference': return escapeLatex(node.alt ?? '')
    case 'footnoteReference': {
      const children = ctx.footnotes.get(node.identifier.toLowerCase())
      if (!children || ctx.footnoteDepth > 0) return `\\textsuperscript{${escapeLatex(node.identifier)}}`
      ctx.footnoteDepth += 1
      const text = children.map((child) => (child.type === 'paragraph' ? inlines(child.children, ctx) : blockLatex(child, ctx).trim())).filter(Boolean).join('\\par ')
      ctx.footnoteDepth -= 1
      return `\\footnote{${text}}`
    }
    default: return ''
  }
}

function imageLatex(source: string, alt: string, ctx: Ctx): string {
  const image = ctx.images.get(source)
  const sheet = parseSheetAlt(alt)
  // LaTeX reads PNG and JPEG; anything else stays a caption.
  if (!image || (image.mime !== 'image/png' && image.mime !== 'image/jpeg')) return sheet ? '' : `\\emph{[${escapeLatex(alt || 'Bild')}]}`
  let file = ctx.files.get(source)
  if (!file) {
    file = { name: `images/bild-${ctx.files.size + 1}.${image.mime === 'image/jpeg' ? 'jpg' : 'png'}`, bytes: image.bytes }
    ctx.files.set(source, file)
  }
  // Pixels at 96 dpi, never wider than the text, never taller than most of the page.
  const widthPt = Math.max(1, image.width) * 0.75
  const width = sheet ? `${Math.min(1, Math.max(0.05, sheet.width)).toFixed(3)}\\linewidth` : widthPt >= ctx.textWidthPt ? '\\linewidth' : `${widthPt.toFixed(1)}pt`
  return `\\includegraphics[width=${width},height=0.8\\textheight,keepaspectratio]{${file.name}}`
}

const listLatex = (list: List, ctx: Ctx): string => {
  const task = list.children.some((item) => item.checked === true || item.checked === false)
  const env = list.ordered && !task ? 'enumerate' : 'itemize'
  const lines = [`\\begin{${env}}`]
  if (env === 'enumerate') {
    ctx.enumerateDepth += 1
    if (list.start && list.start !== 1 && ctx.enumerateDepth <= 4) lines.push(`\\setcounter{enum${['i', 'ii', 'iii', 'iv'][ctx.enumerateDepth - 1]}}{${list.start - 1}}`)
  }
  for (const item of list.children) {
    const marker = item.checked === true ? '[$\\boxtimes$]' : item.checked === false ? '[$\\square$]' : ''
    const body = item.children.map((child) => (child.type === 'paragraph' ? inlines(child.children, ctx) : blockLatex(child, ctx).trim())).join('\n\n')
    lines.push(`\\item${marker} ${body}`)
  }
  lines.push(`\\end{${env}}`)
  if (env === 'enumerate') ctx.enumerateDepth -= 1
  return lines.join('\n')
}

const cellText = (cell: Table['children'][number]['children'][number]) => cell.children.map((child) => ('value' in child ? String(child.value) : '')).join('')

const tableLatex = (table: Table, ctx: Ctx): string => {
  const columns = Math.max(1, ...table.children.map((row) => row.children.length))
  // Column widths follow the longest text in each column, between a minimum and the full text width.
  const lengths = Array.from({ length: columns }, (_, column) => Math.max(6, ...table.children.map((row) => (row.children[column] ? Math.min(40, [...cellText(row.children[column])].length + 2) : 0))))
  const total = lengths.reduce((sum, value) => sum + value, 0)
  const spec = lengths.map((length, column) => {
    // The column's share of the text width, less its padding and rule.
    const share = `\\dimexpr${((length / total) * 0.99).toFixed(3)}\\linewidth-2\\tabcolsep-1pt\\relax`
    const align = table.align?.[column] === 'center' ? '\\centering' : table.align?.[column] === 'right' ? '\\raggedleft' : '\\raggedright'
    return `>{${align}\\arraybackslash}p{${share}}`
  }).join('|')
  const row = (cells: string[]) => `${cells.join(' & ')} \\\\ \\hline`
  const rows = table.children.map((tableRow) => Array.from({ length: columns }, (_, column) => {
    const cell = tableRow.children[column]
    return cell ? inlines(cell.children, ctx) : ''
  }))
  const [head, ...body] = rows
  const header = head ? row(head.map((cell) => (cell ? `\\textbf{${cell}}` : ''))) : ''
  return [
    `\\begin{longtable}{|${spec}|}`,
    '\\hline',
    header,
    '\\endhead',
    ...body.map(row),
    '\\end{longtable}',
  ].join('\n')
}

const HEADINGS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph']
// Math that is its own environment cannot sit inside \[ \].
const OWN_ENVIRONMENT = /^\s*\\begin\{(?:align|align\*|equation|equation\*|gather|gather\*|multline|multline\*|eqnarray|eqnarray\*|flalign|flalign\*)\}/u

function blockLatex(node: RootContent, ctx: Ctx): string {
  switch (node.type) {
    case 'heading': {
      const depth = Math.min(6, Math.max(1, node.depth))
      // \paragraph and \subparagraph run into the next line; an empty box keeps the heading on a line of its own.
      // \fnkeepwithnext: a heading never stays alone at the bottom of a page (a table or picture after it may not break).
      return `\\fnkeepwithnext\n\\${HEADINGS[depth - 1]}{${inlines(node.children, ctx)}}${depth >= 4 ? '\\mbox{}\\par' : ''}`
    }
    case 'paragraph': {
      const only = node.children.length === 1 ? node.children[0] : null
      const text = inlines(node.children, ctx)
      return only?.type === 'image' && !parseSheetAlt(only.alt ?? '') ? `\\begin{center}\n${text}\n\\end{center}` : text
    }
    case 'math': {
      const value = clean(node.value).trim()
      return OWN_ENVIRONMENT.test(value) ? value : `\\[\n${value}\n\\]`
    }
    case 'code': {
      // A line "\end{verbatim}" would end the block early.
      // Lines longer than the text width are wrapped (a verbatim line would run off the page); the rest of a line is indented under it.
      const columns = Math.max(30, Math.floor(ctx.textWidthPt / CODE_CHAR_PT))
      const code = clean(node.value).replace(/\t/gu, '    ').split('\n').flatMap((line) => {
        const chars = [...line]
        if (chars.length <= columns) return [line]
        const indent = (/^\s*/u.exec(line)?.[0] ?? '').slice(0, Math.floor(columns / 2))
        const parts = [chars.slice(0, columns).join('')]
        for (let at = columns; at < chars.length; at += columns - indent.length - 2) parts.push(`${indent}  ${chars.slice(at, at + columns - indent.length - 2).join('')}`)
        return parts
      }).join('\n').replace(/\\end\{verbatim\}/gu, '\\end {verbatim}')
      return `{\\small\n\\begin{verbatim}\n${code}\n\\end{verbatim}\n}`
    }
    case 'blockquote': return `\\begin{quote}\n${node.children.map((child) => blockLatex(child, ctx)).join('\n\n')}\n\\end{quote}`
    case 'thematicBreak': return '\\noindent\\rule{\\linewidth}{0.4pt}'
    case 'list': return listLatex(node, ctx)
    case 'table': return tableLatex(node, ctx)
    case 'html': {
      const text = node.value.replace(/<!--[\s\S]*?-->/gu, '').replace(/<\/?(?:summary|details|div|p|li|tr|h[1-6]|br)\b[^>]*>/giu, '\n').replace(/<[^>]+>/gu, '')
        .replace(/&nbsp;/gu, ' ').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, '&')
      return text.split('\n').map((line) => line.trim()).filter(Boolean).map(escapeLatex).join('\n\n')
    }
    case 'footnoteDefinition': case 'definition': case 'yaml': return ''
    default: return ''
  }
}

const collectFootnotes = (tree: Root) => {
  const found = new Map<string, RootContent[]>()
  const walk = (node: Root | RootContent) => {
    if (node.type === 'footnoteDefinition') {
      if (!found.has(node.identifier.toLowerCase())) found.set(node.identifier.toLowerCase(), node.children as RootContent[])
      return
    }
    if ('children' in node) for (const child of node.children as RootContent[]) walk(child)
  }
  walk(tree)
  return found
}

export type LatexDocument = { tex: string; images: LatexImage[] }

/** The note as a LaTeX document, with the pictures it uses (to be saved next to it under `images/`). */
export async function noteToLatex(input: NoteExportInput, options: NoteExportOptions): Promise<LatexDocument> {
  const markdown = prepareNoteMarkdown(input.markdown)
  const tree = parseNoteMarkdown(markdown)
  const images = await resolveNoteImages(collectImageSources(tree), input.resolveImage, input.signal)
  const page = PAGE_SIZES_MM[options.pageSize]
  const textWidthMm = (options.landscape ? page.height : page.width) - 2 * MARGINS_MM[options.margins]
  const ctx: Ctx = { images, files: new Map(), footnotes: collectFootnotes(tree), footnoteDepth: 0, enumerateDepth: 0, textWidthPt: textWidthMm * 72 / 25.4 }
  const title = input.title.trim() || 'FaNotes'
  const titleHeading = options.includeTitle ? leadingTitleHeading(tree, title) : null
  const body = tree.children.filter((node) => node !== titleHeading).map((node) => blockLatex(node, ctx)).filter((text) => text.trim()).join('\n\n')
  const titleLatex = titleHeading ? inlines(titleHeading.children, ctx) : escapeLatex(title)
  const paper = options.pageSize === 'letter' ? 'letterpaper' : 'a4paper'
  const margin = `${MARGINS_MM[options.margins]}mm`
  const tex = [
    '% Exported from FaNotes. Compile with LuaLaTeX or XeLaTeX for every Unicode character (pdfLaTeX works for',
    '% Latin text). Pictures are in the images folder next to this file.',
    `\\documentclass[11pt,${paper}${options.landscape ? ',landscape' : ''}]{article}`,
    '\\usepackage{iftex}',
    '\\ifPDFTeX',
    '  \\usepackage[utf8]{inputenc}',
    '  \\usepackage[T1]{fontenc}',
    '  \\usepackage{lmodern}',
    '\\else',
    '  \\usepackage{fontspec}',
    '\\fi',
    `\\usepackage[${paper},margin=${margin}${options.landscape ? ',landscape' : ''}]{geometry}`,
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{graphicx}',
    '\\usepackage[table]{xcolor}',
    '\\usepackage[normalem]{ulem}',
    '\\usepackage{array,longtable}',
    '\\usepackage{hyperref}',
    `\\hypersetup{pdftitle={${escapeLatex(title)}},colorlinks=true,linkcolor=blue!60!black,urlcolor=blue!60!black}`,
    '\\setcounter{secnumdepth}{0}',
    '\\setlength{\\parindent}{0pt}',
    '\\setlength{\\parskip}{0.6em}',
    '\\newcommand{\\fnhighlight}[1]{\\colorbox{yellow!55}{\\strut #1}}',
    // Starts a new page when less than five lines are left (what the needspace package does).
    '\\makeatletter',
    '\\newcommand{\\fnkeepwithnext}{\\par\\begingroup\\dimen@=\\pagegoal\\advance\\dimen@-\\pagetotal\\ifdim\\dimen@<5\\baselineskip\\ifdim\\dimen@>\\z@\\vfil\\penalty-\\@M\\fi\\fi\\endgroup}',
    '\\makeatother',
    '\\begin{document}',
    ...(options.includeTitle ? [`{\\LARGE\\bfseries ${titleLatex}\\par}`, '\\vspace{0.4em}\\hrule\\vspace{1em}', ''] : []),
    body,
    '',
    '\\end{document}',
    '',
  ].join('\n')
  return { tex, images: [...ctx.files.values()] }
}
