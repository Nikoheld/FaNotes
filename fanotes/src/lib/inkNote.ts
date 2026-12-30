import { stripFamdPayload } from './famd'
import { noteTextFingerprint } from './externalTabs.mjs'
import { AnotherNoteError, isUnreadNote, isUnsureNote } from './unsavedInk'
import type { DrawingSavePayload } from '../components/DrawingBoard'

/**
 * The version of its note a page of handwriting comes from (`inkBase`), also when the note had no handwriting yet. The main
 * process gives the names and says whether a note is still the one a page was made on (electron/ink-identity.cjs).
 */
type Named = Promise<string | null>
const readWithoutInk = new Map<string, Named>()
const bareBases = new Map<string, { named: Named; unread?: boolean }>()
const bareNames = new Map<string, string>()
/** Strokes that are kept beside their page (`+`, `*`, see `keepApart`) are of the same note. */
const pageOf = (key: string | undefined) => key?.replace(/[+*]$/u, '') ?? ''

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
  const ask = window.fanotes?.readBareInk
  if (!ask) return
  // Its first handwriting can just have arrived: this page does not know it.
  const named = (unread ? ask(path, true) : (readWithoutInk.get(path) ?? ask(path)).then((name) => name ?? ask(path, true))).catch(() => null)
  const base = { named, unread }
  bareBases.set(key, base)
  void named.then((name) => { if (name && bareBases.get(key) === base) bareNames.set(key, name) })
  if (bareNames.size > 200) bareNames.delete(bareNames.keys().next().value as string)
  if (bareBases.size > 200) bareBases.delete(bareBases.keys().next().value as string)
}

/** The app is just being told what the tabs show now (`noteTextShown`). */
const telling = new Set<Promise<unknown>>()
/**
 * The open tab shows the text its file has now, whoever wrote it: its pages are on that version from here on. `boards`: the open
 * boards of this note, null for one with strokes that are not saved: those go along only when the text is an edit of what it was.
 * `content` null: a PDF. It may still be the old one that is seen, so every page of it goes along only like that.
 */
export const noteTextShown = (path: string, content: string | null, boards: Array<Pick<DrawingSavePayload, 'inkBase' | 'pageKey'> | null | undefined>) => {
  if (!window.fanotes?.inkNoteTaken) return
  const shown = content === null ? null : noteTextFingerprint(stripFamdPayload(content))
  // The name of a note without handwriting is that of all its boards since it was read, also of one with strokes and of one that is
  // gone. So the next board gets a new name, and while a board has strokes that name is not said to be on this version.
  const drawnOn = boards.includes(null)
  if (content !== null && readWithoutInk.has(path)) noteWithoutInk(path)
  const told = (async () => {
    const names = content === null ? [] : boards.map((board) => (board && (board.inkBase || !drawnOn) ? inkBaseNow(board) : null))
    await window.fanotes.inkNoteTaken!(path, shown, names.filter((name): name is string => Boolean(name)))
  })().catch(() => undefined).finally(() => { telling.delete(told) })
  telling.add(told)
}

const NAME_WAIT_MS = 2_000
export const inkBaseOf = async (page: Pick<DrawingSavePayload, 'inkBase' | 'pageKey'>): Promise<string | undefined> => {
  if (telling.size) await Promise.race([Promise.all(telling), new Promise((resolve) => { window.setTimeout(resolve, NAME_WAIT_MS) })])
  const named = page.inkBase ? undefined : bareBases.get(pageOf(page.pageKey))?.named
  if (!named) return page.inkBase
  // Without a name the page waits: '' says that nobody can tell yet which note it was made on.
  return await Promise.race([named, new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), NAME_WAIT_MS) })]) || page.inkBase || ''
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

const ASK_AGAIN_MS = [400, 1_200]
/**
 * A save that goes only into the note its strokes were made on. For a board that is open, a no may be for a moment: another
 * program has just written the note, or something is not read yet. Then the window takes in what is there (`settle`), and it is
 * asked again. When nobody can say it even then, the page counts as another note's: kept, and not written into this one.
 */
export const sureOfNote = async <Result>(late: boolean | undefined, settle: () => Promise<unknown>, save: () => Promise<Result>): Promise<Result> => {
  for (let turn = 0; ; turn += 1) {
    try { return await save() } catch (error) {
      if (late || !(isUnsureNote(error) || isUnreadNote(error))) throw error
      if (turn === ASK_AGAIN_MS.length) throw isUnsureNote(error) ? new AnotherNoteError('Unter diesem Namen liegt jetzt eine andere Notiz.', 'unclear') : error
      const pause = new Promise((resolve) => { window.setTimeout(resolve, ASK_AGAIN_MS[turn]) })
      // Never longer: taking it in can itself wait for this save.
      await Promise.race([settle().catch(() => undefined), pause])
      await pause
    }
  }
}
