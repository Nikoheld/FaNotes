/**
 * The inline formatting of one Markdown line as Word sees it: formatted spans (bold, italic,
 * strike, super-/subscript, underline, highlight, links, inline code), opaque atoms (escapes,
 * inline math, other HTML) and the block prefix (heading, list, task, quote).
 *
 * The note text stays Markdown. A line can be read as "units" (visible characters and atoms,
 * each with its set of formats) and written back from units. Every rewrite is parsed again and
 * only used when the result shows exactly the intended formatting, so an edit can never turn
 * text into stray markers or drop formatting it did not mean to change.
 */
import { EditorState, type Line } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { wikiLinkExtension } from './cmWikiLinkParser'

type Extensions = NonNullable<NonNullable<Parameters<typeof markdown>[0]>['extensions']>
type Tree = ReturnType<typeof syntaxTree>

const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\p{P}\p{S}]/u
const STRIKE_DELIMITER = { resolve: 'Strikethrough', mark: 'StrikethroughMark' }

/** GFM `~~strike~~` (the same rules as @lezer/markdown's Strikethrough). */
export const strikethroughExtension: Extensions = {
  defineNodes: [{ name: 'Strikethrough' }, { name: 'StrikethroughMark' }],
  parseInline: [{
    name: 'Strikethrough',
    after: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 126 || cx.char(pos + 1) !== 126 || cx.char(pos + 2) === 126) return -1
      const before = cx.slice(pos - 1, pos)
      const after = cx.slice(pos + 2, pos + 3)
      const spaceBefore = /\s|^$/u.test(before)
      const spaceAfter = /\s|^$/u.test(after)
      const punctBefore = PUNCTUATION.test(before)
      const punctAfter = PUNCTUATION.test(after)
      return cx.addDelimiter(
        STRIKE_DELIMITER,
        pos,
        pos + 2,
        !spaceAfter && (!punctAfter || spaceBefore || punctBefore),
        !spaceBefore && (!punctBefore || spaceAfter || punctAfter),
      )
    },
  }],
}

/** The Markdown dialect of the note editor. */
export const noteMarkdownExtensions: Extensions = [wikiLinkExtension, strikethroughExtension]

let verifyLanguage: ReturnType<typeof markdown> | null = null
const standaloneLanguage = () => (verifyLanguage ??= markdown({ extensions: noteMarkdownExtensions }))

export type FormatKind = 'strong' | 'emphasis' | 'strike' | 'code' | 'sup' | 'sub' | 'underline' | 'mark' | 'link'
/** Formats of one visible character: kind -> attribute ('' or, for links, the hidden `](url)` part). */
export type Fmt = Readonly<Partial<Record<FormatKind, string>>>

export type InlineSpan = {
  kind: FormatKind
  /** Opening marker [from, openTo), content [openTo, closeFrom), closing marker [closeFrom, to). */
  from: number
  openTo: number
  closeFrom: number
  to: number
  open: string
  close: string
  /** Crosses the line or overlaps another span unevenly: shown as source and never rewritten. */
  loose: boolean
}

export type AtomKind = 'escape' | 'math' | 'html' | 'image' | 'autolink' | 'comment' | 'wiki'
export type InlineAtom = {
  kind: AtomKind
  from: number
  to: number
  /** The visible part (escape: the character, wiki: the label). */
  innerFrom: number
  innerTo: number
}

export type PrefixKind = 'heading' | 'bullet' | 'task' | 'ordered' | 'quote'
export type LinePrefix = {
  kind: PrefixKind
  /** The hidden marker (after the indentation): `# `, `- `, `- [ ] `, `1. `, `> `. */
  from: number
  to: number
  level: number
  checked: boolean
  /** Position of `[` of a task box. */
  boxFrom: number
  /** `1.` of an ordered item. */
  number: string
}

export type LineInfo = {
  from: number
  to: number
  text: string
  /** Inside a code block, HTML block or the like: no formatting at all. */
  raw: boolean
  /** The syntax tree covered the line. */
  complete: boolean
  prefix: LinePrefix | null
  spans: InlineSpan[]
  atoms: InlineAtom[]
}

