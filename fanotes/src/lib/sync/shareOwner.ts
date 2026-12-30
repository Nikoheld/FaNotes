import { isPdfNotePath } from '../famd'
import { ShareIncompleteError } from './shareSource'

/**
 * Whether the `X.famd` of a note or PDF is certainly the handwriting of another file of its name (`X.pdf` beside `X.md`): a share
 * must not take it along (docs/FANOTE_FORMAT.md 11.3 and 11.6). While nobody can say whose it is, it goes along as ever: the
 * note shows it too. With `operation` the copy of a doubtful file is kept first, as before any other change. Throws when it cannot be looked up now: then nothing is sent, instead of somebody else's handwriting.
 */
export const inkIsOfAnother = async (path: string, operation?: 'share'): Promise<boolean> => {
  if (!/\.(?:md|markdown)$/iu.test(path) && !isPdfNotePath(path)) return false
  const info = await window.fanotes?.famdOwner?.(path, operation)
  if (!info || info.withFamd) return false
  if (info.outcome === 'unreadable') throw new Error('A file with the name of the note cannot be read now.')
  if (info.outcome === 'damaged') throw new Error('The handwriting of this name cannot be read here.')
  // Named here, like the damaged one: without this the note or PDF would go out without its handwriting, and nobody would say so.
  if (info.outcome === 'newer') throw new Error('The handwriting of this name is from a later version of the app.')
  if (info.outcome === 'contradiction') throw new Error('Nobody can say whose handwriting this is.')
  return info.outcome === 'note' || info.outcome === 'pdf' || info.outcome === 'pdf-not-here'
}

/**
 * Reads what a share takes of a note between two questions: an archive or the `X.famd` can come, go or change meanwhile, and then the
 * handwriting that was read is perhaps another file's. Another answer: nothing is sent this time.
 */
export const readOwnInk = async <T>(path: string, read: (foreign: boolean) => Promise<T>): Promise<T> => {
  const foreign = await inkIsOfAnother(path)
  const value = await read(foreign)
  if (await inkIsOfAnother(path) !== foreign) throw new ShareIncompleteError('unreadable')
  return value
}
