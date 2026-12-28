// The one notice after an import of old-format notes, and the reasons shown for notes that stay as they are.
import { uiFormat, uiText } from '../../i18n'
import type { FanoteImportLeft } from '../../types'
import type { OldNotesImport } from './importClient'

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
