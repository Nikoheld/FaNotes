// Is the note here the one that was synced, although it was edited (or converted to an archive) since? Used for shares
// from before the vault of a share was noted, see `UserShareManager.vaultOf`. Unsure means no.
import { openFanote, type FanoteArchive } from '../fanote'
import { ENTRY_NOTE_FAMD, ENTRY_NOTE_MD } from '../fanote/manifest'
import { sha256Hex } from './crypto'
import { sharedTextMatches } from './share'
import { localizeTemplate, NOTE_TEMPLATES } from '../noteTemplates'

export type ProofFile = { path: string; bytes: Uint8Array }

/** Below this many bytes, equal files say nothing: two vaults can both hold an empty note or one with only a title. */
export const TELLING_BYTES = 64
/** The conversion writes this when it knows no date: it says nothing about which note it is. */
const NO_DATE = new Date(0).toISOString()

const archiveOf = (file: ProofFile): FanoteArchive | null => {
  if (!/\.fanote$/iu.test(file.path)) return null
  try { return openFanote(file.bytes) } catch { return null }
}

/** The texts of a note by kind: Markdown and handwriting are only compared with their own kind. */
const textsOf = async (file: ProofFile, archive: FanoteArchive | null): Promise<{ md?: string; famd?: string }> => {
  if (archive) {
    const read = async (name: string) => (archive.has(name) ? await archive.readText(name).catch(() => undefined) : undefined)
    return { md: await read(ENTRY_NOTE_MD), famd: await read(ENTRY_NOTE_FAMD) }
  }
  if (/\.(md|markdown)$/iu.test(file.path)) return { md: new TextDecoder().decode(file.bytes) }
  if (/\.famd$/iu.test(file.path)) return { famd: new TextDecoder().decode(file.bytes) }
  return {}
}

/**
 * What the lines of a note say about which note it is: headings and short labels say nothing, and dates and numbers are left
 * out, so a filled-in template line ("Datum: 22.12.") counts as the template's.
 */
const tellingLines = (text: string) => new Set(text.split(/\r\n?|\n/u).map((line) => line.trim())
  .filter((line) => !line.startsWith('#')).map((line) => line.replace(/[\d\s]+/gu, '')).filter((line) => line.length >= 12))

/** What the other notes of the vault hold: a line or an archive's creation time that is there too says nothing about this note. */
export type OtherNotes = { lines: Set<string>; created: Set<string> }

export const otherNotes = async (files: AsyncIterable<ProofFile>): Promise<OtherNotes> => {
  const others: OtherNotes = { lines: new Set(), created: new Set() }
  const add = (text: string | undefined) => { if (text) for (const line of tellingLines(text)) others.lines.add(line) }
  for (const template of NOTE_TEMPLATES) for (const language of ['de', 'en'] as const) add(localizeTemplate(template, language).markdown)
  for await (const file of files) {
    const archive = archiveOf(file)
    if (archive) others.created.add(archive.manifest.created)
    const { md, famd } = await textsOf(file, archive)
    add(md)
    add(famd)
  }
  return others
}

/** At least one line of its own is in both texts. */
const sharesOwnLine = (shared: string, here: string, others: OtherNotes) => {
  const lines = tellingLines(here)
  return [...tellingLines(shared)].some((line) => lines.has(line) && !others.lines.has(line))
}

/** `exact`: the very same text, long enough to say something; otherwise most of its lines may do. Never a mere template. */
export const sameText = (shared: string | undefined, here: string | undefined, exact: boolean, others: OtherNotes) => {
  if (!shared?.trim() || here === undefined) return false
  const equal = shared.trimEnd() === here.trimEnd()
  if (exact ? !equal || shared.length < TELLING_BYTES : !sharedTextMatches(shared, here)) return false
  // A note of a few words has no line to judge by: there the whole text must be equal.
  return sharesOwnLine(shared, here, others) || (!exact && equal && tellingLines(shared).size === 0)
}

export const recognisesNote = async (shared: ProofFile, here: ProofFile, exact: boolean, others: OtherNotes): Promise<boolean> => {
  const sharedArchive = archiveOf(shared)
  const hereArchive = archiveOf(here)
  if (sharedArchive && hereArchive) {
    const { created } = sharedArchive.manifest
    // An archive keeps the moment it was created, to the millisecond, through every edit.
    if (created !== NO_DATE && created === hereArchive.manifest.created && !others.created.has(created)) return true
  } else if (hereArchive && shared.bytes.length >= (exact ? TELLING_BYTES : 1) && !/\.(md|markdown)$/iu.test(shared.path)) {
    // Converted: the ink or the PDF lies unchanged in the archive (a text is compared below).
    const sha256 = await sha256Hex(shared.bytes)
    if (Object.values(hereArchive.manifest.entries).some((entry) => entry.sha256 === sha256)) return true
  }
  const [before, now] = await Promise.all([textsOf(shared, sharedArchive), textsOf(here, hereArchive)])
  return sameText(before.md, now.md, exact, others) || sameText(before.famd, now.famd, exact, others)
}

/** Whether a file that is here byte for byte says that this is the vault: not when it is small, or a note without a line of its own. */
export const isTelling = async (file: ProofFile, others: () => Promise<OtherNotes>) => {
  if (file.bytes.length < TELLING_BYTES) return false
  if (!/\.(md|markdown|famd)$/iu.test(file.path)) return true
  const text = new TextDecoder().decode(file.bytes)
  return sharesOwnLine(text, text, await others())
}
