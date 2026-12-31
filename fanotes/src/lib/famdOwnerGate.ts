// A PDF and a note of one name: whose the handwriting is says electron/famdOwner.mjs, and main refuses what may not be written.
// Here the first stroke, box or mark that may not be written is not even started, with one sentence and the button that helps
// (docs/FANOTE_FORMAT.md 11.6).
import { uiFormat, uiText } from '../i18n'
import type { FamdOwnerInfo } from '../types'

const known = new Map<string, FamdOwnerInfo | null>()
const running = new Map<string, Promise<void>>()
const MOST_KEPT = 200

export type FamdRefusal = { text: string; pdfPath: string | null }
let present: ((refusal: FamdRefusal) => void) | null = null
/** The window that shows the sentence and the button. */
export const onFamdRefusal = (show: (refusal: FamdRefusal) => void) => {
  present = show
  return () => { if (present === show) present = null }
}

/** The window's pages: whether this one is on the screen, and how its handwriting gets there when it was not shown until now. */
type FamdPages = { open: (path: string) => boolean; bring: (path: string) => Promise<unknown> }
let pages: FamdPages | null = null
export const onFamdSettled = (these: FamdPages) => {
  pages = these
  return () => { if (pages === these) pages = null }
}
const ASK_AGAIN_MS = 1_500
const ASK_AGAIN_MOST_MS = 15_000
const asking = new Map<string, number>()
/** Nothing tells the window that a sync ended without that file, so it asks, as long as the page is on the screen. */
const askAgain = (path: string, wait: number) => {
  if (asking.has(path)) return
  asking.set(path, window.setTimeout(() => {
    asking.delete(path)
    if (pages?.open(path)) void refreshFamdOwner(path, Math.min(wait * 1.5, ASK_AGAIN_MOST_MS))
  }, wait))
}

/** The page is opened now: what was known of it was about a page that is gone, and this one may show no handwriting. */
export function famdPageOpened(path: string | null | undefined): Promise<void> {
  if (path) known.delete(path)
  return refreshFamdOwner(path)
}

/** Asks again. An answer that does not come leaves the last one: main still refuses what must not be written. */
export function refreshFamdOwner(path: string | null | undefined, wait = ASK_AGAIN_MS): Promise<void> {
  const ask = window.fanotes?.famdOwner
  if (!path || !ask) return Promise.resolve()
  const already = running.get(path)
  if (already) return already
  const run = (async () => {
    try {
      const info = await ask(path)
      if (info?.waits) askAgain(path, wait)
      // The page was open for writing before the sync brought something of its name: writing goes on. Main writes nothing until that file is
      // here, the board keeps the strokes and tries again by itself.
      if (info?.waits && known.has(path) && !known.get(path)?.says) return
      // Opened while nobody could say whose the handwriting is, so it shows none. It gets there first; until then no stroke begins.
      if (!info?.waits && known.get(path)?.waits && pages?.open(path)) await pages.bring(path).catch(() => undefined)
      known.delete(path)
      known.set(path, info)
      while (known.size > MOST_KEPT) known.delete(known.keys().next().value as string)
    } catch {
      // The last answer stays.
      if (known.get(path)?.waits) askAgain(path, wait)
    } finally { running.delete(path) }
  })()
  running.set(path, run)
  return run
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.(?:pdf|md|markdown|famd|fanote)$/iu, '')

