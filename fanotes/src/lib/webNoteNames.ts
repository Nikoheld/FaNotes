// Naming rules of the web vault that mirror the desktop companion rules (electron/note-companions.cjs):
// a `.famd` belongs to the prose note (`.md`/`.markdown`) or PDF with the same folder and stem.
import { noteStem } from './famd'

const lowerKey = (value: string) => value.normalize('NFC').toLocaleLowerCase('de-DE')

/** The `.famd` that belongs to a prose note or PDF; empty for every other path. */
export const companionFamdPath = (path: string) => (/\.(md|markdown|pdf)$/iu.test(path) ? `${noteStem(path)}.famd` : '')

/**
 * The file name a rename produces. A prose note keeps its own extension unless the new name carries `.md` or
 * `.markdown`; any other file always keeps its extension.
 */
export const renamedFileName = (currentName: string, requested: string, fallbackStem: string, clean: (raw: string, fallback: string) => string) => {
  const currentExtension = /\.[^.]+$/u.exec(currentName)?.[0] ?? '.md'
  const prose = /^\.(md|markdown)$/iu.test(currentExtension)
  const typed = prose ? /\.(md|markdown)$/iu.exec(requested)?.[0] : requested.toLocaleLowerCase('en-US').endsWith(currentExtension.toLocaleLowerCase('en-US')) ? currentExtension : undefined
  const extension = typed ?? currentExtension
  const base = typed ? requested.slice(0, requested.length - typed.length) : requested
  return `${clean(base, fallbackStem)}${extension}`
}

/** `.famd` files that are the companion of a prose note or PDF in the same folder (they are not listed on their own). */
export const hiddenCompanionFamds = (famdPaths: Iterable<string>, ownerPaths: Iterable<string>) => {
  const owners = new Set<string>()
  for (const path of ownerPaths) owners.add(lowerKey(noteStem(path)))
  const hidden = new Set<string>()
  for (const path of famdPaths) if (owners.has(lowerKey(noteStem(path)))) hidden.add(path)
  return hidden
}
