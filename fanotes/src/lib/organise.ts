// Pure helpers of the organisation QoL round: move-to targets, Inbox capture text, tag counts.
export type FolderLike = { kind: 'file' | 'folder'; relativePath: string; children?: FolderLike[] }

export type MoveTarget = { path: string; name: string; parent: string; depth: number; current: boolean }

const norm = (value: string) => value.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
const parentOf = (path: string) => { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i) }

/**
 * Folders a set of entries may be moved into. Never the entry itself or one of its sub-folders (a folder cannot move
 * into itself); a folder the entries already live in stays listed but is flagged `current` so the dialog can grey it.
 * The vault root is the empty path.
 */
export function moveTargets(entries: readonly FolderLike[], sources: readonly string[]): MoveTarget[] {
  const src = sources.map(norm).filter(Boolean)
  const parents = new Set(src.map(parentOf))
  const out: MoveTarget[] = []
  const blocked = (path: string) => src.some((source) => path === source || path.startsWith(`${source}/`))
  const visit = (items: readonly FolderLike[] | undefined) => {
    for (const entry of items ?? []) {
      if (entry.kind !== 'folder') continue
      const path = norm(entry.relativePath)
      if (!path || blocked(path)) continue
      out.push({ path, name: path.slice(path.lastIndexOf('/') + 1), parent: parentOf(path), depth: path.split('/').length - 1, current: parents.size === 1 && parents.has(path) })
      visit(entry.children)
    }
  }
  visit(entries)
  const root: MoveTarget = { path: '', name: '', parent: '', depth: -1, current: parents.size === 1 && parents.has('') }
  return [root, ...out]
}

/** Filters targets by every whitespace-separated word of the query (case-insensitive, in the full path); name matches first. */
export function filterMoveTargets(targets: readonly MoveTarget[], query: string): MoveTarget[] {
  const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  if (!words.length) return [...targets]
  const scored: Array<{ target: MoveTarget; score: number }> = []
  for (const target of targets) {
    if (!target.path) continue
    const hay = target.path.toLocaleLowerCase()
    if (!words.every((word) => hay.includes(word))) continue
    const name = target.name.toLocaleLowerCase()
    scored.push({ target, score: words.every((word) => name.startsWith(word)) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2 })
  }
  return scored.sort((a, b) => a.score - b.score || a.target.path.localeCompare(b.target.path, 'de')).map((item) => item.target)
}

/** One captured thought as a Markdown list line with the time; multi-line input stays one item (indented continuation). */
export function formatCaptureEntry(text: string, when: Date): string | null {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n').map((line) => line.trimEnd())
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  if (!lines.length) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${pad(when.getDate())}.${pad(when.getMonth() + 1)}. ${pad(when.getHours())}:${pad(when.getMinutes())}`
  const [first, ...rest] = lines
  return [`- [ ] ${first.trim()} _(${stamp})_`, ...rest.filter((line) => line.trim()).map((line) => `  ${line.trim()}`)].join('\n')
}

/** Appends an entry to a note body: exactly one blank-free line break, file ends with a newline. */
export function appendCapture(content: string, entry: string, heading: string): string {
  const body = content.replace(/\s+$/u, '')
  if (!body) return `# ${heading}\n\n${entry}\n`
  return `${body}\n${entry}\n`
}

/** Tags by number of notes (most used first), ties alphabetical. */
export function tagCounts(index: Readonly<Record<string, readonly string[]>>): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>()
  for (const tags of Object.values(index)) for (const tag of new Set(tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'de'))
}
