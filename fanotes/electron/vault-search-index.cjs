'use strict'

/**
 * Vault search index (main process).
 *
 * One compact record per searchable document (a note, a PDF note with its OCR text, a library drawing). The
 * record holds the folded (lower-cased) search text once, as a UTF-8 Buffer outside the JS heap; the original
 * text is never kept. Excerpts and handwriting anchors for the shown hits (at most 250) are built by reading
 * their source files again, through a small LRU. Files are read when their fingerprint (size + mtime, plus the
 * companion `.famd` and the OCR sidecar of a PDF) changes. A query is a byte scan over the buffers, sliced so
 * the main process keeps serving other IPC calls, and a newer query from the same caller supersedes an older
 * one that is still running. The index is saved to disk (gzip, one JSON line per record) so the first search
 * after a start needs no file reads, only a validation walk.
 *
 * Public API (the only surface other main-process code should use, e.g. an OS search exporter):
 *
 *   createVaultSearchIndex(deps)            see `deps` below
 *   index.search(query, { supersede })      -> Promise<SearchHit[]>  (same hits as the former handler)
 *   index.documents()                       -> Iterable<IndexedDocument>, a live view of the current records
 *   index.whenReady()                       -> Promise<void>, resolves once the persisted index is loaded and
 *                                              one validation walk finished (never rejects)
 *   index.markDirty(relativePaths?)         call after any change to the vault (own writes, watcher events)
 *   index.subscribe(listener)               listener({ added, changed, removed }) with record keys after a
 *                                           refresh that changed something; returns an unsubscribe function
 *   index.stats()                           { records, bytes, validatedAt, loadedFromDisk }
 *   index.dispose()                         stops timers and drops the records
 *
 * IndexedDocument: { key, kind: 'note' | 'drawing', relativePath, title, foldedText(), readText() }
 *   `key` is stable (`note:<relativePath>` or `drawing:<id>`). `foldedText()` is the lower-cased search text
 *   (path, note text, OCR text, handwriting transcript) decoded from the index on demand. `readText()` reads the
 *   source again and resolves the readable text (markdown plus OCR text and transcript, no position prefixes).
 *
 * deps:
 *   root, persistPath (optional file path for the saved index)
 *   listFiles()            -> [{ relativePath, absolutePath, info: { size, mtimeMs }, kind: 'markdown' | 'pdf' | 'stat-only' }]
 *                             ('stat-only' entries are never indexed; they only feed companion fingerprints)
 *   readNote(file)         -> { content, inkTranscript, ownerIds[], textFields?: [{ id, text }], inkKey, readKey } | null   (null = unreadable, skipped)
 *                             `inkKey` names ink this device has no reading of yet; the record is made
 *                             again once `listReadings` has it (see ink-readings.cjs). `readKey`: the reading
 *                             the transcript came from. `ink`: the note's ink
 *                             `partial: true`: the note's companion could not be read now, so its handwriting and text boxes are missing
 *   listReadings()         -> { has(inkKey) }   (optional)
 *   listPdfSidecars()      -> Map<relativePath, fingerprint string>            (OCR sidecar state per PDF)
 *   companionPath(rel)     -> relative path of the companion `.famd` or null
 *   fellowPaths(rel)       -> optional: the paths of the PDF or the typed notes that share its name
 *   isShadowedFamd(rel, has) -> true when a `.famd` is only the companion of another listed note
 *   listDrawings()         -> [{ id, fingerprint }]
 *   readDrawing(id)        -> { title, dataRelativePath, transcript, inkKey, readKey } | null
 *   titleOf(file)          -> display title of a note
 *   rereadMs               (tests) time after which a note that could not be read completely is tried again
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const stream = require('node:stream')
const zlib = require('node:zlib')
const readline = require('node:readline')
const path = require('node:path')
const { germanIndexOf, germanSearchExpression } = require('./german-search.cjs')
const { SEARCH_READER_VERSION } = require('./ink-readings.cjs')
const { inkAnchorForQuery, noteSearchExcerpt, readableTranscript, createExcerpt } = require('./search-ink.cjs')

// v2: with the text boxes of a note. A v1 index is taken over: it answers at once, and its notes are read again one after the
// other in the background (`old` marks the ones still to do).
const FORMAT = 'fanotes-vault-search-index-v2'
const OLD_FORMAT = 'fanotes-vault-search-index-v1'
/** Pause between two notes of that background pass, and after how many notes it is saved: an app closed early goes on from there. */
const UPGRADE_PAUSE_MS = 5
const UPGRADE_SAVE_EVERY = 1000
/** The background reader saves the index once for so many pages; what a closed app loses is made again from the readings. */
const READINGS_PER_SAVE = 200
const MAX_SEARCH_RESULTS = 250
const SLICE_MS = 6
const READ_CONCURRENCY = 8
/** Background revalidation when nothing marked the index dirty (a missed watcher event must not live forever). */
const REVALIDATE_MS = 8000
const SAVE_DELAY_MS = 4000
/** How often the background reader looks for changed notes. */
const CHANGES_MS = 60_000
/** A note that could not be read completely is tried again by the first refresh after this time. */
const REREAD_MS = 60_000
/** Source texts kept for excerpt building (characters); the shown hits of consecutive keystrokes overlap. */
const SOURCE_CACHE_CHARS = 3_000_000
const NO_OWNERS = Object.freeze([])

