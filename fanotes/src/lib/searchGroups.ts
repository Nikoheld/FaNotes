import type { SearchHit } from '../types'

/** Places shown of one note before the rest of them fold away. */
export const HITS_PER_NOTE = 5

export type SearchRow = { kind: 'hit'; hit: SearchHit } | { kind: 'more'; path: string; title: string; hidden: number }

/** The result list: of a note with many places only the first ones, then a row that shows the others. Order stays. */
export const searchRows = (hits: SearchHit[], opened: ReadonlySet<string>, perNote = HITS_PER_NOTE): SearchRow[] => {
  const total = new Map<string, number>()
  for (const hit of hits) total.set(hit.relativePath, (total.get(hit.relativePath) ?? 0) + 1)
  const seen = new Map<string, number>()
  const rows: SearchRow[] = []
  for (const hit of hits) {
    const count = (seen.get(hit.relativePath) ?? 0) + 1
    seen.set(hit.relativePath, count)
    const all = total.get(hit.relativePath)!
    // One place too many is shown rather than hidden behind a row of the same height.
    if (count <= perNote || all <= perNote + 1 || opened.has(hit.relativePath)) rows.push({ kind: 'hit', hit })
    else if (count === perNote + 1) rows.push({ kind: 'more', path: hit.relativePath, title: hit.title, hidden: all - perNote })
  }
  return rows
}
