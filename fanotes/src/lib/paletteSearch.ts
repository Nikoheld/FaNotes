/** What the command palette searches in: a command with its texts in the shown language and the others (`names`). */
export type PaletteSearchable = { group: string; names: string[]; more: string }

const fold = (text: string) => text.toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/gu, '')

/** 0 is best: the name itself, its beginning, a word in it, anywhere in it; then the other texts of the command. null: no match. */
const rankOf = (item: PaletteSearchable, query: string, terms: string[]): number | null => {
  const names = item.names.map(fold)
  const haystack = `${names.join('\n')}\n${fold(item.more)}`
  if (!terms.every((term) => haystack.includes(term))) return null
  // The first name is the one on the screen: it wins over the same words in another language.
  const ranks = names.map((name, index) => (name === query ? 0 : name.startsWith(query) ? 2 : ` ${name}`.includes(` ${query}`) ? 4 : name.includes(query) ? 6 : 8) + (index ? 1 : 0))
  return Math.min(...ranks)
}

/** The commands that match, best first; the commands of a group stay together, the group with the best one leads. */
export const searchPalette = <T>(items: readonly T[], query: string, textsOf: (item: T) => PaletteSearchable): T[] => {
  const wanted = fold(query.trim()).replace(/\s+/gu, ' ')
  const terms = wanted.split(' ').filter(Boolean)
  if (!terms.length) return [...items]
  const found = items.flatMap((item, at) => {
    const texts = textsOf(item)
    const rank = rankOf(texts, wanted, terms)
    return rank === null ? [] : [{ item, at, rank, group: texts.group }]
  })
  const groups = new Map<string, { rank: number; at: number }>()
  for (const { group, rank, at } of found) {
    const best = groups.get(group)
    if (!best || rank < best.rank) groups.set(group, { rank, at: best?.at ?? at })
  }
  return found.sort((left, right) => {
    const a = groups.get(left.group)!
    const b = groups.get(right.group)!
    return a.rank - b.rank || a.at - b.at || left.rank - right.rank || left.at - right.at
  }).map(({ item }) => item)
}
