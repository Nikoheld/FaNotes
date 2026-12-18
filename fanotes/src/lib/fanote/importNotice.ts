// The one notice after an import of old-format notes, and the reasons shown for notes that stay as they are.
import { uiFormat, uiText } from '../../i18n'
import type { FanoteImportLeft } from '../../types'
import type { OldNotesImport } from './importClient'

/** Why a note stays in the old format, in plain words. */
export const leftReason = (reason: FanoteImportLeft['reason']): string => {
  switch (reason) {
    case 'damaged': return uiText('Die Datei ist beschädigt oder leer.', 'The file is damaged or empty.')
    case 'incomplete': return uiText('Die PDF-Datei ist nicht vollständig.', 'The PDF file is not complete.')
    case 'too-large': return uiText('Die Notiz ist zu groß.', 'The note is too large.')
    case 'read-only': return uiText('Der Ordner ist schreibgeschützt.', 'The folder is read-only.')
    case 'unsupported-name': return uiText('Ein Dateiname darin ist nicht erlaubt.', 'It contains a file name that is not allowed.')
    default: return uiText('Die Datei lässt sich nicht lesen oder übernehmen.', 'The file cannot be read or converted.')
  }
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const importNotice = ({ imported, conflicts, duplicates, left }: OldNotesImport): string => {
  const parts: string[] = []
  if (imported) parts.push(imported === 1
    ? uiText('1 ältere Notiz wurde ins neue Format übernommen.', '1 older note was converted to the new format.')
    : uiFormat('{p1} ältere Notizen wurden ins neue Format übernommen.', '{p1} older notes were converted to the new format.', { p1: imported }))
  if (conflicts) parts.push(conflicts === 1
    ? uiText('Eine Notiz gibt es schon in anderer Fassung. Die alte liegt mit „Konflikt“ im Namen daneben.', 'One note already exists in another version. The old one is next to it with “Konflikt” in its name.')
    : uiFormat('{p1} Notizen gibt es schon in anderer Fassung. Die alten liegen mit „Konflikt“ im Namen daneben.', '{p1} notes already exist in another version. The old ones are next to them with “Konflikt” in their names.', { p1: conflicts }))
  if (duplicates) parts.push(duplicates === 1
    ? uiText('1 alte Kopie einer schon übernommenen Notiz wurde entfernt.', '1 old copy of a note that was already converted was removed.')
    : uiFormat('{p1} alte Kopien schon übernommener Notizen wurden entfernt.', '{p1} old copies of notes that were already converted were removed.', { p1: duplicates }))
  if (parts.length) parts.push(uiText('Die Originale bleiben in einer Sicherung erhalten.', 'The originals are kept in a backup.'))
  if (left.length === 1) parts.push(uiFormat('„{p1}“ bleibt im alten Format: {p2}', '“{p1}” stays in the old format: {p2}', { p1: nameOf(left[0].path), p2: leftReason(left[0].reason) }))
  else if (left.length) parts.push(uiFormat('{p1} Notizen bleiben im alten Format. Die Liste steht in den Einstellungen bei „Neues Notizformat (.fanote)“.', '{p1} notes stay in the old format. The list is in Settings at “New note format (.fanote)”.', { p1: left.length }))
  return parts.join(' ')
}
