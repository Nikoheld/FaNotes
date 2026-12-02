import { maskMarkdownCode } from './markdownCode'

const TAG_MARKER = /<!--\s*fanotes-tags:\s*([^\n]*?)\s*-->/iu
const HASHTAG = /(?:^|[\s([{'"])#([\p{L}\p{N}_-]{1,40})/gu

export const normalizeTag = (value: string) => value
  .trim()
  .replace(/^#/u, '')
  .replace(/\s+/gu, '-')
  .slice(0, 40)
  .toLocaleLowerCase('de-CH')

export const parseDeclaredTags = (content: string): string[] => {
  const match = TAG_MARKER.exec(content)
  if (!match) return []
  return uniqueTags(match[1].split(/[,;]+/u))
}

// Looser than HASHTAG on purpose (masking code can put a space before a '#'): one native scan tells whether
// masking code and collecting tags can find anything at all.
const HASHTAG_PROBE = /#[\p{L}\p{N}_-]/u

export const parseHashtags = (content: string): string[] => {
  // Most large notes have no '#word' at all (headings are '# ' or '## '); skip masking and splitting them.
  if (!HASHTAG_PROBE.test(content)) return []
  const body = maskMarkdownCode(content).replace(TAG_MARKER, '')
  return uniqueTags([...body.matchAll(HASHTAG)].map((match) => match[1]))
}

// The block that marks a note FaNotes writes itself (Hausaufgaben.md, Kalender.md, and copies of them). Its
// JSON holds colours ("#c4554d") and entry texts, which are not the owner's tags.
const SYSTEM_NOTE_MARKER = /^<!-- fanotes-(?:homework|calendar)-v1\b/mu

export const isSystemNote = (content: string): boolean => SYSTEM_NOTE_MARKER.test(content)

export const parseNoteTags = (content: string): string[] => (isSystemNote(content) ? [] : uniqueTags([
  ...parseDeclaredTags(content),
  ...parseHashtags(content),
]))

export const applyNoteTags = (content: string, tags: string[]): string => {
  const next = uniqueTags(tags)
  const marker = next.length ? `<!-- fanotes-tags: ${next.join(', ')} -->\n` : ''
  if (TAG_MARKER.test(content)) {
    const replaced = content.replace(TAG_MARKER, next.length ? `<!-- fanotes-tags: ${next.join(', ')} -->` : '')
    return replaced.replace(/^\n+/u, '')
  }
  return marker ? `${marker}${content.replace(/^\uFEFF/u, '')}` : content
}

export const collectVaultTags = (notes: Array<{ content: string }>): string[] => uniqueTags(
  notes.flatMap((note) => parseNoteTags(note.content)),
)

/** `#tag` (a single hashtag, nothing else) typed in the sidebar search: the normalized tag, else null. */
export const tagFromSearchQuery = (query: string): string | null => {
  const match = /^#([\p{L}\p{N}_-]{1,40})$/u.exec(query.trim())
  return match ? normalizeTag(match[1]) : null
}

export const filterTreeByTag = <T extends { kind: 'file' | 'folder'; relativePath: string; children?: T[] }>(
  entries: T[],
  tag: string | null,
  index: Map<string, string[]>,
): T[] => {
  if (!tag) return entries
  const wanted = normalizeTag(tag)
  const keep = (entry: T): T | null => {
    if (entry.kind === 'file') {
      return (index.get(entry.relativePath) ?? []).includes(wanted) ? entry : null
    }
    const children = (entry.children ?? []).map(keep).filter((item): item is T => Boolean(item))
    return children.length ? { ...entry, children } : null
  }
  return entries.map(keep).filter((item): item is T => Boolean(item))
}

const uniqueTags = (values: string[]) => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const tag = normalizeTag(raw)
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag)
  }
  return result
}
