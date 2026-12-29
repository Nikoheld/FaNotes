'use strict'

// Tools for the old files: what is kept of earlier versions and whether it is still whole, and what the importer would do
// with files in the old format. The importer itself is not asked: already its look at the vault tidies up after a crash.

const { createHash } = require('node:crypto')
const { AuditError } = require('./core.cjs')
const { isObject, listDir, passing, readBytes, readJson, rootOf, sizeOf, statOf, wordOf } = require('./readonly.cjs')
const { inVault, readRecorded, readReverted } = require('./readers/conversions.cjs')
const { time, vaultIdOf } = require('./readers/profile.cjs')
const { sha256 } = require('./readers/vault.cjs')
const { kindOf } = require('./vault-audit.cjs')
const { LABELS, claimsInk, famdProblem, fold, hasTypedText, pdfProblem, sameEntry } = require('../fanote-import.cjs')
const { containsHandwriting, planCompanion, sameTyped } = require('../fanote-companion.cjs')
const { parseFamd } = require('../famd.cjs')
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

  /** The archives in the folder with a name that a note called `stem` can have got (archivesNamed of the importer). */
  const namedLike = (picture, dir, stem, kind) => (picture.archivesByFolder.get(fold(dir)) ?? []).filter((item) => {
    const own = fold(item.path)
    const start = fold(`${dir}${stem}`)
    const label = own.startsWith(start) ? own.slice(start.length, -layout.FANOTE_EXTENSION.length) : null
    return (label === '' || LABELS[kind].test(label ?? 'x')) && kindOf(picture, item) === kind
  })

  /**
   * Whose handwriting without a file of its own is, by the importer's rules (noteOfCompanion and joinFor; docs/FANOTE_FORMAT.md
   * 11.6). Null: nobody's, so it becomes a note of its own. `beside`: a text stands beside it that it is no drawing of, so
   * only a PDF can have it.
   */
  const inkOutlook = async (picture, file, loose, beside = false) => {
    const { contents, conversions } = picture
    const { dir, name } = layout.splitPath(file)
    const stem = layout.stemOf(name)
    const plain = `${dir}${stem}${layout.FANOTE_EXTENSION}`
    const near = picture.archivesByFolder.get(fold(dir)) ?? []
    const stays = (reason, item = null) => ({ result: 'stays', reason, ...(item ? { to: item.path } : {}) })
    const archiveAt = (at) => near.find((item) => item.path === at) ?? (picture.notes.get(at)?.form === 'archive' ? picture.notes.get(at) : undefined)
    const usable = (item) => { const head = contents.head(item.file); return !head.error && !head.newer }
    const busy = (item) => Math.abs(picture.now - item.file.mtimeMs) < QUIET_MS
    const text = loose.toString('utf8')
    const { payload } = parseFamd(text, { unpack: false })
    const records = [
      ...conversions.items.filter((item) => item.state === 'removed').map((item) => ({ ...item, ...conversions.runs.find((run) => run.run === item.run) })),
      ...conversions.backups.flatMap((run) => run.imported.map((item) => ({ ...item, startedAt: run.createdAt, finishedAt: run.finishedAt }))),
    ].filter((item) => { const from = layout.splitPath(item.from); return item.to && from.dir === dir && layout.stemOf(from.name) === stem })
    const pdfs = records.filter((item) => /\.pdf$/iu.test(item.from))

    const intoText = async (item) => {
      if (busy(item)) return stays('changed-just-now', item)
      const [markdown, held] = await contents.entriesOf(item.file, [layout.ENTRY.noteMd, layout.ENTRY.noteFamd])
      let plan
      try { plan = planCompanion({ loose, held: held === null ? null : Buffer.from(held), markdown: Buffer.from(markdown ?? '') }) } catch { return stays('damaged', item) }
      return { result: plan.copy ? 'kept-beside' : plan.next ? 'joins' : 'already-there', to: item.path }
    }
    const intoPdf = async () => {
      const begun = Date.parse(payload?.ink?.createdAt)
      const certain = []
      let open = null
      for (const at of new Set([...pdfs.map((item) => item.to), plain, ...namedLike(picture, dir, stem, 'pdf').map((item) => item.path)])) {
        const item = archiveAt(at)
        if (!item || kindOf(picture, item) !== 'pdf') continue
        const { entries } = contents.head(item.file)
        if (Object.hasOwn(entries, layout.ENTRY.noteFamd)) {
          // Other handwriting: replaced when it is the one this device put there and the file contains all of it.
          const held = String((await contents.entriesOf(item.file, [layout.ENTRY.noteFamd]))[0] ?? '')
          if (hasTypedText(text) && !sameTyped(text, held)) continue
          open = item
          if (pdfs.some((from) => from.to === at && from.sha256 && from.sha256 === entries[layout.ENTRY.documentPdf]?.sha256) && containsHandwriting(text, held)
            && readRecorded(picture.root, conversions.backups).some((item) => item.file === file && item.sha256 === entries[layout.ENTRY.noteFamd].sha256)) certain.push(item)
          continue
        }
        open = item
        if (pdfs.some((from) => from.to === at && from.sha256 && from.sha256 === entries[layout.ENTRY.documentPdf]?.sha256
          && (payload?.pdfFrame || (begun >= Date.parse(from.startedAt) - 60_000 && begun <= (from.finishedAt ? Date.parse(from.finishedAt) : Infinity))))) certain.push(item)
      }
      if (certain.length !== 1) return open ? stays('unclear-whose-ink', open) : null
      return busy(certain[0]) ? stays('changed-just-now', certain[0]) : { result: 'joins', to: certain[0].path }
    }

    try {
      if (beside) return await intoPdf()
      // Its text went into an archive of another name.
      for (const { from, to } of records) {
        const item = /\.(?:md|markdown)$/iu.test(from) && fold(to) !== fold(plain) ? archiveAt(to) : null
        if (!item || kindOf(picture, item) !== 'markdown' || !usable(item)) continue
        const [markdown] = await contents.entriesOf(item.file, [layout.ENTRY.noteMd])
        if (markdown !== null && claimsInk(text, markdown)) return await intoText(item)
      }
      for (const item of namedLike(picture, dir, stem, 'markdown')) {
        if (fold(item.path) === fold(plain) || !usable(item)) continue
        const [markdown] = await contents.entriesOf(item.file, [layout.ENTRY.noteMd])
        if (markdown !== null && claimsInk(text, markdown)) return await intoText(item)
      }
      const typed = archiveAt(plain)
      if (!typed) return await intoPdf()
      const kind = kindOf(picture, typed)
      if (!kind || (kind === 'markdown' && !usable(typed))) return stays('note-not-readable', typed)
      if (kind !== 'markdown') return await intoPdf()
      const [markdown] = await contents.entriesOf(typed.file, [layout.ENTRY.noteMd])
      if (!claimsInk(text, markdown ?? '')) {
        const pdf = await intoPdf()
        if (pdf && pdf.reason !== 'unclear-whose-ink') return pdf
        if (payload?.pdfFrame && pdfs.some((item) => archiveAt(item.to))) return pdf
        if (payload?.pdfFrame || pdfs.length || namedLike(picture, dir, stem, 'pdf').length) return stays('unclear-whose-ink', typed)
      }
      return await intoText(typed)
    } catch (error) { return stays(passing(wordOf(error)) ? 'not-readable-now' : 'note-not-readable') }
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
      const ink = await inkOutlook(picture, note.path, entries.get(layout.ENTRY.noteFamd))
      if (ink) return ink
    }
    const same = own.find((item) => stemOf(item) === stem && kindOf(picture, item) === kind)
    if (same) return { result: 'kept-beside', to: same.path }
    const before = (picture.families.get(note.family) ?? []).some((item) => item !== note && (item.form === 'archive' || RANK.indexOf(item.extension) < RANK.indexOf(note.extension)))
    return { result: 'imported', ...(before ? { otherName: true } : {}) }
  }
  /** Handwriting on a PDF that is not here or was converted, beside a text it is no drawing of: it waits, and the text goes alone. */
  const waitingInk = (picture, note) => {
    if (!note.companion || note.extension === '.pdf') return false
    const ink = picture.contents.ink(note.companion)
    const { dir, name } = layout.splitPath(note.path)
    const stem = layout.stemOf(name)
    const converted = () => picture.conversions.items.some(({ from, to, state }) => state === 'removed' && to && from === `${dir}${stem}.pdf`)
      || picture.conversions.backups.some((run) => run.imported.some(({ from, to }) => to && from === `${dir}${stem}.pdf`)) || namedLike(picture, dir, stem, 'pdf').length > 0
    if (!ink.framed && (ink.body?.trim() || !converted())) return false
    try { return !claimsInk(readBytes(note.companion.place, store.MAX_ARCHIVE_BYTES).bytes.toString('utf8'), readBytes(note.file.place, 4 * MB).bytes.toString('utf8')) } catch { return false }
  }

  /** What becomes of that handwriting: the PDF may be here, inside an archive. */
  const waitingFor = async (picture, note, names) => {
    try {
      const ink = await inkOutlook(picture, note.companion.path, readBytes(note.companion.place, store.MAX_ARCHIVE_BYTES).bytes, true)
      if (ink?.result === 'joins') return { handwriting: 'joins', handwritingTo: names.path(ink.to) }
    } catch { /* Not now: it waits. */ }
    return { handwriting: 'waits-for-its-pdf' }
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
          rows.push({ note: names.path(note.path), kind: kindOf(picture, note), ...(note.companion ? { handwritingBeside: true } : {}), ...outlook, ...(outlook.to ? { to: names.path(outlook.to) } : {}), ...(waits ? await waitingFor(picture, note, names) : {}) })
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