const INLINE_MATH = /(?<!\$)\$([^$\n]+?)\$(?!\$)/gu
const HTML_SPAN = /^<(\/?)(sup|sub|u|mark|b|strong|i|em|s|del)\s*>$/iu
const HTML_KIND: Record<string, FormatKind> = {
  sup: 'sup', sub: 'sub', u: 'underline', mark: 'mark', b: 'strong', strong: 'strong', i: 'emphasis', em: 'emphasis', s: 'strike', del: 'strike',
}
const RAW_BLOCKS = new Set(['FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock', 'ProcessingInstructionBlock', 'LinkReference'])

export const linePrefixOf = (text: string, from: number): LinePrefix | null => {
  const make = (kind: PrefixKind, indent: number, length: number, extra: Partial<LinePrefix> = {}): LinePrefix => ({
    kind, from: from + indent, to: from + length, level: 0, checked: false, boxFrom: -1, number: '', ...extra,
  })
  const heading = /^(\s*)(#{1,6})[ \t]+/u.exec(text)
  if (heading) return make('heading', heading[1].length, heading[0].length, { level: heading[2].length })
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(text)) return null
  const task = /^(\s*)[-+*][ \t]+\[([ xX])\][ \t]+/u.exec(text)
  if (task) return make('task', task[1].length, task[0].length, { checked: task[2] !== ' ', boxFrom: from + text.indexOf('[', task[1].length) })
  const bullet = /^(\s*)[-+*][ \t]+/u.exec(text)
  if (bullet) return make('bullet', bullet[1].length, bullet[0].length)
  const ordered = /^(\s*)(\d{1,9}[.)])[ \t]+/u.exec(text)
  if (ordered) return make('ordered', ordered[1].length, ordered[0].length, { number: ordered[2] })
  const quote = /^(\s*)>[ \t]?/u.exec(text)
  if (quote) return make('quote', quote[1].length, quote[0].length)
  return null
}

