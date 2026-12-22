// How a note link was resolved before handwriting pages (`.famd`) and `.fanote` names counted. Reference for
// check-hyperlinks.mjs: every link that opened a file then must open the same file now. Do not improve it.
type LinkEntry = { relativePath: string; kind: 'file' | 'folder'; children?: LinkEntry[] }

const LINKABLE_FILE = /\.(md|markdown|pdf|docx?|rtf|odt|pptx?|odp|xlsx?|ods|story)$/iu
const MAX_PAGE = 100_000

const slashPath = (value: string) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
const fold = (value: string) => value.normalize('NFC').toLocaleLowerCase('de-DE')

const pageFromAnchor = (anchor: string): number | null => {
  const match = /^(?:(?:page|seite)\s*[=:]?\s*|(?:s|p|pg)(?:\.\s*|\s*=\s*|\s+))?(\d{1,6})(?:&.*)?$/iu.exec(anchor.trim())
  const page = match ? Number(match[1]) : 0
  return page >= 1 && page <= MAX_PAGE ? page : null
}

const linkableFiles = (entries: readonly LinkEntry[], into: string[] = []) => {
  for (const entry of entries) {
    if (entry.kind === 'folder') linkableFiles(entry.children ?? [], into)
    else if (LINKABLE_FILE.test(entry.relativePath)) into.push(entry.relativePath)
  }
  return into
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
 */
export const resolveNoteLinkPath = (
  target: string,
  anchor: string,
  sourcePath: string,
  tree: readonly LinkEntry[],
): string | null => {
  const wanted = slashPath(target.trim())
  if (!wanted) return sourcePath || null
  const files = linkableFiles(tree)
  const folded = new Map<string, string>()
  for (const path of files) if (!folded.has(fold(path))) folded.set(fold(path), path)
  const hasExtension = LINKABLE_FILE.test(wanted)
  const order = pageFromAnchor(anchor) === null ? ['.md', '.markdown', '.pdf'] : ['.pdf', '.md', '.markdown']
  const names = hasExtension ? [wanted] : [...order.map((extension) => `${wanted}${extension}`), `${wanted}.story`]
  const parent = sourcePath.split('/').slice(0, -1).join('/')
  const relative = wanted.startsWith('.')
  for (const base of relative ? [parent] : ['', parent]) {
    for (const name of names) {
      const joined = joinInVault(base, name)
      if (joined === null) continue
      const found = files.includes(joined) ? joined : folded.get(fold(joined))
      if (found) return found
    }
  }
  if (wanted.includes('/')) return null
  const depth = (path: string) => path.split('/').length
  for (const name of names) {
    const matches = files
      .filter((path) => fold(path.split('/').pop() ?? '') === fold(name))
      .sort((left, right) => depth(left) - depth(right) || left.localeCompare(right, 'de'))
    if (matches.length) return matches.find((path) => path.startsWith(`${parent}/`)) ?? matches[0]
  }
  return null
}
