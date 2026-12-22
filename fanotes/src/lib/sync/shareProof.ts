// Is the note here the one that was synced, although it was edited (or converted to an archive) since? Used for shares
// from before the vault of a share was noted, see `UserShareManager.vaultOf`. Unsure means no.
import { openFanote, type FanoteArchive } from '../fanote'
import { ENTRY_NOTE_FAMD, ENTRY_NOTE_MD } from '../fanote/manifest'
import { sha256Hex } from './crypto'
import { sharedTextMatches } from './share'

export type ProofFile = { path: string; bytes: Uint8Array }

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

export const sameText = (shared: string | undefined, here: string | undefined) => Boolean(shared?.trim() && here !== undefined && sharedTextMatches(shared, here))

export const recognisesNote = async (shared: ProofFile, here: ProofFile): Promise<boolean> => {
  const sharedArchive = archiveOf(shared)
  const hereArchive = archiveOf(here)
  if (sharedArchive && hereArchive) {
    const { created } = sharedArchive.manifest
    // An archive keeps the moment it was created, to the millisecond, through every edit.
    if (created !== NO_DATE && created === hereArchive.manifest.created) return true
  } else if (hereArchive && shared.bytes.length > 0) {
    // Converted: the note, its ink or its PDF lies unchanged in the archive.
    const sha256 = await sha256Hex(shared.bytes)
    if (Object.values(hereArchive.manifest.entries).some((entry) => entry.sha256 === sha256)) return true
  }
  const [before, now] = await Promise.all([textsOf(shared, sharedArchive), textsOf(here, hereArchive)])
  return sameText(before.md, now.md) || sameText(before.famd, now.famd)
}