/** Reads the formatting of one line from the syntax tree (null-safe for a tree that does not reach it). */
export function analyzeLine(state: EditorState, line: Line, givenTree?: Tree): LineInfo {
  let tree: Tree | null = givenTree ?? syntaxTree(state)
  if (tree.length < line.to) tree = ensureSyntaxTree(state, line.to, 25)
  const info: LineInfo = { from: line.from, to: line.to, text: line.text, raw: false, complete: Boolean(tree), prefix: null, spans: [], atoms: [] }
  if (!tree || !line.text) return info
  const slice = (from: number, to: number) => line.text.slice(from - line.from, to - line.from)
  const tags: Array<{ name: string; closing: boolean; from: number; to: number; text: string }> = []
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (ref) => {
      if (ref.to < line.from || ref.from > line.to) return false
      const name = ref.name
      if (RAW_BLOCKS.has(name)) {
        if (ref.from < line.to && ref.to > line.from) info.raw = true
        return false
      }
      if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough') {
        const node = ref.node
        const first = node.firstChild
        const last = node.lastChild
        const markName = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
        if (first && last && first !== last && first.name === markName && last.name === markName) {
          const loose = node.from < line.from || node.to > line.to
          info.spans.push({
            kind: name === 'Emphasis' ? 'emphasis' : name === 'StrongEmphasis' ? 'strong' : 'strike',
            from: node.from,
            openTo: first.to,
            closeFrom: last.from,
            to: node.to,
            open: loose ? '' : slice(node.from, first.to),
            close: loose ? '' : slice(last.from, node.to),
            loose,
          })
        }
        return undefined
      }
      if (name === 'Link') {
        const node = ref.node
        const marks: Array<{ from: number; to: number }> = []
        for (let child = node.firstChild; child; child = child.nextSibling) if (child.name === 'LinkMark') marks.push({ from: child.from, to: child.to })
        const inline = marks.length >= 4
          && slice(marks[0].from, marks[0].to) === '['
          && slice(marks[1].from, marks[1].to) === ']'
          && slice(marks[2].from, marks[2].to) === '('
          && marks[2].from === marks[1].to
          && slice(node.to - 1, node.to) === ')'
          && node.from >= line.from && node.to <= line.to
        if (inline && marks[1].from > marks[0].to) {
          info.spans.push({ kind: 'link', from: node.from, openTo: node.from + 1, closeFrom: marks[1].from, to: node.to, open: '[', close: slice(marks[1].from, node.to), loose: false })
        }
        return undefined
      }
      if (name === 'InlineCode') {
        const node = ref.node
        const first = node.firstChild
        const last = node.lastChild
        if (first && last && first !== last && last.from > first.to) {
          const loose = node.from < line.from || node.to > line.to
          info.spans.push({ kind: 'code', from: node.from, openTo: first.to, closeFrom: last.from, to: node.to, open: loose ? '' : slice(node.from, first.to), close: loose ? '' : slice(last.from, node.to), loose })
        }
        return false
      }
      const atom = (kind: AtomKind, innerFrom = ref.from, innerTo = ref.to) => {
        if (ref.from >= line.from && ref.to <= line.to) info.atoms.push({ kind, from: ref.from, to: ref.to, innerFrom, innerTo })
        return false
      }
      if (name === 'Escape') return atom('escape', ref.from + 1, ref.to)
      if (name === 'Image') return atom('image')
      if (name === 'Autolink') return atom('autolink')
      if (name === 'Comment') return atom('comment')
      if (name === 'WikiLink') {
        const body = slice(ref.from + 2, ref.to - 2)
        const pipe = body.indexOf('|')
        return pipe >= 0 ? atom('wiki', ref.from + 3 + pipe, ref.to - 2) : atom('wiki', ref.from + 2, ref.to - 2)
      }
      if (name === 'HTMLTag') {
        if (ref.from < line.from || ref.to > line.to) return false
        const text = slice(ref.from, ref.to)
        const match = HTML_SPAN.exec(text)
        if (match) tags.push({ name: match[2].toLowerCase(), closing: match[1] === '/', from: ref.from, to: ref.to, text })
        else info.atoms.push({ kind: 'html', from: ref.from, to: ref.to, innerFrom: ref.from, innerTo: ref.to })
        return false
      }
      return undefined
    },
  })
  if (info.raw) {
    info.spans = []
    info.atoms = []
    return info
  }
  // HTML formatting tags pair up within the line, innermost first.
  const stacks = new Map<string, typeof tags>()
  for (const tag of tags) {
    const stack = stacks.get(tag.name) ?? []
    stacks.set(tag.name, stack)
    if (!tag.closing) { stack.push(tag); continue }
    const open = stack.pop()
    if (!open) { info.atoms.push({ kind: 'html', from: tag.from, to: tag.to, innerFrom: tag.from, innerTo: tag.to }); continue }
    if (open.to === tag.from) {
      // An empty pair shows nothing; it stays visible so it can be seen and removed.
      info.atoms.push({ kind: 'html', from: open.from, to: open.to, innerFrom: open.from, innerTo: open.to }, { kind: 'html', from: tag.from, to: tag.to, innerFrom: tag.from, innerTo: tag.to })
      continue
    }
    info.spans.push({ kind: HTML_KIND[tag.name], from: open.from, openTo: open.to, closeFrom: tag.from, to: tag.to, open: open.text, close: tag.text, loose: false })
  }
  for (const stack of stacks.values()) for (const open of stack) info.atoms.push({ kind: 'html', from: open.from, to: open.to, innerFrom: open.from, innerTo: open.to })

  // Inline math wins over everything but code: a `*` inside `$a*b*c$` is no emphasis.
  const codeSpans = info.spans.filter((span) => span.kind === 'code')
  for (const match of line.text.matchAll(INLINE_MATH)) {
    const from = line.from + (match.index ?? 0)
    const to = from + match[0].length
    if (codeSpans.some((span) => span.from < to && span.to > from)) continue
    if (info.atoms.some((atom) => atom.kind !== 'escape' && atom.kind !== 'html' && atom.from < to && atom.to > from)) continue
    if (info.spans.some((span) => span.kind === 'link' && span.closeFrom < to && span.to > from)) continue
    if (info.atoms.some((atom) => atom.kind === 'escape' && atom.from < from + 1 && atom.to > from)) continue
    info.atoms = info.atoms.filter((atom) => !(atom.from >= from && atom.to <= to))
    info.spans = info.spans.filter((span) => {
      const markerInside = (span.from >= from && span.from < to) || (span.closeFrom >= from && span.closeFrom < to)
      return !markerInside
    })
    info.atoms.push({ kind: 'math', from, to, innerFrom: from, innerTo: to })
  }
  // Uneven overlaps (`<sup>**a</sup>**`) are left alone.
  for (const a of info.spans) {
    if (a.loose) continue
    for (const b of info.spans) {
      if (a === b) continue
      if (a.from < b.from && b.from < a.to && a.to < b.to) { a.loose = true; b.loose = true }
    }
    for (const atom of info.atoms) {
      const inOpen = atom.from < a.openTo && atom.to > a.from
      const inClose = atom.from < a.to && atom.to > a.closeFrom
      if (inOpen || inClose) a.loose = true
    }
  }
  info.spans.sort((a, b) => a.from - b.from || b.to - a.to)
  info.atoms.sort((a, b) => a.from - b.from)
  info.prefix = linePrefixOf(line.text, line.from)
  return info
}

