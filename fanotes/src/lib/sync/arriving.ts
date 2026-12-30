// Which files that the sync is still bringing leave open whose `X.famd` is (docs/FANOTE_FORMAT.md 11.3): a text note and a PDF
// have their name, here or on their way. The host keeps the list (SyncHostApi.arriving) and the app asks it before it shows or
// writes handwriting of that name.
import { extensionOfName, folderKey, nameKey } from '../../../electron/famdOwner.mjs'

const TEXT = new Set(['.md', '.markdown', '.fanote'])
const COUNTS = new Set([...TEXT, '.pdf', '.famd'])

const groupOf = (path: string) => `${folderKey(path.slice(0, path.lastIndexOf('/') + 1))}\0${nameKey(path)}`

/**
 * Of `coming` (paths the pull still has to bring or remove) those that can still change whose the handwriting is: they share their
 * name with a PDF and a text note, and a file of their kind is not here yet. A newer version or a second spelling of one that is
 * here does not, and where the PDF, a text and the handwriting are here, nothing does: what was shown stays.
 */
export const openNames = (coming: Iterable<string>, here: Iterable<string>): string[] => {
  const arriving = [...new Set(coming)].filter((path) => COUNTS.has(extensionOfName(path)))
  if (!arriving.length) return []
  const kindOf = (path: string) => { const extension = extensionOfName(path); return extension === '.pdf' ? 'pdf' : TEXT.has(extension) ? 'text' : extension === '.famd' ? 'famd' : null }
  const groups = new Map(arriving.map((path) => [groupOf(path), { all: new Set<string>(), here: new Set<string>(), files: new Set<string>() }]))
  const count = (path: string, isHere: boolean) => {
    const kind = kindOf(path)
    const group = kind && groups.get(groupOf(path))
    if (!group) return
    group.all.add(kind)
    if (isHere) { group.here.add(kind); group.files.add(extensionOfName(path)) }
  }
  for (const path of here) count(path, true)
  for (const path of arriving) count(path, false)
  return arriving.filter((path) => {
    const group = groups.get(groupOf(path))!
    return group.all.has('pdf') && group.all.has('text') && group.here.size < 3 && !group.files.has(extensionOfName(path))
  }).sort()
}