const collator = new Intl.Collator('de')
const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))
const lower = (text) => text.toLocaleLowerCase('de-DE')

/**
 * Matcher over UTF-8 buffers for one lowered query; same hits and counts as `germanIndexOf` / `germanCount` on
 * the decoded text (UTF-8 is self-synchronizing, so a byte match is a character match). A query without German
 * variants is a literal `Buffer#indexOf`; otherwise the expression runs on the latin1 view of the bytes, with
 * the query's own bytes in the pattern.
 */
const bufferMatcher = (needleLower) => {
  const variant = /[äöüß]|ss|[aou]e/u.test(needleLower)
  if (!variant) {
    const needle = Buffer.from(needleLower, 'utf8')
    return {
      first: (buffer) => buffer.indexOf(needle),
      count: (buffer) => {
        let count = 0
        let at = buffer.indexOf(needle)
        while (at !== -1) {
          count += 1
          at = buffer.indexOf(needle, at + needle.length)
        }
        return count
      },
    }
  }
  const source = Buffer.from(germanSearchExpression(needleLower).source, 'utf8').toString('latin1')
  const expression = new RegExp(source, 'g')
  return {
    first: (buffer) => {
      expression.lastIndex = 0
      return expression.exec(buffer.toString('latin1'))?.index ?? -1
    },
    count: (buffer) => {
      const text = buffer.toString('latin1')
      expression.lastIndex = 0
      let count = 0
      while (expression.exec(text)) count += 1
      return count
    },
  }
}

