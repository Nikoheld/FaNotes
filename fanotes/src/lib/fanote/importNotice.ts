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

export const importNotice = ({ imported, left, backup }: OldNotesImport): string => {
  const parts: string[] = []
  if (imported) {
    parts.push(imported === 1
      ? uiFormat('1 ältere Notiz wurde ins neue Format übernommen. Das Original liegt im Vault unter {p1}.', '1 older note was converted to the new format. The original is in the vault under {p1}.', { p1: backup })
      : uiFormat('{p1} ältere Notizen wurden ins neue Format übernommen. Die Originale liegen im Vault unter {p2}.', '{p1} older notes were converted to the new format. The originals are in the vault under {p2}.', { p1: imported, p2: backup }))
  }
  if (left.length === 1) parts.push(uiFormat('„{p1}“ bleibt im alten Format: {p2}', '“{p1}” stays in the old format: {p2}', { p1: nameOf(left[0].path), p2: leftReason(left[0].reason) }))
  else if (left.length) parts.push(uiFormat('{p1} Notizen bleiben im alten Format. Die Liste steht in den Einstellungen bei „Neues Notizformat (.fanote)“.', '{p1} notes stay in the old format. The list is in Settings at “New note format (.fanote)”.', { p1: left.length }))
  return parts.join(' ')
}
