'use strict'

// Tools for the old files: what is kept of earlier versions and whether it is still whole, and what the importer would do
// with files in the old format. The importer itself is not asked: already its look at the vault tidies up after a crash.

const { createHash } = require('node:crypto')
const { AuditError } = require('./core.cjs')
const { isObject, listDir, passing, readBytes, readJson, rootOf, sizeOf, statOf, wordOf } = require('./readonly.cjs')
const { inVault, readRecorded, readReverted } = require('./readers/conversions.cjs')
const { time, vaultIdOf } = require('./readers/profile.cjs')
const { sha256 } = require('./readers/vault.cjs')
const { kindOf, ownerOfInk } = require('./vault-audit.cjs')
const { famdMirrorsMarkdown, famdProblem, fold, pdfProblem, sameEntry } = require('../fanote-import.cjs')
const layout = require('../fanote-layout.cjs')
const store = require('../fanote-store.cjs')

const MB = 1024 * 1024
/** The importer waits this long after the last change of a file (fanote-import.cjs QUIET_MS). */
const QUIET_MS = 15_000
/** The name the importer gives a note whose plain name is taken: "X (PDF)", "X (PDF 2)"; and "X (2)" by a conversion. */
const LABELLED = / \((?:Markdown|Handschrift|PDF|Schreibprojekt)(?: \d+)?\)$| \(\d+\)$/u
const RANK = ['.md', '.markdown', '.famd', '.pdf', '.story']
const HISTORY_ID = /^[A-Za-z0-9._-]{1,80}$/u

/** The histories of the vault: totals, and the points whose file is gone or has another size. No checksums are kept of them. */
function readHistory(vault, late) {
  const root = rootOf(vault).at('.fanotes/history')
  const total = { notes: 0, points: 0, bytes: 0, oldest: null, newest: null }
  const problems = []
  let complete = true
  for (const folder of listDir(root)) {
    if (!folder.isDirectory() || !/^[0-9a-f]{40}$/u.test(folder.name)) continue
    if (late()) { complete = false; break }
    const place = root.at(folder.name)
    const { value, error, missing } = readJson(place.at('index.json'), 8 * MB)
    const note = inVault(value?.path) && createHash('sha1').update(value.path).digest('hex') === folder.name ? value.path : null
    if (missing || error || value?.format !== 'fanotes-history-v1' || !Array.isArray(value.snapshots)) {
      if (!passing(error)) problems.push({ code: missing ? 'history-list-missing' : 'history-list-damaged', ...(note ? { note } : {}) })
      continue
    }
    total.notes += 1
    for (const item of value.snapshots.slice(0, 10_000)) {
      if (!isObject(item) || !HISTORY_ID.test(item.id) || item.id.startsWith('.')) continue
      const files = [`${item.id}${item.ext === '.famd' ? '.famd' : '.md'}`, ...(item.companion && item.ext !== '.famd' ? [`${item.id}.famd`] : [])].map((name) => statOf(place.at(name)))
      const at = time(item.createdAt)
      total.points += 1
      total.bytes += files.reduce((sum, info) => sum + (info?.size ?? 0), 0)
      if (at && (!total.oldest || at < total.oldest)) total.oldest = at
      if (at && (!total.newest || at > total.newest)) total.newest = at
      const code = files.includes(null) ? 'history-point-missing' : Number.isFinite(item.bytes) && files[0].size !== item.bytes ? 'history-point-other-size' : null
      if (code) problems.push({ code, ...(note ? { note } : {}), at })
    }
  }
  return { total, problems, complete }
}