const createVaultSearchIndex = (deps) => {
  /** @type {Map<string, any>} */
  let records = new Map()
  let order = []
  let owners = new Map()
  let dirty = true
  let validatedAt = 0
  let refreshing = null
  let loadedFromDisk = false
  let saveTimer = null
  let disposed = false
  let changedSinceSave = false
  let indexReads = 0
  const listeners = new Set()
  const latest = new Map()

  // Source texts of recently shown hits (excerpts need the original text, which the index does not keep).
  const sources = new Map()
  let sourceChars = 0
  const rememberSource = (record, value) => {
    const size = (value.content?.length ?? 0) + (value.transcript?.length ?? 0) + (value.boxes ?? []).reduce((sum, box) => sum + box.text.length, 0) + 64
    if (size > SOURCE_CACHE_CHARS / 2) return
    sources.set(record.key, { fingerprint: record.fingerprint, value, size })
    sourceChars += size
    for (const [key, entry] of sources) {
      if (sourceChars <= SOURCE_CACHE_CHARS) break
      sources.delete(key)
      sourceChars -= entry.size
    }
  }
  const sourceOf = async (record) => {
    const cached = sources.get(record.key)
    if (cached && cached.fingerprint === record.fingerprint) {
      sources.delete(record.key)
      sources.set(record.key, cached)
      return cached.value
    }
    let value = null
    let partial = false
    if (record.kind === 'note') {
      const read = await deps.readNote(record.file)
      partial = Boolean(read?.partial)
      if (read) value = { content: read.content ?? '', transcript: read.inkTranscript ?? '', boxes: read.textFields ?? [] }
    } else {
      const read = await deps.readDrawing(record.id)
      if (read) value = { transcript: read.transcript ?? '', title: read.title }
    }
    if (value && !partial) rememberSource(record, value)
    return value
  }

  const forgetSource = (key) => {
    sourceChars -= sources.get(key)?.size ?? 0
    sources.delete(key)
  }

  const emit = (change) => {
    for (const listener of listeners) {
      try { listener(change) } catch { /* a listener must not break indexing */ }
    }
  }

  /** What `deps.readNote` needs to read the note again. `fanote`: it is in an archive, and what is in there. */
  const fileOf = ({ relativePath, absolutePath, kind, info, fanote }) => ({ relativePath, absolutePath, kind, info: { size: info.size, mtimeMs: info.mtimeMs }, ...(fanote ? { fanote } : {}) })

  const noteRecord = (file, fingerprint, read) => {
    const base = { key: `note:${file.relativePath}`, kind: 'note', relativePath: file.relativePath, fingerprint }
    if (!read) return { ...base, skip: true }
    const own = Buffer.from(lower(`${file.relativePath}\n${read.content ?? ''}\n`), 'utf8')
    const companion = Buffer.from(lower(`${readableTranscript(read.inkTranscript ?? '')}${(read.textFields ?? []).map((box) => `\n${box.text}`).join('')}`), 'utf8')
    return {
      ...base,
      title: deps.titleOf(file),
      file: fileOf(file),
      ownerIds: read.ownerIds?.length ? read.ownerIds : NO_OWNERS,
      ...(read.inkKey ? { inkKey: read.inkKey } : {}),
      ...(read.readKey ? { readKey: read.readKey } : {}),
      // `own`: where the text of the note ends and that of its companion begins. (The text of a PDF note is from both.)
      ...(file.kind === 'pdf' ? {} : { own: own.length }),
      buffer: Buffer.concat([own, companion]),
    }
  }

  /** What a record knows about its ink, apart from the words. */
  const inkState = ({ inkKey, readKey, inkOld }) => ({ ...(inkKey ? { inkKey } : {}), ...(readKey ? { readKey } : {}), ...(inkOld ? { inkOld } : {}) })

  /** The record of a changed note. What cannot be read now (a busy file, a busy companion) stays as it was known, and is read again later. */
  const refreshedRecord = (file, fingerprint, read, known) => {
    const next = noteRecord(file, fingerprint, read)
    if (read && !read.partial) return next
    const retryAt = Date.now() + (deps.rereadMs ?? REREAD_MS)
    if (!known?.buffer) return read ? { ...next, retryAt } : next
    if (!read) return { ...known, fingerprint, retryAt }
    return {
      ...next,
      ...(known.old ? { old: true } : {}),
      // Its handwriting is that of `known`: the reading stays in use, and ink still to be read is not forgotten.
      ...inkState(known),
      ownerIds: [...new Set([...next.ownerIds, ...known.ownerIds])],
      own: next.buffer.length,
      buffer: Buffer.concat([next.buffer, known.buffer.subarray(known.own ?? 0)]),
      retryAt,
    }
  }

  const drawingRecord = (entry, read) => {
    const base = { key: `drawing:${entry.id}`, kind: 'drawing', id: entry.id, fingerprint: entry.fingerprint }
    if (!read) return { ...base, skip: true }
    return {
      ...base,
      title: read.title,
      dataRelativePath: read.dataRelativePath,
      buffer: Buffer.from(lower(`${read.title}\n${readableTranscript(read.transcript ?? '')}`), 'utf8'),
      ...(read.inkKey ? { inkKey: read.inkKey } : {}),
      ...(read.readKey ? { readKey: read.readKey } : {}),
    }
  }

  const runPool = async (jobs) => {
    let next = 0
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next]
        next += 1
        await job()
      }
    }
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, jobs.length) }, worker))
  }

  const refreshOnce = async () => {
    dirty = false
    const [files, sidecars, drawings, readings] = await Promise.all([deps.listFiles(), deps.listPdfSidecars(), deps.listDrawings(), deps.listReadings?.()])
    // A note that could not be read completely waits for its time, also when a reading of its ink came.
    const current = (known, fingerprint) => Boolean(known) && known.fingerprint === fingerprint &&
      (known.retryAt ? known.retryAt > Date.now() : !(known.inkKey && readings?.has(known.inkKey)))
    const byPath = new Map(files.map((file) => [file.relativePath, file]))
    const next = new Map()
    const nextOrder = []
    const jobs = []
    const change = { added: [], changed: [], removed: [] }
    const stat = (file) => (file ? `${file.info.size}:${Math.round(file.info.mtimeMs)}` : '-')
    for (const file of files) {
      if (file.kind === 'stat-only') continue
      if (deps.isShadowedFamd(file.relativePath, (candidate) => byPath.has(candidate))) continue
      const companion = deps.companionPath(file.relativePath)
      // Whose the `.famd` is changes with the other note or PDF of its name (docs/FANOTE_FORMAT.md 11.3).
      const fellows = companion && byPath.has(companion) ? (deps.fellowPaths?.(file.relativePath) ?? []).filter((other) => byPath.has(other)).map((other) => `|${stat(byPath.get(other))}`).join('') : ''
      const fingerprint = file.kind === 'pdf'
        ? `${stat(file)}|${stat(companion ? byPath.get(companion) : null)}|${sidecars.get(file.relativePath) ?? '-'}${fellows}`
        : `${stat(file)}|${companion ? stat(byPath.get(companion)) : '-'}${fellows}`
      const key = `note:${file.relativePath}`
      const known = records.get(key)
      if (current(known, fingerprint)) {
        // As listed now: an index saved by an earlier version does not know that the note is in an archive.
        if (known.file) known.file = fileOf(file)
        next.set(key, known)
        nextOrder.push(known)
        continue
      }
      const slot = { key }
      next.set(key, slot)
      nextOrder.push(slot)
      change[known ? 'changed' : 'added'].push(key)
      forgetSource(key)
      jobs.push(async () => { indexReads += 1; Object.assign(slot, refreshedRecord(file, fingerprint, await deps.readNote(file), known)) })
    }
    const drawingSlots = []
    for (const entry of drawings) {
      const key = `drawing:${entry.id}`
      const known = records.get(key)
      if (current(known, entry.fingerprint)) {
        next.set(key, known)
        drawingSlots.push(known)
        continue
      }
      const slot = { key }
      next.set(key, slot)
      drawingSlots.push(slot)
      change[known ? 'changed' : 'added'].push(key)
      forgetSource(key)
      jobs.push(async () => { indexReads += 1; Object.assign(slot, drawingRecord(entry, await deps.readDrawing(entry.id))) })
    }
    for (const key of records.keys()) if (!next.has(key)) change.removed.push(key)
    await runPool(jobs)
    records = next
    order = [...nextOrder, ...drawingSlots]
    rebuildOwners()
    validatedAt = Date.now()
    if (change.added.length || change.changed.length || change.removed.length) {
      changedSinceSave = true
      scheduleSave()
      emit(change)
    }
  }

  /** Drawings point at the first note (in listing order) that embeds them. */
  const rebuildOwners = () => {
    owners = new Map()
    for (const record of order) {
      if (record.kind !== 'note' || !record.ownerIds?.length) continue
      for (const id of record.ownerIds) if (!owners.has(id)) owners.set(id, record.relativePath)
    }
  }

  /** The copy of a page's ink in the asset folder stays when its note is deleted. Nothing can be opened for it, so it is no hit and is not read. */
  const isOrphan = (record) => record.kind === 'drawing' && !owners.has(record.id)

  // --- handwriting ---------------------------------------------------------------------------------------
  const unreadable = new WeakSet()
  let renewals = 0
  /** Puts what was read now in the place of what the record had. True when its words changed. */
  const replace = (record, next) => {
    const changed = !next.buffer.equals(record.buffer)
    for (const field of ['old', 'inkOld', 'inkKey', 'readKey', 'retryAt']) delete record[field]
    Object.assign(record, next)
    forgetSource(record.key)
    return changed
  }

  /** Makes one record again from its files: its ink was read, or the index is from before the readings (`inkOld`). */
  const renew = async (record) => {
    let next = null
    try {
      indexReads += 1
      const read = record.kind === 'note' ? await deps.readNote(record.file) : await deps.readDrawing(record.id)
      // A busy companion: taking this would drop the handwriting and the text boxes the record has.
      if (read && !read.partial) next = record.kind === 'note' ? noteRecord(record.file, record.fingerprint, read) : drawingRecord(record, read)
    } catch { /* handled below */ }
    // Changed or deleted meanwhile: a refresh reads it. Not readable now: it keeps what it had.
    if (disposed || records.get(record.key) !== record) return
    if (!next) {
      unreadable.add(record)
      if (record.kind === 'note') record.retryAt = Date.now() + (deps.rereadMs ?? REREAD_MS)
      return
    }
    const changed = replace(record, next)
    changedSinceSave = true
    renewals += 1
    if (renewals % READINGS_PER_SAVE === 0) scheduleSave()
    if (changed) emit({ added: [], changed: [record.key], removed: [] })
  }

  /** `readings` has the reading of this ink now: the notes with it are found by its words from here on. */
  const readingSaved = async (inkKey) => {
    for (const record of order) if (record.inkKey === inkKey) await renew(record)
  }

  /** The names of all readings the notes and drawings of the vault use now. */
  const readKeys = async () => {
    await whenReady()
    if (dirty) await refresh()
    const used = new Set()
    for (const record of [...order]) {
      if (record.inkOld) {
        await renew(record)
        await yieldToLoop()
      }
      if (record.readKey) used.add(record.readKey)
    }
    return used
  }

  /**
   * A note or drawing whose ink this device has not read (`{ inkKey, read() }`), `{ more: true }` when only a part of
   * the index was looked at, null when everything is read. `skip(inkKey)`: ink that could not be read.
   */
  const nextUnread = async (skip = () => false, most = 20) => {
    await whenReady()
    // Notes that came or changed; not after every page, because it looks at every file of the vault.
    if (dirty && Date.now() - validatedAt > CHANGES_MS) await refresh()
    const readings = await deps.listReadings?.()
    let left = most
    for (const record of [...order]) {
      if (disposed) return null
      if (!record.buffer || unreadable.has(record) || isOrphan(record)) continue
      if (record.inkOld || (record.inkKey && readings?.has(record.inkKey))) {
        if (!left) return { more: true }
        left -= 1
        await renew(record)
        await yieldToLoop()
      }
      if (record.inkKey && !record.inkOld && !skip(record.inkKey)) {
        return { inkKey: record.inkKey, read: () => (record.kind === 'note' ? deps.readNote(record.file) : deps.readDrawing(record.id)) }
      }
    }
    scheduleSave()
    return null
  }

  const refresh = () => {
    if (!refreshing) {
      refreshing = refreshOnce()
        .catch(() => { dirty = true })
        .finally(() => { refreshing = null })
    }
    return refreshing
  }

  // --- persistence ---------------------------------------------------------------------------------------
  const scheduleSave = () => {
    if (!deps.persistPath || saveTimer || disposed) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      void save().catch(() => {})
    }, SAVE_DELAY_MS)
    saveTimer.unref?.()
  }

  const save = async () => {
    if (!deps.persistPath || !changedSinceSave) return
    changedSinceSave = false
    const target = deps.persistPath
    const temporary = `${target}.${process.pid}.tmp`
    await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    const output = fs.createWriteStream(temporary, { mode: 0o600 })
    const gzip = zlib.createGzip({ level: 3 })
    gzip.pipe(output)
    const finished = new Promise((resolve, reject) => { output.on('finish', resolve); output.on('error', reject); gzip.on('error', reject) })
    const write = async (value) => {
      if (!gzip.write(`${JSON.stringify(value)}\n`)) await new Promise((resolve) => gzip.once('drain', resolve))
    }
    let sliceStart = performance.now()
    await write({ format: FORMAT, root: deps.root, reader: SEARCH_READER_VERSION })
    for (const record of order) {
      if (record.skip || !record.buffer) continue
      const { buffer, ...rest } = record
      await write({ ...rest, text: buffer.toString('utf8') })
      if (performance.now() - sliceStart > SLICE_MS) { await yieldToLoop(); sliceStart = performance.now() }
    }
    gzip.end()
    await finished
    await fsp.rename(temporary, target)
  }

  const load = async () => {
    if (!deps.persistPath) return
    try {
      await fsp.access(deps.persistPath)
      const gunzip = zlib.createGunzip()
      // `pipeline` forwards a read or gzip error to `gunzip`, so it surfaces in the loop below.
      stream.pipeline(fs.createReadStream(deps.persistPath), gunzip, () => {})
      const lines = readline.createInterface({ input: gunzip, crlfDelay: Infinity })
      let header = true
      let readerIsOld = false
      let old = false
      const loaded = new Map()
      const loadedOrder = []
      let sliceStart = performance.now()
      for await (const line of lines) {
        if (!line) continue
        const value = JSON.parse(line)
        if (header) {
          if ((value.format !== FORMAT && value.format !== OLD_FORMAT) || value.root !== deps.root) return
          old = value.format === OLD_FORMAT
          // An index of an older reader answers at once; `nextUnread` looks at the ink of its notes one after the other.
          readerIsOld = value.reader !== SEARCH_READER_VERSION
          header = false
          continue
        }
        if ((value.kind !== 'note' && value.kind !== 'drawing') || typeof value.text !== 'string') continue
        value.buffer = Buffer.from(value.text, 'utf8')
        delete value.text
        if (readerIsOld) value.inkOld = true
        if (old && value.kind === 'note') value.old = true
        if (value.kind === 'note' && !value.ownerIds?.length) value.ownerIds = NO_OWNERS
        loaded.set(value.key, value)
        loadedOrder.push(value)
        if (performance.now() - sliceStart > SLICE_MS) { await yieldToLoop(); sliceStart = performance.now() }
      }
      if (header || records.size) return
      records = loaded
      order = loadedOrder
      rebuildOwners()
      loadedFromDisk = true
    } catch {
      // No saved index, or it is damaged: the first validation builds it from the files.
    }
  }

  /** The notes of an index from before the text boxes are read again, one at a time; searches go on meanwhile. */
  const upgrade = async () => {
    let done = 0
    for (const record of order.filter((item) => item.old)) {
      if (disposed) return
      // Changed or deleted meanwhile: a refresh has read it already.
      if (records.get(record.key) !== record || !record.old) continue
      let read = null
      try { read = await deps.readNote(record.file) } catch { /* handled below */ }
      indexReads += 1
      // Not (completely) readable now: it keeps what it had, and the next start tries again.
      if (read && !read.partial && records.get(record.key) === record) {
        const changed = replace(record, noteRecord(record.file, record.fingerprint, read))
        done += 1
        if (changed) emit({ added: [], changed: [record.key], removed: [] })
        if (done % UPGRADE_SAVE_EVERY === 0) { changedSinceSave = true; scheduleSave() }
      }
      await new Promise((resolve) => { setTimeout(resolve, UPGRADE_PAUSE_MS) })
    }
    if (!done || disposed) return
    changedSinceSave = true
    scheduleSave()
  }

  let readyPromise = null
  let loading = null
  const whenReady = () => {
    if (!readyPromise) {
      readyPromise = (async () => {
        loading = load()
        await loading
        await refresh()
      })().catch(() => {})
      void readyPromise.then(upgrade)
    }
    return readyPromise
  }

  const ensureFresh = async () => {
    if (!readyPromise) await whenReady()
    else await readyPromise
    if (refreshing) { await refreshing; return }
    if (dirty) { await refresh(); return }
    // Stale-while-revalidate: nothing reported a change, so answer now and re-check in the background.
    if (Date.now() - validatedAt > REVALIDATE_MS) void refresh()
  }

  // --- search ---------------------------------------------------------------------------------------------
  const buildHit = async (record, matches, query, needle, index) => {
    const source = await sourceOf(record)
    if (record.kind === 'note') {
      const transcript = source?.transcript ?? ''
      // The note's own text first, then its text boxes, then the handwriting.
      const inText = source ? germanIndexOf(lower(source.content), needle) >= 0 : false
      const box = inText ? null : source?.boxes?.find((item) => germanIndexOf(lower(item.text), needle) >= 0) ?? null
      const inkAnchor = transcript && !box ? inkAnchorForQuery(transcript, query) : null
      return {
        relativePath: record.relativePath,
        title: record.title,
        excerpt: box
          ? createExcerpt(box.text, germanIndexOf(lower(box.text), needle), query.length)
          : source
          ? noteSearchExcerpt({ relativePath: record.relativePath, content: source.content, transcript, needle, queryLength: query.length, excerpt: createExcerpt })
          : `Dateiname · ${record.relativePath}`,
        matches,
        kind: 'note',
        ...(box ? { textFieldId: box.id } : {}),
        ...(inkAnchor ? { inkAnchor } : {}),
      }
    }
    const transcript = source?.transcript ?? ''
    const searchable = `${record.title}\n${readableTranscript(transcript)}`
    const at = Math.max(0, germanIndexOf(lower(searchable), needle))
    const notePath = owners.get(record.id)
    const inkAnchor = inkAnchorForQuery(transcript, query)
    return {
      relativePath: record.dataRelativePath,
      title: record.title,
      excerpt: createExcerpt(searchable, at, query.length),
      matches,
      kind: 'drawing',
      drawingId: record.id,
      ...(typeof notePath === 'string' ? { notePath } : {}),
      ...(inkAnchor ? { inkAnchor } : {}),
    }
  }

  /**
   * `options.quick`: the first search after a start. The saved index answers at once, as it was when the app closed; it does not
   * wait for the walk that looks for changed files (seconds in a big vault). [] when nothing was saved. The caller asks again without it.
   */
  const search = async (rawQuery, options = {}) => {
    const query = String(rawQuery ?? '').trim().slice(0, 500)
    if (!query) return []
    const token = Symbol('search')
    if (options.supersede) latest.set(options.supersede, token)
    const superseded = () => Boolean(options.supersede) && latest.get(options.supersede) !== token
    try {
      if (options.quick) {
        void whenReady()
        await loading
      } else await ensureFresh()
      if (superseded()) return []
      const needle = lower(query)
      const matcher = bufferMatcher(needle)
      const hits = []
      let sliceStart = performance.now()
      for (const record of order) {
        if (record.buffer && !isOrphan(record) && matcher.first(record.buffer) >= 0) hits.push({ record, matches: matcher.count(record.buffer) })
        if (performance.now() - sliceStart > SLICE_MS) {
          await yieldToLoop()
          if (superseded()) return []
          sliceStart = performance.now()
        }
      }
      hits.sort((left, right) => right.matches - left.matches || collator.compare(left.record.title, right.record.title))
      const top = hits.slice(0, MAX_SEARCH_RESULTS)
      const out = new Array(top.length)
      let next = 0
      const worker = async () => {
        while (next < top.length && !superseded()) {
          const position = next
          next += 1
          out[position] = await buildHit(top[position].record, top[position].matches, query, needle)
        }
      }
      await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, top.length) }, worker))
      return superseded() ? [] : out
    } finally {
      if (options.supersede && latest.get(options.supersede) === token) latest.delete(options.supersede)
    }
  }

  const decode = (record) => record.buffer.toString('utf8')
  return {
    search,
    whenReady,
    readKeys,
    readingSaved,
    nextUnread,
    markDirty: () => { dirty = true },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    *documents() {
      for (const record of order) {
        if (!record.kind || record.skip || !record.buffer || isOrphan(record)) continue
        yield {
          key: record.key,
          kind: record.kind,
          relativePath: record.kind === 'note' ? record.relativePath : record.dataRelativePath,
          title: record.title,
          foldedText: () => decode(record),
          readText: async () => {
            const source = await sourceOf(record)
            if (!source) return ''
            return record.kind === 'note'
              ? [source.content, readableTranscript(source.transcript), ...(source.boxes ?? []).map((item) => item.text)].filter(Boolean).join('\n')
              : `${record.title}\n${readableTranscript(source.transcript)}`
          },
        }
      }
    },
    stats: () => ({
      records: order.length,
      bytes: order.reduce((sum, record) => sum + (record.buffer?.length ?? 0), 0),
      validatedAt,
      loadedFromDisk,
      /** Files read to (re)build records; excerpt reads for shown hits are not counted. */
      indexReads,
    }),
    /** Test hook: write the saved index now. */
    flush: async () => { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null } await save() },
    dispose: () => {
      disposed = true
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = null
      listeners.clear()
      records = new Map()
      order = []
      owners = new Map()
      sources.clear()
      sourceChars = 0
    },
  }
}

module.exports = { createVaultSearchIndex, MAX_SEARCH_RESULTS }
