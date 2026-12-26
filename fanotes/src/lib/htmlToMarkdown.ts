/**
 * Converts clipboard HTML (Word, LibreOffice, web pages) into Markdown: bold, italic, strike,
 * underline, highlight, super- and subscript, links, lists, headings, code, quotes and rules. Scripts, styles and event handlers never
 * reach the output because only text and a fixed set of elements are read.
 */
import { joinRuns } from './markdownRuns'
import { htmlTableToMarkdown } from './markdownTableDom'

const SKIPPED = new Set(['script', 'style', 'head', 'meta', 'link', 'title', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'o:p', 'xml'])
const STRUCTURAL = /<(?:b|strong|i|em|s|del|strike|u|ins|mark|sup|sub|a|code|kbd|pre|ul|ol|li|h[1-6]|blockquote|hr)[\s>/]|font-weight\s*:\s*(?:bold|[6-9]00)|font-style\s*:\s*italic|line-through|underline|vertical-align\s*:\s*(?:super|sub)|mso-highlight|mso-list/iu

const escapeText = (text: string) => text
  .replace(/\\/gu, '\\\\')
  .replace(/([*`[\]])/gu, '\\$1')
  .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
  .replace(/~~/gu, '\\~\\~')
  // A literal "<sup>" in pasted text stays text instead of turning into formatting.
  .replace(/<(?=\/?[A-Za-z])/gu, '\\<')

const safeHref = (href: string) => (/^(?:https?:|mailto:)/iu.test(href.trim()) ? href.trim().replace(/ /gu, '%20').replace(/\)/gu, '%29').replace(/\(/gu, '%28') : '')

/** <br> marker: whitespace to the padding logic, turned into a Markdown hard break at the end of inlineChildren. */
const HARD_BREAK = '\u2028'

/** Keeps pasted text from turning into block syntax at the start of a line ("1. Januar", "# 5 Tipps", "- x", "---"). */
export const escapeLineStart = (line: string) => line
  .replace(/^(\s*)(#{1,6})(\s|$)/u, '$1\\$2$3')
  .replace(/^(\s*)([-+>])(\s|$)/u, '$1\\$2$3')
  .replace(/^(\s*)(\d+)([.)])(\s|$)/u, '$1$2\\$3$4')
  .replace(/^(\s*)([-=_]{3,})\s*$/u, '$1\\$2')

const WORD_ITEM = '\u0001'
/** Set only while htmlDocumentToMarkdown runs (the conversion is synchronous): turns an <img> into Markdown. */
let imageHook: ((source: string, alt: string) => string | null) | null = null
type Ctx = { listDepth: number }

const styleOf = (element: Element) => element.getAttribute('style') ?? ''

function inline(node: Node, inHeading: boolean): string {
  if (node.nodeType === 3) return escapeText((node.textContent ?? '').replace(/[\s ]+/gu, ' '))
  if (node.nodeType !== 1) return ''
  const element = node as Element
  const tag = element.tagName.toLowerCase()
  if (SKIPPED.has(tag)) return ''
  if (/mso-list\s*:\s*ignore/iu.test(styleOf(element))) return ''
  if (tag === 'br') return HARD_BREAK
  if (tag === 'img') {
    if (!imageHook) return ''
    const alt = (element.getAttribute('alt') ?? '').replace(/[\s ]+/gu, ' ').trim()
    return imageHook(element.getAttribute('src') ?? '', alt) ?? (alt ? escapeText(alt) : '')
  }
  if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') {
    const text = (element.textContent ?? '').replace(/\s+/gu, ' ')
    if (!text.trim()) return text
    const fence = text.includes('`') ? '``' : '`'
    return `${fence}${fence === '``' ? ` ${text.trim()} ` : text.trim()}${fence}`
  }
  const inner = joinRuns(Array.from(element.childNodes).map((child) => inline(child, inHeading)))
  if (!inner.trim()) return inner
  const style = styleOf(element)
  const normalWeight = /font-weight\s*:\s*(?:normal|[1-4]00)/iu.test(style)
  const bold = !inHeading && !normalWeight && (tag === 'b' || tag === 'strong' || /font-weight\s*:\s*(?:bold|[6-9]00)/iu.test(style))
  const italic = tag === 'i' || tag === 'em' || tag === 'cite' || /font-style\s*:\s*italic/iu.test(style)
  const strike = tag === 's' || tag === 'del' || tag === 'strike' || /line-through/iu.test(style)
  const underline = tag === 'u' || tag === 'ins' || (tag !== 'a' && /text-decoration(?:-line)?\s*:[^;]*underline/iu.test(style))
  const highlight = tag === 'mark' || /mso-highlight\s*:\s*(?!none)[a-z#]/iu.test(style) || /background(?:-color)?\s*:\s*(?:yellow|#ff0\b|#ffff00)/iu.test(style)
  const superscript = tag === 'sup' || /vertical-align\s*:\s*super/iu.test(style)
  const subscript = !superscript && (tag === 'sub' || /vertical-align\s*:\s*sub\b/iu.test(style))
  const pad = /^(\s*)([\s\S]*?)(\s*)$/u.exec(inner)!
  let out = pad[2]
  if (tag === 'a') {
    const href = safeHref(element.getAttribute('href') ?? '')
    if (href) out = `[${out}](${href})`
  }
  if (superscript) out = `<sup>${out}</sup>`
  if (subscript) out = `<sub>${out}</sub>`
  if (strike) out = `~~${out}~~`
  if (underline) out = `<u>${out}</u>`
  if (highlight) out = `<mark>${out}</mark>`
  if (italic) out = `*${out}*`
  if (bold) out = `**${out}**`
  return `${pad[1]}${out}${pad[3]}`
}

const inlineChildren = (element: Element, inHeading = false) => joinRuns(Array.from(element.childNodes).map((child) => inline(child, inHeading)))
  .replace(/ *\n */gu, '\n').replace(/[ \t]{2,}(?!\n)/gu, ' ').replace(/^\s+|\s+$/gu, '')
  .replace(/ *(\u2028+) */gu, (_, breaks: string) => (breaks.length === 1 ? '  \n' : '\n'.repeat(breaks.length)))
  .split('\n').map(escapeLineStart).join('\n')

const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption', 'address', 'center', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'table', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'form', 'fieldset'])
const isBlock = (node: Node): boolean => node.nodeType === 1 && BLOCK_TAGS.has((node as Element).tagName.toLowerCase())
const containsBlock = (node: Node): boolean => node.nodeType === 1 && Array.from(node.childNodes).some((child) => isBlock(child) || containsBlock(child))
/**
 * Google Docs wraps the whole clipboard in `<b style="font-weight:normal">`, other sources in a `<span>` or `<font>`:
 * an inline element that holds paragraphs, lists or headings. Read as one run it glued every paragraph together.
 */
const WRAPPERS = new Set(['b', 'strong', 'i', 'em', 'span', 'font', 'u', 'big', 'small'])
const isWrapper = (node: Node) => node.nodeType === 1 && WRAPPERS.has((node as Element).tagName.toLowerCase()) && containsBlock(node)

const indentBlock = (text: string, first: string, rest: string) => text.split('\n').map((line, index) => (index === 0 ? `${first}${line}` : (line ? `${rest}${line}` : ''))).join('\n')

/** The tick box of a copied checklist item (web pages: an <input>, Google Docs: a role on the item itself), or ''. */
function taskBox(item: Element): string {
  if (item.getAttribute('role') === 'checkbox') return item.getAttribute('aria-checked') === 'true' ? '[x] ' : '[ ] '
  for (const input of Array.from(item.getElementsByTagName('input'))) {
    if ((input.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') continue
    let owner = input.parentNode as Element | null
    while (owner && owner !== item && owner.tagName?.toLowerCase() !== 'li') owner = owner.parentNode as Element | null
    if (owner === item) return input.hasAttribute('checked') ? '[x] ' : '[ ] '
  }
  return ''
}

function listItems(list: Element, ctx: Ctx): string[] {
  const ordered = list.tagName.toLowerCase() === 'ol'
  let number = Number(list.getAttribute('start')) || 1
  const lines: string[] = []
  let previousMarker = ''
  for (const child of Array.from(list.children)) {
    const childTag = child.tagName.toLowerCase()
    // A list written straight inside a list (invalid but common) belongs to the item before it.
    if ((childTag === 'ul' || childTag === 'ol') && lines.length) {
      const nested = listItems(child, { listDepth: ctx.listDepth + 1 }).join('\n')
      lines[lines.length - 1] += `\n${indentBlock(nested, ' '.repeat(previousMarker.length), ' '.repeat(previousMarker.length))}`
      continue
    }
    if (childTag === 'ul' || childTag === 'ol') { lines.push(...listItems(child, { listDepth: ctx.listDepth + 1 })); continue }
    if (childTag !== 'li') continue
    const marker = ordered ? `${number}. ` : '- '
    previousMarker = marker
    number += 1
    const body = `${taskBox(child)}${blocks(child, { listDepth: ctx.listDepth + 1 }).join('\n')}`
    lines.push(indentBlock(body || '', marker, ' '.repeat(marker.length)).replace(/\s+$/u, ''))
  }
  return lines
}

/** Word writes list entries as paragraphs tagged `mso-list`; the bullet text is wrapped in an "Ignore" span. */
function wordListEntry(element: Element) {
  const match = /mso-list\s*:\s*[^;"']*?level(\d+)/iu.exec(styleOf(element))
  if (!match) return null
  const marker = (element.querySelector('[style*="mso-list:Ignore" i], [style*="mso-list: Ignore" i]')?.textContent ?? '').trim()
  return { level: Math.min(6, Number(match[1]) || 1), ordered: /^[0-9a-z]+[.)]$/iu.test(marker) && !/^[·•o§]$/u.test(marker) }
}

/**
 * The Word list paragraphs of one list (`\u0001<level><marker> text` per line) as nested Markdown: a child list
 * is indented to the content column of its parent item, three columns under `1.` and two under `-`.
 */
function wordListMarkdown(block: string): string {
  const widths: number[] = []
  return block.split('\n').map((line) => {
    const match = /^\u0001(\d+)(1\.|-) ([\s\S]*)$/u.exec(line)
    if (!match) return line.replaceAll(WORD_ITEM, '')
    const level = Number(match[1])
    widths.length = Math.min(widths.length, level - 1)
    let indent = 0
    for (let at = 0; at < level - 1; at += 1) indent += widths[at] ?? 2
    widths[level - 1] = match[2] === '-' ? 2 : 3
    return `${' '.repeat(indent)}${match[2]} ${match[3]}`
  }).join('\n')
}

/** Opening and closing Markdown of a wrapper element's own formatting, or null (Google Docs' `font-weight:normal` wrapper has none). */
function wrapperMarks(element: Element): [string, string] | null {
  const tag = element.tagName.toLowerCase()
  const style = styleOf(element)
  const bold = !/font-weight\s*:\s*(?:normal|[1-4]00)/iu.test(style) && (tag === 'b' || tag === 'strong' || /font-weight\s*:\s*(?:bold|[6-9]00)/iu.test(style))
  const italic = tag === 'i' || tag === 'em' || /font-style\s*:\s*italic/iu.test(style)
  const strike = /line-through/iu.test(style)
  const underline = tag === 'u' || /text-decoration(?:-line)?\s*:[^;]*underline/iu.test(style)
  let open = ''
  let close = ''
  if (underline) { open = `<u>${open}`; close = `${close}</u>` }
  if (strike) { open = `~~${open}`; close = `${close}~~` }
  if (italic) { open = `*${open}`; close = `${close}*` }
  if (bold) { open = `**${open}`; close = `${close}**` }
  return open ? [open, close] : null
}

const wrapText = (text: string, open: string, close: string) => {
  const match = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text)!
  if (!match[2]) return text
  // Text that is bold inside a bold wrapper is bold once.
  const inner = open.startsWith('**') ? match[2].replace(/(?<!\\)\*\*/gu, '') : match[2]
  return `${match[1]}${open}${inner}${close}${match[3]}`
}

/** The formatting of a wrapper that holds blocks applies to each block's text: list item text, quote text, paragraph lines. Code and tables stay as they are. */
function formatBlock(block: string, open: string, close: string): string {
  if (/^(?:`{3,}|~{3,}|\||-{3}$)/u.test(block)) return block
  return block.split('\n').map((line) => {
    const hardBreak = /( {2})$/u.exec(line)?.[1] ?? ''
    const body = hardBreak ? line.slice(0, -2) : line
    const prefix = /^(\s*(?:>\s*)*(?:#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+)?)([\s\S]*)$/u.exec(body)!
    const heading = prefix[1].includes('#')
    return `${prefix[1]}${wrapText(prefix[2], heading && open.includes('**') ? open.replace('**', '') : open, heading && open.includes('**') ? close.replace('**', '') : close)}${hardBreak}`
  }).join('\n')
}

function blocks(parent: Element, ctx: Ctx): string[] {
  const out: string[] = []
  let run: Node[] = []
  const flush = () => {
    if (!run.length) return
    const holder = parent.ownerDocument.createElement('span')
    holder.append(...run.map((node) => node.cloneNode(true)))
    const text = inlineChildren(holder)
    if (text) out.push(text)
    run = []
  }
  for (const node of Array.from(parent.childNodes)) {
    if (isWrapper(node)) {
      flush()
      const marks = wrapperMarks(node as Element)
      out.push(...blocks(node as Element, ctx).map((block) => (marks ? formatBlock(block, marks[0], marks[1]) : block)))
      continue
    }
    if (!isBlock(node)) { run.push(node); continue }
    flush()
    const element = node as Element
    const tag = element.tagName.toLowerCase()
    if (/^h[1-6]$/u.test(tag)) {
      const text = inlineChildren(element, true).replace(/\s*\n\s*/gu, ' ')
      if (text) out.push(`${'#'.repeat(Number(tag[1]))} ${text}`)
    } else if (tag === 'ul' || tag === 'ol') {
      const items = listItems(element, ctx)
      if (items.length) out.push(items.join('\n'))
    } else if (tag === 'li') {
      const inner = blocks(element, ctx).join('\n\n')
      if (inner) out.push(`- ${inner}`)
    } else if (tag === 'blockquote') {
      const inner = blocks(element, ctx).join('\n\n')
      if (inner) out.push(inner.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n'))
    } else if (tag === 'pre') {
      const text = (element.textContent ?? '').replace(/\r\n?/gu, '\n').replace(/^\n+|\s+$/gu, '')
      if (text) {
        const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length))
        const fence = '`'.repeat(Math.max(3, longest + 1))
        out.push(`${fence}\n${text}\n${fence}`)
      }
    } else if (tag === 'hr') {
      out.push('---')
    } else if (tag === 'table') {
      const markdown = htmlTableToMarkdown(element.outerHTML)
      const text = markdown ?? inlineChildren(element)
      if (text) out.push(text)
    } else {
      const entry = tag === 'p' ? wordListEntry(element) : null
      if (entry) {
        const text = inlineChildren(element).replace(/\s*\n\s*/gu, ' ')
        if (text) out.push(`${WORD_ITEM}${entry.level}${entry.ordered ? '1.' : '-'} ${text}`)
      } else if (Array.from(element.childNodes).some((child) => isBlock(child) || isWrapper(child))) {
        out.push(...blocks(element, ctx))
      } else {
        const text = inlineChildren(element)
        if (text) out.push(text)
      }
    }
  }
  flush()
  // Consecutive Word list paragraphs (marked with WORD_ITEM) belong to one list: no blank line between them.
  const merged = out.reduce<string[]>((joined, block) => {
    const last = joined[joined.length - 1]
    if (block.startsWith(WORD_ITEM) && last?.startsWith(WORD_ITEM)) joined[joined.length - 1] = `${last}\n${block}`
    else joined.push(block)
    return joined
  }, [])
  return merged.map((block) => (block.startsWith(WORD_ITEM) ? wordListMarkdown(block) : block))
}

/**
 * Markdown for rich clipboard HTML, or null when the HTML carries no formatting worth converting
 * (then the plain-text flavour is pasted as before).
 */
export function htmlToMarkdown(html: string): string | null {
  if (!html || !STRUCTURAL.test(html)) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (!doc.body) return null
  const text = blocks(doc.body, { listDepth: 0 }).map((block) => block.replaceAll(WORD_ITEM, '')).join('\n\n').replace(/\n{3,}/gu, '\n\n').trim()
  if (!text) return null
  return text
}

/**
 * A whole web page (an opened .html file) as Markdown: the same rules as rich paste, but every page converts (also
 * plain text) and pictures are kept through `image`, which returns the Markdown for one picture (or null to keep
 * only its alt text). Only the body is read; head, scripts and styles never reach the note.
 */
export function htmlDocumentToMarkdown(html: string, options: { image?: (source: string, alt: string) => string | null } = {}): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (!doc.body) return ''
  imageHook = options.image ?? null
  try {
    return blocks(doc.body, { listDepth: 0 }).map((block) => block.replaceAll(WORD_ITEM, '')).join('\n\n').replace(/\n{3,}/gu, '\n\n').trim()
  } finally {
    imageHook = null
  }
}
