// The one notice after an import of old-format notes, and the reasons shown for notes that stay as they are.
import { uiFormat, uiText } from '../../i18n'
import type { FanoteImportLeft } from '../../types'
import type { OldNotesImport } from './importClient'

const SIDE_FOLDER = '.fanotes/pdf-side/'
/** The PDF whose side pages the file `path` holds, or null. Nobody sees that file: whatever is said names the PDF as well. */
export const pdfOfSidePages = (path: string): string | null => (
  path.startsWith(SIDE_FOLDER) && /\.famd$/iu.test(path) ? path.slice(SIDE_FOLDER.length).replace(/\.famd$/iu, '') : null
)

/** The line for a note that stays: what it is called, and why. */
export const leftLine = ({ path, reason }: FanoteImportLeft): { path: string; reason: string } => {
  const pdf = pdfOfSidePages(path)
  if (pdf === null) return { path, reason: leftReason(reason, path) }
  return {
    path: pdf,
    reason: reason === 'unclear'
      ? uiFormat('Zu diesem PDF gibt es zusätzliche Seiten in einer anderen Fassung als in der Notiz. Sie liegen unverändert in der Datei „{p1}“.', 'There are extra pages for this PDF in another version than the ones in the note. They are unchanged in the file “{p1}”.', { p1: path })
      : `${leftReason(reason)} (${path})`,
  }
}

/** The line for handwriting or side pages of `note` that were put beside it, because another file is at their place. */
export const apartLine = ({ note, path }: { note: string; path: string }): { path: string; text: string } => (path.startsWith(SIDE_FOLDER)
  ? { path: note, text: uiFormat('Zusätzliche Seiten dieses PDFs liegen in der Datei „{p1}“, weil an ihrem Platz eine andere Fassung liegt.', 'Extra pages of this PDF are in the file “{p1}”, because another version is at their place.', { p1: path }) }
  : { path: path.replace(/\.(?:famd|fanote)$/iu, ''), text: uiFormat('Handschrift der Notiz „{p1}“. Sie ist eine eigene Seite, weil unter ihrem Namen eine andere Handschrift liegt.', 'Handwriting of the note “{p1}”. It is a page of its own, because other handwriting has its name.', { p1: note }) })

/** The line for handwriting or side pages of `note` that were in the backup only, and are missing there now. */
export const lostLine = ({ note, path, backup }: { note: string; path: string; backup: string }): { path: string; text: string } => ({
  path: note,
  text: path.startsWith(SIDE_FOLDER)
    ? uiFormat('Zusätzliche Seiten dieses PDFs fehlen. Sie lagen nur noch in der Sicherung „{p1}“, und dort fehlt die Datei oder sie ist beschädigt.', 'Extra pages of this PDF are missing. They were only in the backup “{p1}”, and the file is gone or damaged there.', { p1: backup })
    : uiFormat('Handschrift dieser Notiz fehlt. Sie lag nur noch in der Sicherung „{p1}“, und dort fehlt die Datei oder sie ist beschädigt.', 'Handwriting of this note is missing. It was only in the backup “{p1}”, and the file is gone or damaged there.', { p1: backup }),
})

/** Why a note stays in the old format, in plain words. */
export const leftReason = (reason: FanoteImportLeft['reason'], path = ''): string => {
  switch (reason) {
    case 'damaged': return uiText('Die Datei ist beschädigt.', 'The file is damaged.')
    case 'empty': return uiText('Die Notiz ist leer. Sie wird umgewandelt, sobald etwas darin steht.', 'The note is empty. It is converted once something is in it.')
    case 'incomplete': return uiText('Die PDF-Datei ist nicht vollständig.', 'The PDF file is not complete.')
    case 'too-large': return uiText('Die Notiz ist zu groß.', 'The note is too large.')
    case 'read-only': return uiText('Der Ordner ist schreibgeschützt.', 'The folder is read-only.')
    case 'unsupported-name': return uiText('Ein Dateiname darin ist nicht erlaubt.', 'It contains a file name that is not allowed.')
    case 'unclear': return uiText('Es ist unklar, ob diese Handschrift zur Notiz mit demselben Namen gehört. Unter einem neuen Namen wird sie umgewandelt.', 'It is unclear whether this handwriting belongs to the note with the same name. It is converted under a new name.')
    case 'same-name': return uiFormat('„{p1}“: Notiz und PDF heissen gleich, und es ist nicht sicher, wem die Handschrift gehört. Nichts wurde geändert. Das PDF hat vielleicht Handschrift, die nicht angezeigt wird.', '“{p1}”: a note and a PDF have this name, and it is not certain which of the two the handwriting belongs to. Nothing was changed. The PDF may have handwriting that is not shown.', { p1: path.replace(/^.*\//u, '').replace(/\.[^.]+$/u, '') })
    default: return uiText('Die Datei lässt sich nicht lesen oder übernehmen.', 'The file cannot be read or converted.')
  }
}

/**
 * The notice after an import: two short sentences at most. The button beside it leads to Settings, where the rest is
 * (FanoteFormatSettings). It stays until it is closed when there is something to look at: "Konflikt" versions and
 * notes that stay in the old format.
 */
export const importNotice = ({ imported, conflicts, duplicates, left }: OldNotesImport): { text: string; stays: boolean } => {
  const look = conflicts + left.length
  const parts: string[] = []
  if (imported) parts.push(imported === 1
    ? uiText('1 ältere Notiz übernommen.', '1 older note converted.')
    : uiFormat('{p1} ältere Notizen übernommen.', '{p1} older notes converted.', { p1: imported }))
  else if (duplicates) parts.push(duplicates === 1
    ? uiText('1 alte Kopie einer schon übernommenen Notiz entfernt.', '1 old copy of a converted note removed.')
    : uiFormat('{p1} alte Kopien schon übernommener Notizen entfernt.', '{p1} old copies of converted notes removed.', { p1: duplicates }))
  if (look && parts.length) parts.push(look === 1
    ? uiText('1 Notiz braucht einen Blick.', '1 note needs a look.')
    : uiFormat('{p1} brauchen einen Blick.', '{p1} need a look.', { p1: look }))
  else if (look) parts.push(look === 1
    ? uiText('1 ältere Notiz braucht einen Blick.', '1 older note needs a look.')
    : uiFormat('{p1} ältere Notizen brauchen einen Blick.', '{p1} older notes need a look.', { p1: look }))
  return { text: parts.join(' '), stays: look > 0 }
}
