// A `.fanote` note opened for reading: the notes page shows it and never writes it.
import { DEFAULT_FANOTE_LIMITS, openFanote, type FanoteArchive } from '@fanote/archive'
import { ENTRY_DOCUMENT_PDF, ENTRY_MANIFEST, ENTRY_MIMETYPE, ENTRY_NOTE_FAMD, ENTRY_NOTE_MD, ENTRY_PREVIEW_PDF, FANOTE_FORMAT_VERSION } from '@fanote/manifest'
import { sharedEntryName } from '@fanote/webArchives'

/** What a tab can hold. Far above what the browser uploads: the apps write larger notes, such as one with a scanned book. */
const LIMITS = { ...DEFAULT_FANOTE_LIMITS, maxArchiveBytes: 256 * 1024 * 1024, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 512 * 1024 * 1024 }

const decoder = new TextDecoder('utf-8')
const PICTURE = /^(?:pictures|assets)\/.+\.(?:png|jpe?g|webp|gif)$/iu

export interface ArchivePictures {
  /** The entries that are pictures, in archive order. */
  names: string[]
  /** The entry a marker or image path of the note means, or null. */
  find: (written: string) => string | null
  read: (entry: string) => Promise<Uint8Array>
}

/** `more`: the archive holds things this page does not show (other pictures, attachments, the side pages of a PDF). */
export type ArchiveView = { more?: boolean } & (
  /** `famd`: the handwriting beside the text, when the note has some. */
  | { kind: 'markdown'; text: string; famd: string | null; pictures: ArchivePictures }
  | { kind: 'famd'; source: string; pictures: ArchivePictures }
  | { kind: 'pdf'; pdf: Uint8Array; famd: string | null }
  | { kind: 'story'; read: (file: string) => Promise<string | null> }
  /** Made by a newer FaNotes: only its preview can be shown. */
  | { kind: 'newer'; preview: Uint8Array | null }
  | { kind: 'damaged' })

const picturesOf = (archive: FanoteArchive): ArchivePictures => {
  const names = archive.names.filter((name) => PICTURE.test(name))
  return {
    names,
    find: (written) => {
      const clean = written.replace(/^(?:\.\/|\/)+/u, '')
      const entry = sharedEntryName(clean) ?? clean
      return names.includes(entry) ? entry : null
    },
    read: (entry) => archive.read(entry),
  }
}

const holdsMore = (archive: FanoteArchive): boolean => {
  const shown = new Set([ENTRY_MIMETYPE, ENTRY_MANIFEST, ENTRY_PREVIEW_PDF, ...(archive.kind === 'pdf' ? [ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD] : [ENTRY_NOTE_MD, ENTRY_NOTE_FAMD])])
  return archive.names.some((name) => {
    if (shown.has(name) || name.endsWith('/')) return false
    if (archive.kind === 'story') return /^(?:pictures|assets|files)\//u.test(name)
    // A PDF note shows its pages and ink; a text or handwriting note its pictures.
    return archive.kind === 'pdf' || !PICTURE.test(name)
  })
}

export const openArchiveView = async (bytes: Uint8Array): Promise<ArchiveView> => {
  try {
    const archive = openFanote(bytes, LIMITS)
    const optional = async (name: string) => (archive.has(name) ? archive.read(name) : null)
    if (archive.readOnly || !archive.kind || archive.manifest.formatVersion > FANOTE_FORMAT_VERSION) return { kind: 'newer', preview: await optional(ENTRY_PREVIEW_PDF) }
    const more = holdsMore(archive)
    const famdBytes = await optional(ENTRY_NOTE_FAMD)
    const famd = famdBytes && decoder.decode(famdBytes)
    if (archive.kind === 'markdown') return { kind: 'markdown', text: await archive.readText(ENTRY_NOTE_MD), famd, pictures: picturesOf(archive), more }
    if (archive.kind === 'famd') return { kind: 'famd', source: famd ?? '', pictures: picturesOf(archive), more }
    if (archive.kind === 'pdf') return { kind: 'pdf', pdf: await archive.read(ENTRY_DOCUMENT_PDF), famd, more }
    return { kind: 'story', read: async (file) => (archive.has(file) ? archive.readText(file) : null), more }
  } catch {
    return { kind: 'damaged' }
  }
}
