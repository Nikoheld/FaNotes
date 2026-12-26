// The names of the task list and the calendar in the vault's main folder (docs/MANAGED_NOTES_MERGE.md, "The two names").
import type { VaultEntry } from '../types'

/** As in the note format (fanote-layout.cjs, KIND_LABEL). */
const LABELS: Readonly<Record<string, string>> = { pdf: 'PDF', famd: 'Handschrift', story: 'Schreibprojekt', markdown: 'Markdown' }
const fold = (name: string) => name.normalize('NFC').toLowerCase()

/**
 * The notes that stand where the list `title` is stored although they are no list (`Kalender.pdf`, a page, a writing project),
 * each with the name it gets instead: `Kalender (PDF)`, `Kalender (PDF 2)`, ...
 */
export const notesInTheWay = (tree: readonly VaultEntry[], title: string): Array<{ path: string; name: string }> => {
  const stemOf = (name: string) => fold(name.replace(/\.[^.]+$/u, ''))
  const taken = new Set(tree.map((entry) => stemOf(entry.name)))
  // Beside the list as an old file only another note's archive is in the way: it has the name the list is going to be stored under.
  const loose = tree.some((entry) => entry.kind === 'file' && !entry.archivePath && entry.name === `${title}.md`)
  const found: Array<{ path: string; name: string }> = []
  for (const entry of tree) {
    const label = entry.kind === 'file' ? LABELS[entry.extension ?? ''] : undefined
    if (!label || stemOf(entry.name) !== fold(title) || (loose && !entry.archivePath)) continue
    let number = 1
    const name = () => `${title} (${label}${number === 1 ? '' : ` ${number}`})`
    while (taken.has(fold(name()))) number += 1
    taken.add(fold(name()))
    found.push({ path: entry.relativePath, name: name() })
  }
  return found
}
