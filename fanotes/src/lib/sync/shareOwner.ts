import { isPdfNotePath } from '../famd'
import { ShareIncompleteError } from './shareSource'

/**
 * Whether the share must leave the companion behind (docs/FANOTE_FORMAT.md 11.3 and 11.6).
 * The host derives withFamd from this file's share row. An unclear companion follows the note alone.
 * No competing file means no ownership question. A refused share must still stop the upload.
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
  return true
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
