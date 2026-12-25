// A vault can hold the task list (or the calendar) twice: `Hausaufgaben.fanote` and an old `Hausaufgaben.md` beside it,
// left by an older version, another sync program or a restored backup. The app then shows the old file, and the import
// would put its entries into a separate copy nobody opens. Here both are united: the old file's entries go into the
// archive (managedMerge.ts, without a common version, so nothing counts as deleted), the archive is read back, and only
// when it holds everything the old file is moved to the backup folder. Not certain: both files stay as they are.
import type { FanoteConvertHostApi, SyncHostApi } from '../../types'
import { isMissingNoteError } from '../calendarModel'
import { clearManagedName, rewriteManagedNote } from '../managedNoteStore'
import { sha256Hex } from '../sync/crypto'
import { mergeManagedText, type ManagedKind } from '../sync/managedMerge'

const LISTS: ReadonlyArray<{ kind: ManagedKind; title: string }> = [{ kind: 'homework', title: 'Hausaufgaben' }, { kind: 'calendar', title: 'Kalender' }]

/** The file's bytes, or null when there is none. Any other failure is an error: it decides nothing. */
const bytesOf = async (files: Pick<SyncHostApi, 'read'>, path: string) => {
  try {
    return await files.read(path)
  } catch (error) {
    if (!isMissingNoteError(error)) throw error
    return null
  }
}

/**
 * `removed`: old files that are in the backup now. `kept`: lists that could not be united, both files are unchanged.
 * `copies`: of `kept`, those that cannot be united as they are (damaged, or not certain), path -> SHA-256. Only these become a
 * copy of their own; any other old list beside its archive waits for the next pass.
 */
export const uniteLooseLists = async (host: FanoteConvertHostApi, files: Pick<SyncHostApi, 'read'>): Promise<{ removed: string[]; kept: string[]; copies: Record<string, string> }> => {
  const removed: string[] = []
  const kept: string[] = []
  const copies: Record<string, string> = {}
  if (!host.setAsideList) return { removed, kept, copies }
  for (const { kind, title } of LISTS) {
    const [loosePath, archivePath] = [`${title}.md`, `${title}.fanote`]
    try {
      const looseBytes = await bytesOf(files, loosePath)
      if (!looseBytes || !await bytesOf(files, archivePath)) continue
      let loose: string
      try { loose = new TextDecoder('utf-8', { fatal: true }).decode(looseBytes) } catch {
        kept.push(loosePath)
        copies[loosePath] = await sha256Hex(looseBytes)
        continue
      }
      let certain = true
      await rewriteManagedNote(archivePath, title, (text) => {
        const merged = text === null ? null : mergeManagedText(kind, null, loose, text)
        certain = merged !== null
        return merged
      })
      // Read back: the old file must have nothing left to add.
      const held = await window.fanotes.readFile(archivePath)
      if (!certain) copies[loosePath] = await sha256Hex(looseBytes)
      if (!certain || mergeManagedText(kind, null, loose, held) !== held) { kept.push(loosePath); continue }
      const result = await host.setAsideList(loosePath, await sha256Hex(looseBytes))
      if (!('error' in result) && result.moved) removed.push(loosePath)
    } catch (error) {
      // A file that is open, locked or changed right now: the next pass looks again.
      console.warn('[fanote] an old list stays beside its archive for now', error)
    }
  }
  return { removed, kept, copies }
}

/** The same for the open vault, while the sync stands still. Never fails: the import goes on. */
export const uniteVaultLists = async (): Promise<{ removed: string[]; copies: Record<string, string> }> => {
  const nothing = { removed: [], copies: {} }
  const api = typeof window === 'undefined' ? undefined : window.fanotes
  if (!api?.fanoteConvert || !api.sync) return nothing
  return uniteLooseLists(api.fanoteConvert, api.sync).catch(() => nothing)
}

/**
 * Before a pass, while the sync may still run: an old `Kalender.md` whose archive name belongs to a PDF gets that name back,
 * else it could only become `Kalender (Markdown).fanote`. Never fails; the old file then stays as it is and is used on.
 */
export const freeLooseListNames = async (): Promise<void> => {
  const sync = typeof window === 'undefined' ? undefined : window.fanotes?.sync
  if (!sync) return
  for (const { title } of LISTS) {
    if (await bytesOf(sync, `${title}.md`).catch(() => null)) await clearManagedName(title).catch(() => undefined)
  }
}