const sentenceFor = (says: NonNullable<FamdOwnerInfo['says']>, path: string) => {
  const p1 = nameOf(path)
  switch (says) {
    case 'maybe-hidden': return uiFormat('Es gibt auch eine Notiz mit dem Namen „{p1}“. Darum lässt sich auf diesem PDF nicht schreiben. Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird; sie liegt bei der Notiz.', 'A note is also called “{p1}”, so you cannot write on this PDF. The PDF may have handwriting that is not shown here; it is kept with the note.', { p1 })
    case 'name-taken': return uiFormat('Es gibt auch eine Notiz mit dem Namen „{p1}“. Darum lässt sich auf diesem PDF nicht schreiben.', 'A note is also called “{p1}”, so you cannot write on this PDF.', { p1 })
    case 'pdf-has-name': return uiFormat('Es gibt auch ein PDF mit dem Namen „{p1}“, und die Handschrift unter diesem Namen gehört zu ihm. Darum lässt sich in dieser Notiz nicht von Hand schreiben.', 'A PDF is also called “{p1}”, and the handwriting saved under this name belongs to it. So you cannot write by hand in this note.', { p1 })
    case 'pdf-not-here': return uiFormat('Unter dem Namen „{p1}“ liegt Handschrift eines PDFs, das hier fehlt. Darum lässt sich in dieser Notiz nicht von Hand schreiben. Unter einem anderen Namen geht es.', 'The handwriting saved as “{p1}” belongs to a PDF that is not here, so you cannot write by hand in this note. It works under another name.', { p1 })
    case 'newer': return uiFormat('Die Handschrift unter dem Namen „{p1}“ braucht eine neuere FaNotes-Version. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.', 'The handwriting saved as “{p1}” needs a newer version of FaNotes. It stays as it is, so you cannot write by hand here.', { p1 })
    case 'damaged': return uiFormat('Die Handschrift unter dem Namen „{p1}“ ist beschädigt. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.', 'The handwriting saved as “{p1}” is damaged. It stays as it is, so you cannot write by hand here.', { p1 })
    case 'note-has-name': return uiFormat('Es gibt noch eine andere Notiz mit dem Namen „{p1}“. Darum lässt sich in dieser Notiz nicht von Hand schreiben. Unter einem anderen Namen geht es.', 'Another note is also called “{p1}”, so you cannot write by hand in this note. It works under another name.', { p1 })
    default: return uiFormat('Eine Datei mit dem Namen „{p1}“ ist gerade nicht lesbar. Darum lässt sich hier noch nicht von Hand schreiben.', 'A file called “{p1}” cannot be read right now, so you cannot write by hand here yet.', { p1 })
  }
}

/** Why handwriting, boxes and marks cannot be written here, or null. Unknown counts as "can": main asks again before it writes. */
export function famdRefusalOf(path: string | null | undefined): FamdRefusal | null {
  const info = path ? known.get(path) : null
  if (!path || !info) return null
  // The name can be free by now, and typing into an empty note changes the answer.
  void refreshFamdOwner(path)
  return info.says ? { text: sentenceFor(info.says, path), pdfPath: info.says === 'note-has-name' || info.says === 'damaged' || info.says === 'newer' || info.says === 'unreadable' ? null : info.pdfPath } : null
}

/**
 * A stroke that was drawn before the answer changed (the note or PDF of the name, or its claim, just came from another device)
 * cannot be saved: says that, and what to do, with the button. False when that is not why.
 */
export async function tellUnsavedInk(path: string | null | undefined): Promise<boolean> {
  await refreshFamdOwner(path)
  const refusal = famdRefusalOf(path)
  if (!refusal) return false
  const unsaved = refusal.pdfPath
    ? uiText('Was du zuletzt geschrieben hast, ist noch nicht gespeichert. Lass diese Seite offen und gib dem PDF einen eigenen Namen, dann wird es gespeichert.', 'What you wrote last is not saved yet. Keep this page open and give the PDF its own name, then it is saved.')
    : uiText('Was du zuletzt geschrieben hast, ist noch nicht gespeichert. Lass diese Seite offen.', 'What you wrote last is not saved yet. Keep this page open.')
  present?.({ ...refusal, text: `${unsaved} ${refusal.text}` })
  return true
}

/** True when it is refused; the sentence is shown then. */
export function inkRefused(path: string | null | undefined): boolean {
  const refusal = famdRefusalOf(path)
  if (refusal) present?.(refusal)
  return refusal !== null
}
