import importerModule from 'fanotes-importer'
import { isShareError, shareTrouble } from './errors.mjs'

/** electron/fanote-import.cjs (docs/FANOTE_FORMAT.md 11.6), or null in a build without it (see build.mjs). */
export const bundledImporter = typeof importerModule?.createImporter === 'function' ? importerModule : null

const OLD_NOTE = /[^/]\.(?:md|markdown|famd|pdf)$|[^/]\.story\//iu
const SIDE_PAGES = /^\.fanotes\/pdf-side\/.+\.pdf\.famd$/iu
const PASSING = new Set(['busy', 'changed', 'locked', 'offline'])
const BATCH = 50
const SHARED_INBOX = 'Mit mir geteilt/'

/** The importer names a story by its folder, the folder listing by its files. */
export const familyOf = (relative) => /^(.*?[^/]\.story)\//iu.exec(relative)?.[1] ?? relative

/** Also the side pages of a PDF: one whose PDF is an archive by now goes into it. */
export const isOldNote = (relative) => (SIDE_PAGES.test(relative) || (OLD_NOTE.test(relative) && !relative.startsWith('.fanotes/'))) && !relative.startsWith(SHARED_INBOX)

/** The name a note, its handwriting (`X.famd`) and the side pages of a PDF have in common. */
const stemOf = (relative) => familyOf(relative).replace(/^\.fanotes\/pdf-side\/(.+)\.famd$/iu, '$1').replace(/\.(?:md|markdown|famd|pdf)$/iu, '').toLowerCase()
const isInk = (relative) => /\.famd$/iu.test(relative)

/** The old notes that have not synced, and what belongs to them: the loose handwriting of a new note, the note of new handwriting, the rest of a story. */
export const newOldNotes = (entries, hasSynced) => {
  const stems = new Set()
  const inked = new Set()
  for (const { path: relative } of entries) {
    if (hasSynced(relative)) continue
    stems.add(stemOf(relative))
    if (isInk(relative)) inked.add(stemOf(relative))
  }
  return entries.filter(({ path: relative }) => !hasSynced(relative)
    || (isInk(relative) || familyOf(relative) !== relative ? stems : inked).has(stemOf(relative)))
}

/** Looks up how the importer left a file. It names a note by its main file: handwriting waits as long as the note it is for. */
export const leftOf = (left) => {
  const waiting = new Map([...left].filter(([, { passing }]) => passing).map(([main, how]) => [stemOf(main), how]))
  return (relative) => left.get(familyOf(relative)) ?? (isInk(relative) ? waiting.get(stemOf(relative)) : undefined)
}

/**
 * The one place that knows the importer: old-format notes in the folder become `.fanote` archives. The importer looks
 * through the folder by itself, so `mayConvert(path)` has the last word: it is asked right before a note (or a story
 * folder) is touched, answers true only for what this service has checked, and may throw to end the run.
 * `mayChange(archive)` is the same for an archive that handwriting is put into: it stays, so its path only has to sync
 * and to rest. The importer reads and checks it itself before it writes and never replaces what it did not read.
 * `accountReady()` is asked at the start of every run and only answers true when the server just said so.
 */
export const createConverter = ({ module = bundledImporter, folder, deviceName, appVersion, accountReady, mayConvert, mayChange, checkFolder, settleMs = 10_000 }) => {
  if (!module) return null
  const importer = module.createImporter({
    appVersion,
    deviceName,
    accountReady: async () => await accountReady() === true,
    // Its own second look, right before it reads. Times on a share are coarse and arrive late.
    settleMs,
    // Of a note that is an archive already the archive counts: the name the app shows it under is no file here.
    isBusy: async (relative, archive) => { await checkFolder(); return archive ? !mayChange(archive) : !mayConvert(relative) },
  })
  const trouble = (error) => (isShareError(error) ? shareTrouble(error) : error)
  return {
    /** Converts until nothing is left to do. `onRemoved` gets the old files that are gone, also when the run fails later. */
    async run({ exclude, maxArchiveBytes, onRemoved, stopped }) {
      const total = { converted: 0, left: new Map(), waiting: null }
      for (;;) {
        if (stopped()) return total
        await checkFolder()
        let result
        try {
          result = await importer.run(folder, { exclude, maxArchiveBytes, limit: BATCH })
        } catch (error) {
          onRemoved(error?.partial?.removedPaths ?? [])
          throw trouble(error)
        }
        if (result.waiting) return { ...total, waiting: result.waiting }
        onRemoved(result.removedPaths)
        total.converted += result.imported + (result.duplicates ?? 0)
        total.left = new Map(result.left.map(({ path: relative, reason }) => [relative, { reason, passing: PASSING.has(reason) }]))
        if (!result.more) return total
      }
    },
    /** Which of these missing files the importer took away (a run that was killed before it could say so). */
    removed: async (paths) => (importer.removedByImport ? importer.removedByImport(folder, paths) : []),
  }
}
