import { isImageSourcePath } from '../../electron/officeSource.mjs'

/** Word, PowerPoint and spreadsheet files that the desktop app lists in the tree and converts to a PDF note on open. */
export type OfficeKind = 'word' | 'powerpoint' | 'excel'

export const officeKindOfPath = (path: string): OfficeKind | null => {
  const lower = path.toLocaleLowerCase('en-US')
  if (/\.(?:docx?|rtf|odt)$/u.test(lower)) return 'word'
  if (/\.(?:pptx?|odp)$/u.test(lower)) return 'powerpoint'
  if (/\.(?:xlsx?|ods)$/u.test(lower)) return 'excel'
  return null
}

/** Pictures: on the desktop, opening one makes a PDF note of it, so it can be written on like any PDF. */
export const isImageDocumentPath = (path: string): boolean => isImageSourcePath(path)

export const officeEngineLabel = (engine: string) => (
  engine === 'word' ? 'Microsoft Word' : engine === 'powerpoint' ? 'Microsoft PowerPoint' : engine === 'libreoffice' ? 'LibreOffice' : 'der eingebauten Umwandlung'
)

/**
 * A vault file no part of FaNotes shows (a ZIP, a text file, a HEIC photo, a film, no extension). It stands in the file tree, because
 * it is the user's and came from one of the devices; opening it hands it to the system (`openOutside`).
 */
export const isForeignFilePath = (path: string): boolean => (
  !/\.(?:md|markdown|famd|fanote|pdf|story|html?)$/iu.test(path) && !officeKindOfPath(path) && !isImageDocumentPath(path)
)