/** Analysis of a line of the given state by position. */
export const lineInfoAt = (state: EditorState, position: number) => analyzeLine(state, state.doc.lineAt(position))

/** Hidden ranges of a line in Word mode, sorted: the prefix, span markers, code backticks, escape backslashes, wiki link targets. */
export function hiddenRanges(info: LineInfo, reveal: readonly number[] = []): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  if (info.prefix) ranges.push([info.prefix.from, info.prefix.to])
  for (const span of info.spans) {
    if (span.loose) continue
    if (reveal.some((p) => (p > span.from && p < span.openTo) || (p > span.closeFrom && p < span.to))) continue
    ranges.push([span.from, span.openTo], [span.closeFrom, span.to])
  }
  for (const atom of info.atoms) {
    if (atom.kind === 'escape') ranges.push([atom.from, atom.innerFrom])
    else if (atom.kind === 'wiki') {
      if (reveal.some((p) => (p > atom.from && p < atom.innerFrom) || (p > atom.innerTo && p < atom.to))) continue
      ranges.push([atom.from, atom.innerFrom], [atom.innerTo, atom.to])
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  return ranges.filter(([from, to]) => to > from)
}

/** Hidden ranges merged into clusters of the same visual spot. */
export function hiddenClusters(info: LineInfo, reveal: readonly number[] = []): Array<[number, number]> {
  const clusters: Array<[number, number]> = []
  for (const [from, to] of hiddenRanges(info, reveal)) {
    const last = clusters[clusters.length - 1]
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else clusters.push([from, to])
  }
  return clusters
}

/**
 * Where the caret rests among hidden markers: right behind the visible character before it
 * (typing continues that character's formatting, like Word), or, at the start of a line,
 * behind the prefix and the opening markers.
 */
export function canonicalPosition(info: LineInfo, position: number, clusters = hiddenClusters(info)): number {
  for (const [from, to] of clusters) {
    if (position < from || position > to) continue
    const lineStart = !info.text.slice(0, from - info.from).trim()
    return lineStart ? to : from
  }
  return position
}

/** Where the text of a span ends that a caret can stand behind: before the closing markers of formats that end with it. */
const visibleEnd = (info: LineInfo, span: InlineSpan) => {
  let end = span.closeFrom
  for (let inner: InlineSpan | undefined = span; inner;) {
    inner = info.spans.find((other) => !other.loose && other.from >= span.openTo && other.to === end && other.closeFrom < end)
    if (inner) end = inner.closeFrom
  }
  return end
}

/** The link whose text ends at `position`. */
export const linkEndingAt = (info: LineInfo, position: number) => info.spans.find((span) => (
  !span.loose && span.kind === 'link' && span.openTo < span.closeFrom && position <= span.closeFrom && position >= visibleEnd(info, span)))

/** The address of the link that holds [from, to]: `from`..`to` of what stands between `](` and `)`, or null. */
export const linkAddressAt = (info: LineInfo, from: number, to = from): { from: number; to: number; link: InlineSpan } | null => {
  for (const link of info.spans) {
    if (link.loose || link.kind !== 'link' || !link.close.startsWith('](') || !link.close.endsWith(')')) continue
    if (from >= link.closeFrom + 2 && to <= link.to - 1) return { from: link.closeFrom + 2, to: link.to - 1, link }
  }
  return null
}

/**
 * Formats in effect for text typed at `position` (content of a span includes both of its ends). Behind the text of a link the
 * link has ended, like in Word: what is typed there is not part of it.
 */
export function formatsAt(info: LineInfo, position: number): Fmt {
  const fmt: Partial<Record<FormatKind, string>> = {}
  const ended = linkEndingAt(info, position)
  for (const span of info.spans) {
    if (span.loose || span === ended || position < span.openTo || position > span.closeFrom) continue
    fmt[span.kind] = span.kind === 'link' ? span.close : ''
  }
  return fmt
}

/** Formats of the visible character that starts at `position`. */
const formatsOfChar = (info: LineInfo, position: number): Fmt => {
  const fmt: Partial<Record<FormatKind, string>> = {}
  for (const span of info.spans) {
    if (span.loose || position < span.openTo || position >= span.closeFrom) continue
    fmt[span.kind] = span.kind === 'link' ? span.close : ''
  }
  return fmt
}

const FORMAT_ORDER: FormatKind[] = ['link', 'mark', 'underline', 'strong', 'emphasis', 'strike', 'sup', 'sub', 'code']
export const fmtKey = (fmt: Fmt) => FORMAT_ORDER.filter((kind) => fmt[kind] !== undefined).map((kind) => `${kind}=${fmt[kind]}`).join('|')
export const sameFmt = (a: Fmt, b: Fmt) => fmtKey(a) === fmtKey(b)

/** One visible character (or atom) of a line with its formats. */
export type Unit = {
  text: string
  fmt: Fmt
  /** Kept verbatim and never formatted (inserted Markdown, a line break). */
  raw?: boolean
  atom?: AtomKind
  /** Position in the original document. */
  source?: number
}

/** Units of [from, to) of an analysed line; markers of spans inside are dropped. Null when an atom or a loose span is cut. */
export function unitsOf(info: LineInfo, from: number, to: number): Unit[] | null {
  const units: Unit[] = []
  const markers: Array<[number, number]> = []
  for (const span of info.spans) {
    if (span.loose) {
      if (span.from < to && span.to > from) return null
      continue
    }
    markers.push([span.from, span.openTo], [span.closeFrom, span.to])
  }
  markers.sort((a, b) => a[0] - b[0])
  let position = from
  while (position < to) {
    const marker = markers.find(([start, end]) => position >= start && position < end)
    if (marker) {
      if (marker[1] > to) return null
      position = marker[1]
      continue
    }
    const atom = info.atoms.find((entry) => position >= entry.from && position < entry.to)
    if (atom) {
      if (atom.from !== position || atom.to > to) return null
      units.push({ text: info.text.slice(atom.from - info.from, atom.to - info.from), fmt: formatsOfChar(info, atom.from), atom: atom.kind, source: atom.from })
      position = atom.to
      continue
    }
    const code = info.text.codePointAt(position - info.from) ?? 0
    const length = code > 0xffff ? 2 : 1
    units.push({ text: info.text.slice(position - info.from, position - info.from + length), fmt: formatsOfChar(info, position), source: position })
    position += length
  }
  return units
}

/** Pulls `[from, to)` out to the edges of every span and atom it touches. */
export function expandRegion(info: LineInfo, from: number, to: number): [number, number] {
  let a = from
  let b = to
  let changed = true
  while (changed) {
    changed = false
    for (const span of info.spans) {
      if (span.loose || span.from > b || span.to < a) continue
      if (span.from < a) { a = span.from; changed = true }
      if (span.to > b) { b = span.to; changed = true }
    }
    for (const atom of info.atoms) {
      if (atom.from < a && atom.to > a) { a = atom.from; changed = true }
      if (atom.from < b && atom.to > b) { b = atom.to; changed = true }
    }
  }
  return [a, b]
}

const DELIMITED: FormatKind[] = ['strong', 'emphasis', 'strike']
const isSpace = (unit: Unit) => !unit.atom && !unit.raw && unit.fmt.code === undefined && /^\s+$/u.test(unit.text)

/** Bold, italic and strike cannot begin or end with a space in Markdown: such spaces lose that format. */
export function normalizeUnits(units: Unit[], splitAtOuter = false): Unit[] {
  const result = units.map((unit) => ({ ...unit, fmt: { ...unit.fmt } as Partial<Record<FormatKind, string>> }))
  // With HTML formats and links nested outside, a bold run is cut wherever one of them begins or ends.
  const outerKey = (unit: Unit) => (splitAtOuter ? fmtKey(Object.fromEntries(Object.entries(unit.fmt).filter(([kind]) => !DELIMITED.includes(kind as FormatKind) && kind !== 'code'))) : '')
  for (const kind of DELIMITED) {
    let start = 0
    while (start < result.length) {
      if (result[start].fmt[kind] === undefined) { start += 1; continue }
      let end = start + 1
      while (end < result.length && result[end].fmt[kind] !== undefined && outerKey(result[end]) === outerKey(result[start])) end += 1
      let left = start
      while (left < end && isSpace(result[left])) { delete result[left].fmt[kind]; left += 1 }
      let right = end - 1
      while (right >= left && isSpace(result[right])) { delete result[right].fmt[kind]; right -= 1 }
      start = end
    }
  }
  return result
}

export type MarkerStyle = {
  /** `*` or `_` for new italic runs. */
  emphasis: '*' | '_'
  /** Backslash-escape characters that would otherwise read as Markdown. */
  escape: boolean
  /** Reuse the markers the original spans were written with. */
  reuse: boolean
  /** Open HTML formats (sup, sub, u, mark) outside bold/italic/strike, so `**` never touches a tag. */
  htmlOuter?: boolean
  /** Last resort where Markdown delimiters cannot express it: `<b>`, `<i>`, `<s>` for new runs. */
  tags?: boolean
}

const ESCAPABLE = /[\\`*_~[\]<>$]/u

const codeFence = (content: string) => {
  const longest = Math.max(0, ...(content.match(/`+/gu) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : ''
  return { open: `${fence}${pad}`, close: `${pad}${fence}` }
}

