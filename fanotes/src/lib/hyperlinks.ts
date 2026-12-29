import { originalPath } from '../../electron/windowsNames.mjs'
/**
 * Hyperlinks in notes: web addresses and links to other notes, optionally to
 * one page of a PDF note (`[[Skript.pdf#page=12]]`, `[[Skript#S. 12|Text]]`,
 * `[Text](Mathe/Skript.pdf#page=12)`) or to a heading (`[[Algebra#Gruppen]]`).
 * Pure helpers without DOM or vault access.
 */

export type Hyperlink =
  | { kind: 'external'; url: string }
  /** `target` is empty for a link inside the open note (`#page=3`, `#Heading`). */
  | { kind: 'note'; target: string; anchor: string }

export type HyperlinkAt = { href: string; from: number; to: number }

type LinkEntry = { relativePath: string; kind: 'file' | 'folder'; children?: LinkEntry[]; archivePath?: string; formerPaths?: string[] }
/** A name a link can mean, and the file it opens. */
type LinkName = { name: string; path: string }

const LINKABLE_FILE = /\.(md|markdown|pdf|docx?|rtf|odt|pptx?|odp|xlsx?|ods|story)$/iu
const LINKABLE_FILE_OR_PAGE = /\.(md|markdown|famd|pdf|docx?|rtf|odt|pptx?|odp|xlsx?|ods|story)$/iu
const TEXT_OR_PAGE = /\.(md|markdown|famd)$/iu
const ANY_NOTE = /\.(md|markdown|famd|pdf)$/iu
const NOTE_EXTENSION = /\.(md|markdown|famd|pdf|fanote)$/iu
const MAX_HREF = 2048
const MAX_PAGE = 100_000

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const slashPath = (value: string) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase('de-DE')

/** What a link points at; null for anything that must not be opened (`file:`, `javascript:` …). */
export const parseHyperlink = (href: string | null | undefined): Hyperlink | null => {
  if (typeof href !== 'string') return null
  let value = href.trim()
  if (value.startsWith('<') && value.endsWith('>')) value = value.slice(1, -1).trim()
  if (!value || value.length > MAX_HREF || value.startsWith('//')) return null
  if (/^www\.[^\s/]+\.[^\s]+$/iu.test(value)) value = `https://${value}`
  const scheme = /^([a-z][a-z\d+.-]+):/iu.exec(value)?.[1]?.toLowerCase()
  // A colon in a note title (`Kapitel: 3`) is not a scheme; every real one has no space after it.
  if (scheme && !/^[a-z][a-z\d+.-]+:\s/iu.test(value)) {
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null
    try {
      return { kind: 'external', url: new URL(value).href }
    } catch {
      return null
    }
  }
  const hash = value.indexOf('#')
  const target = slashPath(decode(hash < 0 ? value : value.slice(0, hash)).trim())
  const anchor = decode(hash < 0 ? '' : value.slice(hash + 1)).trim()
  if ((!target && !anchor) || target.includes('\0')) return null
  return { kind: 'note', target, anchor }
}

/**
 * The page an anchor names: `page=12` (as in PDF addresses, further parameters
 * allowed), `12`, `Seite 12`, `S. 12`, `p. 12`. Null for a heading.
 */
export const pageFromAnchor = (anchor: string): number | null => {
  const match = /^(?:(?:page|seite)\s*[=:]?\s*|(?:s|p|pg)(?:\.\s*|\s*=\s*|\s+))?(\d{1,6})(?:&.*)?$/iu.exec(anchor.trim())
  const page = match ? Number(match[1]) : 0
  return page >= 1 && page <= MAX_PAGE ? page : null
}

const filesOf = (entries: readonly LinkEntry[], into: LinkEntry[] = []) => {
  for (const entry of entries) {
    if (entry.kind === 'folder') filesOf(entry.children ?? [], into)
    else into.push(entry)
  }
  return into
}

/**
 * The names links can mean. A note that got a numbered name in the conversion also has its old one: with an ending the
 * link means that old file, before a converted note that has the name now; without one it is a title, and the note that
 * has the title now comes first.
 */
