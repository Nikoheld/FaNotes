// A vault can hold the task list (or the calendar) twice: `Hausaufgaben.fanote` and an old `Hausaufgaben.md` beside it,
// left by an older version, another sync program or a restored backup. The app then shows the old file, and the import
// would put its entries into a separate copy nobody opens. Here both are united: the old file's entries go into the
// archive (managedMerge.ts, without a common version, so nothing counts as deleted), the archive is read back, and only
// when it holds everything the old file is moved to the backup folder. Not certain: both files stay as they are.
import type { FanoteConvertHostApi, SyncHostApi } from '../../types'
import { isMissingNoteError } from '../calendarModel'
import { clearManagedName } from '../managedNoteStore'
import { sha256Hex } from '../sync/crypto'
import { fanoteKindOf, mergeFanote, withNoteText } from '../sync/fanoteMerge'
import { APP_VERSION } from '../appVersion'
import { managedKindOfPath, withoutStandardCalendars } from '../sync/managedMerge'
import { extractZipEntry, openFanote, type FanoteGenerator } from '.'

type ListFiles = Pick<SyncHostApi, 'read' | 'write' | 'vaultId'>
const LISTS = [{ title: 'Hausaufgaben' }, { title: 'Kalender' }]

/** The file's bytes, or null when there is none. Any other failure is an error: it decides nothing. */
const bytesOf = async (files: Pick<SyncHostApi, 'read'>, path: string, vault?: string) => {
  try {
    return await files.read(path, vault)
  } catch (error) {
    if (!isMissingNoteError(error)) throw error
    return null
  }
}

const noteTextOf = (archive: Uint8Array) => new TextDecoder().decode(extractZipEntry(archive, openFanote(archive).directory.byName.get('note.md')!))

const ATTEMPTS = 5

/**
 * Puts the old file's entries into the archive, as if another device had changed it (no common version). `united`: read
 * back, the archive holds all of them. `refused`: these two cannot be put together with certainty. `waits`: it kept changing.
 * The archive is read and replaced as the sync does it: the old file of the same name hides it from the note API.
 */
const uniteWithArchive = async (files: ListFiles, vault: string, path: string, loose: Uint8Array, generator: FanoteGenerator): Promise<'united' | 'refused' | 'waits'> => {
  const kind = managedKindOfPath(path)!
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(loose) } catch { return 'refused' }
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    // An edit that is still in its working copy goes into the archive first.
    await window.fanotes.flushFanoteArchive?.(path)
    const archive = await files.read(path, vault)
    if (fanoteKindOf(archive) !== 'markdown') return 'waits'
    const mine = await withNoteText(archive, withoutStandardCalendars(kind, text, noteTextOf(archive)), generator)
    const merged = mine && await mergeFanote({ base: null, local: mine, remote: archive, generator, now: new Date() })
    if (!merged) return 'refused'
    if (merged.kind === 'remote') return 'united'
    try {
      await files.write(path, merged.bytes, Date.now(), vault, { sha256: await sha256Hex(archive) })
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('SYNC_STALE'))) throw error
    }
  }
  return 'waits'
}

/**
 * `removed`: old files that are in the backup now. `kept`: lists that could not be united, both files are unchanged.
 * `copies`: of `kept`, those that cannot be united as they are (damaged, or not certain), path -> SHA-256. Only these become a
 * copy of their own; any other old list beside its archive waits for the next pass.
 */
export const uniteLooseLists = async (host: Pick<FanoteConvertHostApi, 'setAsideList'>, files: ListFiles): Promise<{ removed: string[]; kept: string[]; copies: Record<string, string> }> => {
  const removed: string[] = []
  const kept: string[] = []
  const copies: Record<string, string> = {}
  if (!host.setAsideList) return { removed, kept, copies }
  const vault = await files.vaultId()
  const generator = { app: 'FaNotes', version: APP_VERSION, platform: window.fanotes?.platform === 'win32' ? 'windows' : window.fanotes?.platform ?? 'linux' }
  for (const { title } of LISTS) {
    const [loosePath, archivePath] = [`${title}.md`, `${title}.fanote`]
    try {
      const looseBytes = await bytesOf(files, loosePath, vault)
      if (!looseBytes || !await bytesOf(files, archivePath, vault)) continue
      const looseSha = await sha256Hex(looseBytes)
      const outcome = await uniteWithArchive(files, vault, archivePath, looseBytes, generator)
      if (outcome === 'refused') copies[loosePath] = looseSha
      if (outcome !== 'united') { kept.push(loosePath); continue }
      const result = await host.setAsideList(loosePath, looseSha)
      if (!('error' in result) && result.moved) removed.push(loosePath)
    } catch (error) {
      // A file that is open, locked or changed right now: the next pass looks again.
      console.warn('[fanote] an old list stays beside its archive for now', error)
      if (!kept.includes(loosePath)) kept.push(loosePath)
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