type Serialized = { text: string; starts: number[]; ends: number[]; units: Unit[] }

/**
 * Writes units as Markdown with properly nested markers. `originals` are the spans the units came
 * from, so unchanged runs keep their markers (`__bold__` stays `__bold__`).
 */
export function serializeUnits(input: Unit[], style: MarkerStyle, originals: readonly InlineSpan[] = []): Serialized {
  let units = normalizeUnits(input, Boolean(style.htmlOuter))
  if (style.escape) {
    units = units.map((unit) => (!unit.atom && !unit.raw && unit.fmt.code === undefined && ESCAPABLE.test(unit.text)
      ? { ...unit, text: `\\${unit.text}`, atom: 'escape' as const }
      : unit))
  }
  const count = units.length
  // runEnd[kind][i]: first index after i whose format for kind differs.
  const runEnd = new Map<FormatKind, Int32Array>()
  for (const kind of FORMAT_ORDER) {
    const ends = new Int32Array(count + 1)
    ends[count] = count
    for (let index = count - 1; index >= 0; index -= 1) {
      const value = units[index].fmt[kind]
      ends[index] = value !== undefined && index + 1 < count && units[index + 1].fmt[kind] === value ? ends[index + 1] : index + 1
    }
    runEnd.set(kind, ends)
  }
  const used = new Set<InlineSpan>()
  const markersFor = (kind: FormatKind, attr: string, start: number, end: number): { open: string; close: string } => {
    if (kind === 'code') {
      const content = units.slice(start, end).map((unit) => unit.text).join('')
      const original = style.reuse ? originals.find((span) => span.kind === 'code' && !used.has(span) && units.slice(start, end).some((unit) => unit.source !== undefined && unit.source >= span.openTo && unit.source < span.closeFrom)) : undefined
      if (original) {
        const fence = original.open.replace(/ +$/u, '')
        const longest = Math.max(0, ...(content.match(/`+/gu) ?? []).map((run) => run.length))
        if (fence.length > longest && !(content.startsWith('`') && original.open === fence) && !(content.endsWith('`') && original.close === fence)) {
          used.add(original)
          return { open: original.open, close: original.close }
        }
      }
      return codeFence(content)
    }
    if (kind === 'link') return { open: '[', close: attr }
    if (style.reuse) {
      const original = originals.find((span) => span.kind === kind && !used.has(span) && units.slice(start, end).some((unit) => unit.source !== undefined && unit.source >= span.openTo && unit.source < span.closeFrom))
      if (original) { used.add(original); return { open: original.open, close: original.close } }
    }
    if (style.tags) {
      if (kind === 'strong') return { open: '<b>', close: '</b>' }
      if (kind === 'emphasis') return { open: '<i>', close: '</i>' }
      if (kind === 'strike') return { open: '<s>', close: '</s>' }
    }
    switch (kind) {
      case 'strong': return { open: '**', close: '**' }
      case 'emphasis': return { open: style.emphasis, close: style.emphasis }
      case 'strike': return { open: '~~', close: '~~' }
      case 'sup': return { open: '<sup>', close: '</sup>' }
      case 'sub': return { open: '<sub>', close: '</sub>' }
      case 'underline': return { open: '<u>', close: '</u>' }
      case 'mark': return { open: '<mark>', close: '</mark>' }
      default: return { open: '', close: '' }
    }
  }
  let text = ''
  const starts: number[] = []
  const ends: number[] = []
  const stack: Array<{ kind: FormatKind; attr: string; close: string }> = []
  for (let index = 0; index < count; index += 1) {
    const unit = units[index]
    const fmt = unit.raw ? {} : unit.fmt
    const missing = FORMAT_ORDER.filter((kind) => fmt[kind] !== undefined && !stack.some((entry) => entry.kind === kind && entry.attr === fmt[kind]))
    let cut = stack.findIndex((entry) => fmt[entry.kind] !== entry.attr)
    // Nothing can open inside code: it is always the innermost run.
    const codeAt = stack.findIndex((entry) => entry.kind === 'code')
    if (codeAt >= 0 && missing.length && (cut < 0 || codeAt < cut)) cut = codeAt
    if (style.htmlOuter && missing.some((kind) => !DELIMITED.includes(kind) && kind !== 'code')) {
      const delimitedAt = stack.findIndex((entry) => DELIMITED.includes(entry.kind))
      if (delimitedAt >= 0 && (cut < 0 || delimitedAt < cut)) cut = delimitedAt
    }
    if (cut >= 0) {
      for (let at = stack.length - 1; at >= cut; at -= 1) text += stack[at].close
      stack.length = cut
    }
    const opening = FORMAT_ORDER.filter((kind) => fmt[kind] !== undefined && !stack.some((entry) => entry.kind === kind))
      .sort((a, b) => {
        if (a === 'code') return 1
        if (b === 'code') return -1
        if (style.htmlOuter && DELIMITED.includes(a) !== DELIMITED.includes(b)) return DELIMITED.includes(a) ? 1 : -1
        return (runEnd.get(b)![index] - runEnd.get(a)![index]) || FORMAT_ORDER.indexOf(a) - FORMAT_ORDER.indexOf(b)
      })
    for (const kind of opening) {
      const attr = fmt[kind]!
      const markers = markersFor(kind, attr, index, runEnd.get(kind)![index])
      text += markers.open
      stack.push({ kind, attr, close: markers.close })
    }
    starts.push(text.length)
    text += unit.text
    ends.push(text.length)
  }
  for (let at = stack.length - 1; at >= 0; at -= 1) text += stack[at].close
  return { text, starts, ends, units }
}

/** Hidden marker ranges and per-position formats of a standalone text, for verification. */
const readBack = (text: string) => {
  const state = EditorState.create({ doc: text, extensions: [standaloneLanguage()] })
  const tree = ensureSyntaxTree(state, text.length, 500)
  if (!tree) return null
  const lines: LineInfo[] = []
  for (let number = 1; number <= state.doc.lines; number += 1) lines.push(analyzeLine(state, state.doc.line(number), tree))
  return lines
}

const lineOfPosition = (lines: readonly LineInfo[], position: number) => lines.find((line) => position >= line.from && position <= line.to) ?? null

const hiddenAt = (line: LineInfo, position: number) => {
  for (const span of line.spans) {
    if (span.loose) continue
    if ((position >= span.from && position < span.openTo) || (position >= span.closeFrom && position < span.to)) return true
  }
  return false
}

const atomAt = (line: LineInfo, position: number) => line.atoms.find((atom) => atom.from === position) ?? null

/** Marker styles tried in order until the read-back matches. */
export const EDIT_STYLES: readonly MarkerStyle[] = [
  { emphasis: '*', escape: false, reuse: true },
  { emphasis: '*', escape: false, reuse: false },
  { emphasis: '_', escape: false, reuse: false },
  { emphasis: '*', escape: false, reuse: true, htmlOuter: true },
  { emphasis: '*', escape: false, reuse: false, htmlOuter: true },
  { emphasis: '*', escape: false, reuse: false, tags: true },
]

export type Rewrite = {
  /** Replaces [from, to) of the document. */
  from: number
  to: number
  insert: string
  /** Document positions (after the change) of each unit's start and end. */
  starts: number[]
  ends: number[]
  /** The units as written (spaces at the edge of a bold run lose bold, characters may be escaped). */
  units: Unit[]
}

/**
 * Replaces [regionFrom, regionTo) (inside the lines `firstLine`..`lastLine` of the old document) with
 * the units, choosing marker styles until the read-back shows exactly the intended formats and leaves
 * the rest of those lines as it was. Null when no style does.
 */
export function rewriteRegion(
  before: { text: string; from: number },
  after: { text: string; to: number },
  regionFrom: number,
  regionTo: number,
  units: Unit[],
  originals: readonly InlineSpan[],
  outside: { before: readonly LineInfo[]; after: readonly LineInfo[] },
  styles: readonly MarkerStyle[] = EDIT_STYLES,
): Rewrite | null {
  for (const style of styles) {
    const serialized = serializeUnits(units, style, originals)
    const head = before.text
    const full = `${head}${serialized.text}${after.text}`
    const lines = readBack(full)
    if (!lines) return null
    if (!matches(lines, head.length, serialized, full.length - after.text.length, outside, before.from, regionTo)) continue
    return {
      from: regionFrom,
      to: regionTo,
      insert: serialized.text,
      starts: serialized.starts.map((offset) => regionFrom + offset),
      ends: serialized.ends.map((offset) => regionFrom + offset),
      units: serialized.units,
    }
  }
  return null
}

function matches(
  lines: readonly LineInfo[],
  offset: number,
  serialized: Serialized,
  tailStart: number,
  outside: { before: readonly LineInfo[]; after: readonly LineInfo[] },
  oldStart: number,
  oldRegionTo: number,
): boolean {
  const covered = new Uint8Array(serialized.text.length)
  for (let index = 0; index < serialized.units.length; index += 1) {
    const unit = serialized.units[index]
    const start = offset + serialized.starts[index]
    for (let at = serialized.starts[index]; at < serialized.ends[index]; at += 1) covered[at] = 1
    if (unit.raw) continue
    const line = lineOfPosition(lines, start)
    if (!line || line.raw) return false
    if (unit.atom) {
      const atom = atomAt(line, start)
      if (!atom || atom.kind !== unit.atom || atom.to !== start + unit.text.length) return false
    } else if (hiddenAt(line, start)) return false
    else if (line.atoms.some((atom) => start >= atom.from && start < atom.to)) return false
    if (!sameFmt(formatsOfChar(line, start), unit.fmt)) return false
  }
  // Every character the rewrite added besides the units is a hidden marker.
  for (let at = 0; at < serialized.text.length; at += 1) {
    if (covered[at]) continue
    const position = offset + at
    const line = lineOfPosition(lines, position)
    if (!line || !hiddenAt(line, position)) return false
  }
  // The rest of the touched lines reads as before.
  const oldHead = outside.before
  const compare = (oldLine: LineInfo | undefined, oldPosition: number, newPosition: number) => {
    const newLine = lineOfPosition(lines, newPosition)
    if (!oldLine || !newLine) return false
    if (hiddenAt(oldLine, oldPosition) !== hiddenAt(newLine, newPosition)) return false
    return sameFmt(formatsOfChar(oldLine, oldPosition), formatsOfChar(newLine, newPosition))
  }
  for (let at = 0; at < offset; at += 1) {
    const oldPosition = oldStart + at
    const oldLine = oldHead.find((line) => oldPosition >= line.from && oldPosition <= line.to)
    if (oldLine && oldPosition === oldLine.to) continue
    if (!compare(oldLine, oldPosition, at)) return false
  }
  const total = lines.length ? lines[lines.length - 1].to : 0
  for (let at = tailStart; at < total; at += 1) {
    const oldPosition = oldRegionTo + (at - tailStart)
    const oldLine = outside.after.find((line) => oldPosition >= line.from && oldPosition <= line.to)
    if (oldLine && oldPosition === oldLine.to) continue
    if (!compare(oldLine, oldPosition, at)) return false
  }
  return true
}
