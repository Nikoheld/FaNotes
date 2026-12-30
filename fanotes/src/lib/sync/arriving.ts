// Which files that the sync is still bringing leave open whose `X.famd` is (docs/FANOTE_FORMAT.md 11.3): a text note and a PDF
// have their name, here or on their way. The host keeps the list (SyncHostApi.arriving) and the app asks it before it shows or
// writes handwriting of that name.
import { extensionOfName, folderKey, nameKey } from '../../../electron/famdOwner.mjs'

const TEXT = new Set(['.md', '.markdown', '.fanote'])
const COUNTS = new Set([...TEXT, '.pdf', '.famd'])

const groupOf = (path: string) => `${folderKey(path.slice(0, path.lastIndexOf('/') + 1))}\0${nameKey(path)}`

/** Of `coming` (paths the pull still has to bring or remove) those that share their name with a PDF and a text note. */
export const openNames = (coming: Iterable<string>, here: Iterable<string>): string[] => {
  const arriving = [...new Set(coming)].filter((path) => COUNTS.has(extensionOfName(path)))
  if (!arriving.length) return []
  const groups = new Map(arriving.map((path) => [groupOf(path), { pdf: false, text: false }]))
  const count = (path: string) => {
    const extension = extensionOfName(path)
    if (extension !== '.pdf' && !TEXT.has(extension)) return
    const group = groups.get(groupOf(path))
    if (!group) return
    if (extension === '.pdf') group.pdf = true
    else group.text = true
  }
  for (const path of arriving) count(path)
  for (const path of here) count(path)
  return arriving.filter((path) => { const group = groups.get(groupOf(path))!; return group.pdf && group.text }).sort()
}