const linkNames = (tree: readonly LinkEntry[], linkable: RegExp, namesFile: boolean): LinkName[] => {
  const files = filesOf(tree)
  const former = files.flatMap((entry) => (entry.formerPaths ?? []).map((name) => ({ name, path: entry.relativePath }))).filter(({ name }) => linkable.test(name))
  const taken = new Set(namesFile ? former.map(({ name }) => fold(name)) : [])
  return [
    ...files.filter((entry) => linkable.test(entry.relativePath) && !(entry.archivePath && taken.has(fold(entry.relativePath)))).map((entry) => ({ name: originalPath(entry.relativePath), path: entry.relativePath })),
    ...former,
  ]
}

/** `base/../x` resolved inside the vault; null when it would leave it. */
const joinInVault = (base: string, relative: string): string | null => {
  const parts = base.split('/').filter(Boolean)
  for (const part of relative.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

/**
 * The vault file a note link means. In order: the path from the vault root, the
 * path from the linking note's folder, then (without a folder in the link) the
 * file name anywhere, the linking note's folder first. The extension may be left
 * out; a link with a page then prefers the PDF over a text note of the same name.
 * Only when that finds nothing, handwriting pages (`.famd`) count too, and then the
 * name without its note ending: `[[Algebra.fanote]]`, or `.md` for what is a page now. A `.pdf` link never means a text
 * or a page there, and a link to one of those never a PDF: that would be another note.
 * So a link that already opened a file never changes its meaning.
 */
export const resolveNoteLinkPath = (
  target: string,
  anchor: string,
  sourcePath: string,
  tree: readonly LinkEntry[],
): string | null => {
  const ending = NOTE_EXTENSION.exec(target.trim())?.[1].toLowerCase()
  const name = ending ? target.trim().slice(0, -ending.length - 1) : ''
  return findLinkedFile(target, anchor, sourcePath, tree, LINKABLE_FILE)
    ?? findLinkedFile(target, anchor, sourcePath, tree, LINKABLE_FILE_OR_PAGE)
    ?? (name && ending !== 'pdf' ? findLinkedFile(name, anchor, sourcePath, tree, ending === 'fanote' ? ANY_NOTE : TEXT_OR_PAGE) : null)
}

const findLinkedFile = (target: string, anchor: string, sourcePath: string, tree: readonly LinkEntry[], linkable: RegExp): string | null => {
  const wanted = slashPath(target.trim())
  if (!wanted) return sourcePath || null
  const hasExtension = linkable.test(wanted)
  const files = linkNames(tree, linkable, hasExtension)
  const exact = new Map<string, string>()
  const folded = new Map<string, string>()
  for (const { name, path } of files) {
    if (!exact.has(name)) exact.set(name, path)
    if (!folded.has(fold(name))) folded.set(fold(name), path)
  }
  const order = pageFromAnchor(anchor) === null ? ['.md', '.markdown', '.famd', '.pdf'] : ['.pdf', '.md', '.markdown', '.famd']
  const names = hasExtension ? [wanted] : [...order, '.story'].filter((extension) => linkable.test(extension)).map((extension) => `${wanted}${extension}`)
  const parent = originalPath(sourcePath).split('/').slice(0, -1).join('/')
  const relative = wanted.startsWith('.')
  for (const base of relative ? [parent] : ['', parent]) {
    for (const name of names) {
      const joined = joinInVault(base, name)
      if (joined === null) continue
      const found = exact.get(joined) ?? folded.get(fold(joined))
      if (found) return found
    }
  }
  if (wanted.includes('/')) return null
  const depth = (path: string) => path.split('/').length
  for (const name of names) {
    const matches = files
      .filter((file) => fold(file.name.split('/').pop() ?? '') === fold(name))
      .sort((left, right) => depth(left.name) - depth(right.name) || left.name.localeCompare(right.name, 'de'))
    if (matches.length) return (matches.find((file) => file.name.startsWith(`${parent}/`)) ?? matches[0]).path
  }
  return null
}

const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/u

const headingKey = (value: string) => fold(value).replace(/[^\p{L}\p{N}]+/gu, '')

/** 1-based line of the heading an anchor names; headings inside code fences do not count. */
export const headingLineForAnchor = (markdown: string, anchor: string): number | null => {
  const wanted = headingKey(anchor.replace(/^user-content-/u, ''))
  if (!wanted) return null
  let fence = ''
  const lines = markdown.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const marker = /^\s*(```+|~~~+)/u.exec(lines[index])?.[1]
    if (marker) {
      if (!fence) fence = marker[0]
      else if (marker[0] === fence) fence = ''
      continue
    }
    if (fence) continue
    const heading = HEADING.exec(lines[index])?.[1]
    if (heading && headingKey(heading) === wanted) return index + 1
  }
  return null
}

const encodeHrefPart = (value: string) => encodeURIComponent(value)
  .replace(/[()'*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

/** A Markdown link destination for a `[[target#anchor]]` body: survives spaces, colons and brackets. */
export const wikiLinkHref = (body: string) => {
  const hash = body.indexOf('#')
  const target = (hash < 0 ? body : body.slice(0, hash)).trim()
  const anchor = hash < 0 ? '' : body.slice(hash + 1).trim()
  const path = target.split('/').map(encodeHrefPart).join('/')
  return `${path}${hash < 0 ? '' : `#${encodeHrefPart(anchor)}`}`
}

export const WIKI_LINK_PATTERN = /\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/gu

/** What a wiki link shows without its own label. */
export const wikiLinkLabel = (target: string, label?: string) => label?.trim() || target.trim()

const BARE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"'`|]+/giu

/** A bare address without the punctuation that ends the sentence around it. */
export const trimBareUrl = (url: string) => {
  let value = url.replace(/[.,;:!?*_~\]}]+$/u, '')
  while (value.endsWith(')') && value.split('(').length < value.split(')').length) {
    value = value.slice(0, -1).replace(/[.,;:!?*_~\]}]+$/u, '')
  }
  return value
}

/** Bare web addresses of one line with their offsets. */
export const bareUrlsIn = (text: string): HyperlinkAt[] => (
  [...text.matchAll(BARE_URL)].flatMap((match) => {
    const href = trimBareUrl(match[0])
    return /^(?:https?:\/\/|www\.)./iu.test(href) ? [{ href, from: match.index, to: match.index + href.length }] : []
  })
)

// The destination may hold one level of brackets, as many web addresses do.
export const MARKDOWN_LINK = /(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\(\s*(<[^<>\n]*>|(?:[^()\s]|\([^()\s]*\))*(?:\s+(?:[^()\s"']|\([^()\s]*\))+)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/gu

/** The link of one source line that covers `offset`, in any of the four notations; null elsewhere and in inline code. */
export const hyperlinkAt = (line: string, offset: number): HyperlinkAt | null => {
  const covers = (from: number, to: number) => offset >= from && offset < to
  for (const match of line.matchAll(/(`+)[^`\n]+?\1/gu)) {
    if (covers(match.index, match.index + match[0].length)) return null
  }
  for (const match of line.matchAll(WIKI_LINK_PATTERN)) {
    const to = match.index + match[0].length
    if (covers(match.index, to)) return { href: wikiLinkHref(match[1]), from: match.index, to }
  }
  for (const match of line.matchAll(MARKDOWN_LINK)) {
    const to = match.index + match[0].length
    if (covers(match.index, to)) return match[1] ? null : { href: match[3], from: match.index, to }
  }
  return bareUrlsIn(line).find((url) => covers(url.from, url.to)) ?? null
}

/**
 * The link "copy link to this page" writes. The full vault path keeps it
 * unambiguous; characters a wiki link cannot hold switch to a Markdown link.
 */
export const pdfPageLinkMarkdown = (path: string, page: number, pageWord = 'S.') => {
  const relativePath = originalPath(path)
  const title = (relativePath.split('/').pop() ?? relativePath).replace(NOTE_EXTENSION, '')
  const label = `${title.replace(/[[\]|]/gu, ' ').replace(/\s+/gu, ' ').trim() || 'PDF'}, ${pageWord} ${page}`
  if (!/[[\]|#]/u.test(relativePath)) return `[[${relativePath}#page=${page}|${label}]]`
  const destination = relativePath.split('/').map(encodeHrefPart).join('/')
  return `[${label}](${destination}#page=${page})`
}
