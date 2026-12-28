import { isPdfNotePath } from '../famd'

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
  return info.outcome === 'note' || info.outcome === 'pdf' || info.outcome === 'pdf-not-here'
}
