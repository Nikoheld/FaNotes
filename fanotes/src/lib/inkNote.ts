import type { DrawingSavePayload } from '../components/DrawingBoard'

/**
 * The version of its note a page of handwriting comes from (`inkBase`), also when the note had no handwriting yet. The main
 * process gives the names and says whether a note is still the one a page was made on (electron/ink-identity.cjs).
 */
type Named = Promise<string | null>
const readWithoutInk = new Map<string, Named>()
const bareBases = new Map<string, { named: Named; unread?: boolean }>()
const bareNames = new Map<string, string>()
/** Strokes that are kept beside their page (`keepApart`) are of the same note. */
const pageOf = (key: string | undefined) => key?.replace(/\+$/u, '') ?? ''

/** This note was just read and has no handwriting. Nobody waits for the answer: the note opens as fast as before. */
export const noteWithoutInk = (path: string) => {
  if (!window.fanotes?.readBareInk) return
  readWithoutInk.delete(path)
  readWithoutInk.set(path, window.fanotes.readBareInk(path).catch(() => null))
  if (readWithoutInk.size > 50) readWithoutInk.delete(readWithoutInk.keys().next().value as string)
}
/** This one has some. */
export const noteHasInk = (path: string) => { readWithoutInk.delete(path) }
/** The page `key` begins on that note, without handwriting. `unread`: its handwriting is still on the way, or cannot be read. */
export const beginWithoutInk = (key: string, path: string | undefined, unread = false) => {
  const known = bareBases.get(key)
  if (path === undefined || (known && (unread || !known.unread))) return
  const named = unread ? window.fanotes?.readBareInk?.(path, true).catch(() => null) : readWithoutInk.get(path)
  if (!named) return
  const base = { named, unread }
  bareBases.set(key, base)
  void named.then((name) => { if (name && bareBases.get(key) === base) bareNames.set(key, name) })
  if (bareNames.size > 200) bareNames.delete(bareNames.keys().next().value as string)
  if (bareBases.size > 200) bareBases.delete(bareBases.keys().next().value as string)
}

const NAME_WAIT_MS = 2_000
export const inkBaseOf = async (page: Pick<DrawingSavePayload, 'inkBase' | 'pageKey'>): Promise<string | undefined> => {
  const named = page.inkBase ? undefined : bareBases.get(pageOf(page.pageKey))?.named
  if (!named) return page.inkBase
  return await Promise.race([named, new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), NAME_WAIT_MS) })]) || page.inkBase
}

/** The same without waiting: as far as it is known by now. */
export const inkBaseNow = (page: Pick<DrawingSavePayload, 'inkBase' | 'pageKey'>): string | undefined => page.inkBase || bareNames.get(pageOf(page.pageKey)) || page.inkBase

const madeAt = (json: string) => /"createdAt":"([^"]*)"/u.exec(json)?.[1]
/** Whether the note at `path` is the one this page was made on. */
export const judgeInkNote = async (path: string, page: DrawingSavePayload): Promise<'same' | 'other' | 'unsure'> => {
  try {
    if (window.fanotes.readInkJudgement) return await window.fanotes.readInkJudgement(path, await inkBaseOf(page) ?? '')
    // The web app has its notes in memory and no names for them: two pages with marks of their own, begun at two times.
    const stored = await window.fanotes.readFamdInk(path)
    return stored?.id && page.id && stored.id !== page.id && madeAt(stored.drawingJson) !== madeAt(page.drawingJson) ? 'other' : 'same'
  } catch { return 'unsure' }
}