/** `shared`: the options and helpers of tools.cjs. */
module.exports = ({ NAMES, LIMIT, CURSOR, count, page, unseen, whole }) => {
  /** Why the importer would leave this note, by what is in its files; `{ entries }`: entry of the archive -> bytes. */
  const contentOf = (picture, note) => {
    const files = note.parts ?? [note.file, note.companion].filter(Boolean)
    if (files.some((file) => Math.abs(picture.now - file.mtimeMs) < QUIET_MS)) return { reason: 'changed-just-now' }
    if (note.size > store.MAX_ARCHIVE_BYTES) return { reason: 'too-large' }
    const entries = new Map()
    const hashes = {}
    for (const file of files) {
      let bytes
      try { ({ bytes } = readBytes(file.place, store.MAX_ARCHIVE_BYTES)) } catch (error) { return { reason: passing(wordOf(error)) ? 'not-readable-now' : 'damaged' } }
      const entry = note.extension === '.story' ? file.path.slice(note.path.length + 1) : file === note.companion || note.extension === '.famd' ? layout.ENTRY.noteFamd : note.extension === '.pdf' ? layout.ENTRY.documentPdf : layout.ENTRY.noteMd
      entries.set(entry, bytes)
      hashes[file.path] = sha256(bytes)
      if (note.extension === '.story') continue
      const text = entry === layout.ENTRY.documentPdf ? pdfProblem(bytes) : entry === layout.ENTRY.noteFamd ? famdProblem(bytes) : null
      if (text) return { reason: text }
      if (entry === layout.ENTRY.noteMd) { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return { reason: 'damaged' } } if (bytes.includes(0)) return { reason: 'damaged' } }
    }
    if (note.extension === '.story') { try { JSON.parse(entries.get('story.json')) } catch { return { reason: 'damaged' } } }
    const text = entries.get(layout.ENTRY.noteMd)
    if (text && !text.length) {
      if (!note.companion) return { reason: 'empty' }
      if (picture.contents.ink(note.companion).body?.trim()) return { reason: 'damaged' }
    }
    return { entries, hashes }
  }

  const holds = async (picture, archive, entries) => {
    const names = [...entries.keys()]
    const head = picture.contents.head(archive.file).entries ?? {}
    if (names.some((name) => !Object.hasOwn(head, name))) return false
    const other = names.filter((name) => head[name].sha256 !== sha256(entries.get(name)))
    if (!other.length) return true
    if (other.some((name) => !/\.(?:md|famd)$/u.test(name))) return false
    try { const texts = await picture.contents.entriesOf(archive.file, other); return other.every((name, index) => texts[index] !== null && sameEntry(name, entries.get(name), Buffer.from(texts[index]))) } catch { return false }
  }

  /** `{ result, reason?, to? }` for one old note, in the order the importer asks (importOne, importLocked, targetFor). */
  const outlookOf = async (picture, note, reverted) => {
    const stays = (reason, more = {}) => ({ result: 'stays', reason, ...more })
    if (note.shared) return stays('shared')
    const { reason, entries, hashes } = contentOf(picture, note)
    if (reason) return stays(reason)
    if ((reverted.get(note.path) ?? []).some((legacy) => Object.entries(hashes).every(([file, hash]) => legacy[file] === hash))) return stays('converted-back')
    const { dir, name } = layout.splitPath(note.path)
    const stem = fold(layout.stemOf(name))
    const near = picture.archivesByFolder.get(fold(dir)) ?? []
    const stemOf = (item) => fold(layout.stemOf(layout.splitPath(item.path).name))
    const own = near.filter((item) => stemOf(item).replace(LABELLED, '') === stem || stemOf(item).startsWith(`${stem} (konflikt `) || stemOf(item) === stem)
    if (own.some((item) => passing(picture.contents.head(item.file).error))) return stays('not-readable-now')
    const kind = kindOf(picture, note)
    for (const item of own) if ((kind === 'famd' || kindOf(picture, item) === kind) && await holds(picture, item, entries)) return { result: 'already-there', to: item.path }
    if (kind === 'famd') {
      const owner = await ownerOfInk(picture, note)
      if (owner?.code === null) return stays('not-readable-now')
      if (owner?.code === 'belongs') return { result: 'joins', to: owner.to }
      if (owner && owner.code !== 'own-page') return stays({ 'damaged-ink': 'damaged', 'note-unreadable': 'note-not-readable' }[owner.code] ?? 'unclear-whose-ink', owner.to ? { to: owner.to } : {})
    }
    const same = own.find((item) => stemOf(item) === stem && kindOf(picture, item) === kind)
    if (same) return { result: 'kept-beside', to: same.path }
    const before = (picture.families.get(note.family) ?? []).some((item) => item !== note && (item.form === 'archive' || RANK.indexOf(item.extension) < RANK.indexOf(note.extension)))
    return { result: 'imported', ...(before ? { otherName: true } : {}) }
  }
  /** Handwriting on a PDF that is not here, beside a text it is no drawing of: it waits, and the text goes alone. */
  const waitingInk = (picture, note) => {
    if (!note.companion || note.extension === '.pdf') return false
    const ink = picture.contents.ink(note.companion)
    if (!ink.onPdf) return false
    try { return !famdMirrorsMarkdown(ink.body, readBytes(note.file.place, 4 * MB).bytes.toString('utf8')) } catch { return false }
  }

  return [
    {
      name: 'backups', slow: true, about: 'What is kept of earlier versions and whether it is still there: histories, the old files of conversions and imports, work that could not be saved, what the sync removed, the trash. verify: also compares every old file with the checksum written down for it, and goes on with cursor.',
      params: { verify: { type: 'boolean', about: 'Read the old files of conversions and imports and compare their checksums.' }, limit: LIMIT(100), cursor: CURSOR, names: NAMES },
      async run(ctx) {
        const { args, names } = ctx
        const picture = await ctx.picture()
        const { conversions, left } = picture
        const root = rootOf(picture.root)
        const shown = ({ note, file, ...item }) => ({ ...(note ? { note: names.path(note) } : {}), ...(file ? { file: names.old(file) } : {}), ...item })
        if (args.verify) {
          const recorded = readRecorded(picture.root, conversions.backups)
          const from = args.cursor === undefined ? 0 : Number(/^o(\d{1,7})$/u.exec(args.cursor)?.[1] ?? NaN)
          if (Number.isNaN(from)) throw new AuditError('bad-request', 'cursor: not from this tool')
          const problems = []
          const places = []
          let bytes = 0
          let notRead = 0
          let at = from
          // One in every call, however slow the disk is.
          for (; at < recorded.length && problems.length < args.limit && (at === from || !ctx.late()); at += 1) {
            const { run, note, file, at: where, sha256: expected } = recorded[at]
            let code = null
            try {
              const place = root.at(where)
              const { bytes: held } = readBytes(place, store.MAX_ARCHIVE_BYTES)
              bytes += held.length
              if (sha256(held) !== expected) code = 'backup-changed'
            } catch (error) { const word = wordOf(error); if (word === 'gone') code = 'backup-missing'; else notRead += 1 }
            if (code) { problems.push(shown({ note, file, code, run })); places.push(`o${at + 1}`) }
          }
          const more = at < recorded.length
          return { complete: !more && !notRead, rows: 'problems', cursors: places, next: more ? `o${at}` : null, data: { recorded: recorded.length, before: from, compared: at - from - notRead, bytes, ...(notRead ? { notRead } : {}), codes: count(problems, (item) => item.code), problems } }
        }
        const history = readHistory(picture.root, ctx.late)
        const removed = ctx.profile.at(`sync/removed/${vaultIdOf(ctx.config.root)}`)
        const days = (at) => (at ? Math.floor((ctx.now - Date.parse(at)) / 86_400_000) : null)
        const runs = conversions.backups.map(({ run, kind, createdAt, finishedAt, files, bytes, leaving, error }) => ({ run, kind, createdAt, ageDays: days(createdAt), finished: Boolean(finishedAt ?? conversions.runs.find((item) => item.run === run)?.finishedAt), files, bytes, ...(leaving ? { notPutBack: leaving } : {}), ...(error ? { error } : {}) }))
        return { complete: whole(picture) && history.complete, ...page(history.problems.map(shown), args, 'problems', {
          history: history.total, oldFiles: { runs: runs.length, files: runs.reduce((sum, run) => sum + run.files, 0), bytes: runs.reduce((sum, run) => sum + run.bytes, 0), last: runs.sort((a, b) => ((a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1)).slice(0, 50) },
          unsaved: { batches: left.unsaved.length, items: left.unsaved.reduce((sum, batch) => sum + (batch.items ?? 0), 0), ...sizeOf(ctx.profile.at('unsaved'), ctx.late) },
          removedBySync: { rounds: picture.sync?.removedRounds ?? 0, ...sizeOf(removed, ctx.late) }, undoOfDelete: sizeOf(ctx.profile.at('undo-trash'), ctx.late),
          notChecked: [{ check: 'history', why: 'only-size' }, { check: 'old-files', why: 'needs-verify', next: { tool: 'backups', args: { verify: true } } }],
        }) }
      },
    },
    {
      name: 'check_import', slow: true, about: 'What the importer would do with every note in the old format, and why: imported, joins a note that is there, already there, kept beside another version, or stays. A forecast from the files; nothing is imported or written.',
      params: { limit: LIMIT(100), cursor: CURSOR, names: NAMES },
      async run(ctx) {
        const { args, names } = ctx
        const picture = await ctx.picture({ fresh: args.cursor === undefined })
        const all = [...picture.notes.values()].filter((note) => note.form === 'loose').sort((left, right) => (left.path < right.path ? -1 : 1))
        let from = 0
        if (args.cursor !== undefined) { from = all.findIndex((note) => names.path(note.path) === args.cursor) + 1; if (!from) throw new AuditError('not-found', 'cursor: this note is not there any more. Start again without it.') }
        const reverted = readReverted(picture.root)
        const rows = []
        const cursors = []
        for (const note of all.slice(from)) {
          if (rows.length >= args.limit || (rows.length && ctx.late())) break
          const waits = waitingInk(picture, note)
          const outlook = await outlookOf(picture, waits ? { ...note, companion: null, size: note.file.size, mtimeMs: note.file.mtimeMs } : note, reverted)
          rows.push({ note: names.path(note.path), kind: kindOf(picture, note), ...(note.companion ? { handwritingBeside: true } : {}), ...outlook, ...(outlook.to ? { to: names.path(outlook.to) } : {}), ...(waits ? { handwriting: 'waits-for-its-pdf' } : {}) })
          cursors.push(names.path(note.path))
        }
        const more = from + rows.length < all.length
        const { runs } = picture.conversions
        const holdUp = [...(picture.settings.experimentalFanoteFormat === true ? [] : ['format-switched-off']), ...(runs.some((run) => (run.undoStartedAt ? !run.undoneAt && !run.undoGivenUpAt : !run.finishedAt && !run.undoneAt)) ? ['conversion-open'] : [])]
        return { complete: !more && !picture.truncated, rows: 'notes', cursors, next: more ? cursors.at(-1) : null, data: {
          oldNotes: all.length, before: from, ...(holdUp.length ? { nothingIsImportedNow: holdUp } : {}), results: count(rows, (row) => row.result), reasons: count(rows.filter((row) => row.reason), (row) => row.reason),
          notChecked: [...(unseen(picture).notChecked ?? []), { check: 'shares-of-this-account', why: 'only-the-app-knows' }, { check: 'size-limit-of-the-server', why: 'only-the-app-knows' }, { check: 'open-notes', why: 'only-the-app-knows' }, { check: 'may-write-there', why: 'would-need-a-write' }], notes: rows,
        } }
      },
    },
  ]
}
