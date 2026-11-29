'use strict'

/**
 * Vault search index (main process).
 *
 * One in-memory record per searchable document (a note, a PDF note with its OCR text, a library drawing).
 * Files are read once and again only when their fingerprint (size + mtime, plus the companion `.famd` and the
 * OCR sidecar of a PDF) changes. A query is then a scan over memory, sliced so the main process keeps serving
 * other IPC calls, and a newer query from the same caller supersedes an older one that is still running.
 * The index is saved to disk (gzip, one JSON line per record) so the first search after a start needs no file
 * reads, only a validation walk.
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
 * IndexedDocument: { key, kind: 'note' | 'drawing', relativePath, title, text }
 *   `key` is stable (`note:<relativePath>` or `drawing:<id>`); `text` is the readable searchable text (note
 *   markdown plus OCR text and handwriting transcript, without position prefixes). Treat it as read-only.
 *
 * deps:
 *   root, persistPath (optional file path for the saved index)
 *   listFiles()            -> [{ relativePath, absolutePath, info: { size, mtimeMs }, kind: 'markdown' | 'pdf' }]
 *   readNote(file)         -> { content, inkTranscript, ownerIds[] } | null   (null = unreadable, skipped)
 *   listPdfSidecars()      -> Map<relativePath, fingerprint string>            (OCR sidecar state per PDF)
 *   companionPath(rel)     -> relative path of the companion `.famd` or null
 *   isShadowedFamd(rel, has) -> true when a `.famd` is only the companion of another listed note
 *   listDrawings()         -> [{ id, fingerprint }]
 *   readDrawing(id)        -> { title, dataRelativePath, transcript } | null
 *   titleOf(file)          -> display title of a note
 */

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const stream = require('node:stream')
const zlib = require('node:zlib')
const readline = require('node:readline')
const path = require('node:path')
const { germanMatcher } = require('./german-search.cjs')
const { inkAnchorForQuery, noteSearchExcerpt, readableTranscript, createExcerpt } = require('./search-ink.cjs')

const FORMAT = 'fanotes-vault-search-index-v1'
const MAX_SEARCH_RESULTS = 250
const SLICE_MS = 6
const READ_CONCURRENCY = 8
/** Background revalidation when nothing marked the index dirty (a missed watcher event must not live forever). */
const REVALIDATE_MS = 8000
const SAVE_DELAY_MS = 4000

const collator = new Intl.Collator('de')
const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))
const lower = (text) => text.toLocaleLowerCase('de-DE')

const createVaultSearchIndex = (deps) => {
  /** @type {Map<string, any>} */
  let records = new Map()
  let order = []
  let dirty = true
  let validatedAt = 0
  let refreshing = null
  let loadedFromDisk = false
  let saveTimer = null
  let disposed = false
  let changedSinceSave = false
  const listeners = new Set()
  const latest = new Map()

  const emit = (change) => {
    for (const listener of listeners) {
      try { listener(change) } catch { /* a listener must not break indexing */ }
    }
  }

  const buildNote = async (file, fingerprint) => {
    const read = await deps.readNote(file)
    if (!read) return { key: `note:${file.relativePath}`, kind: 'note', relativePath: file.relativePath, fingerprint, skip: true, ownerIds: [], lower: '', content: '', inkTranscript: '', title: '' }
    const content = read.content ?? ''
    const inkTranscript = read.inkTranscript ?? ''
    return {
      key: `note:${file.relativePath}`,
      kind: 'note',
      relativePath: file.relativePath,
      title: deps.titleOf(file),
      fingerprint,
      content,
      inkTranscript,
      ownerIds: read.ownerIds ?? [],
      lower: lower(`${file.relativePath}\n${content}\n${readableTranscript(inkTranscript)}`),
    }
  }

  const buildDrawing = async (entry) => {
    const read = await deps.readDrawing(entry.id)
    if (!read) return { key: `drawing:${entry.id}`, kind: 'drawing', id: entry.id, fingerprint: entry.fingerprint, skip: true, lower: '' }
    const searchable = `${read.title}\n${readableTranscript(read.transcript)}`
    return {
      key: `drawing:${entry.id}`,
      kind: 'drawing',
      id: entry.id,
      title: read.title,
      dataRelativePath: read.dataRelativePath,
      transcript: read.transcript,
      searchable,
      fingerprint: entry.fingerprint,
      lower: lower(searchable),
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
    const startedDirty = dirty
    dirty = false
    const [files, sidecars, drawings] = await Promise.all([deps.listFiles(), deps.listPdfSidecars(), deps.listDrawings()])
    const byPath = new Map(files.map((file) => [file.relativePath, file]))
    const next = new Map()
    const nextOrder = []
    const jobs = []
    const change = { added: [], changed: [], removed: [] }
    const stat = (file) => (file ? `${file.info.size}:${Math.round(file.info.mtimeMs)}` : '-')
    for (const file of files) {
      if (deps.isShadowedFamd(file.relativePath, (candidate) => byPath.has(candidate))) continue
      const companion = deps.companionPath(file.relativePath)
      const fingerprint = file.kind === 'pdf'
        ? `${stat(file)}|${stat(companion ? byPath.get(companion) : null)}|${sidecars.get(file.relativePath) ?? '-'}`
        : `${stat(file)}|${companion ? stat(byPath.get(companion)) : '-'}`
      const key = `note:${file.relativePath}`
      const known = records.get(key)
      if (known && known.fingerprint === fingerprint) {
        next.set(key, known)
        nextOrder.push(known)
        continue
      }
      const slot = { key }
      next.set(key, slot)
      nextOrder.push(slot)
      change[known ? 'changed' : 'added'].push(key)
      jobs.push(async () => {
        const built = await buildNote(file, fingerprint)
        Object.assign(slot, built)
      })
    }
    const drawingSlots = []
    for (const entry of drawings) {
      const key = `drawing:${entry.id}`
      const known = records.get(key)
      if (known && known.fingerprint === entry.fingerprint) {
        next.set(key, known)
        drawingSlots.push(known)
        continue
      }
      const slot = { key }
      next.set(key, slot)
      drawingSlots.push(slot)
      change[known ? 'changed' : 'added'].push(key)
      jobs.push(async () => { Object.assign(slot, await buildDrawing(entry)) })
    }
    for (const key of records.keys()) if (!next.has(key)) change.removed.push(key)
    await runPool(jobs)
    // A file changed while it was being read: the next validation picks it up.
    records = next
    order = [...nextOrder, ...drawingSlots]
    validatedAt = Date.now()
    if (change.added.length || change.changed.length || change.removed.length) {
      changedSinceSave = true
      scheduleSave()
      emit(change)
    }
    return startedDirty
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
    await write({ format: FORMAT, root: deps.root })
    for (const record of order) {
      if (record.skip || !record.kind) continue
      const { lower: _lower, searchable: _searchable, ...rest } = record
      await write(rest)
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
      const loaded = new Map()
      const loadedOrder = []
      let sliceStart = performance.now()
      for await (const line of lines) {
        if (!line) continue
        const value = JSON.parse(line)
        if (header) {
          if (value.format !== FORMAT || value.root !== deps.root) return
          header = false
          continue
        }
        if (value.kind === 'note') value.lower = lower(`${value.relativePath}\n${value.content}\n${readableTranscript(value.inkTranscript)}`)
        else if (value.kind === 'drawing') {
          value.searchable = `${value.title}\n${readableTranscript(value.transcript)}`
          value.lower = lower(value.searchable)
        } else continue
        loaded.set(value.key, value)
        loadedOrder.push(value)
        if (performance.now() - sliceStart > SLICE_MS) { await yieldToLoop(); sliceStart = performance.now() }
      }
      if (header || records.size) return
      records = loaded
      order = loadedOrder
      loadedFromDisk = true
    } catch {
      // No saved index, or it is damaged: the first validation builds it from the files.
    }
  }

  let readyPromise = null
  const whenReady = () => {
    if (!readyPromise) {
      readyPromise = (async () => {
        await load()
        await refresh()
      })().catch(() => {})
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
  const search = async (rawQuery, options = {}) => {
    const query = String(rawQuery ?? '').trim().slice(0, 500)
    if (!query) return []
    const token = Symbol('search')
    if (options.supersede) latest.set(options.supersede, token)
    const superseded = () => Boolean(options.supersede) && latest.get(options.supersede) !== token
    try {
      await ensureFresh()
      if (superseded()) return []
      const needle = lower(query)
      const matcher = germanMatcher(needle)
      const hits = []
      let sliceStart = performance.now()
      for (const record of order) {
        if (record.lower) {
          if (matcher.indexOf(record.lower) >= 0) hits.push({ record, matches: matcher.count(record.lower) })
        }
        if (performance.now() - sliceStart > SLICE_MS) {
          await yieldToLoop()
          if (superseded()) return []
          sliceStart = performance.now()
        }
      }
      hits.sort((left, right) => right.matches - left.matches || collator.compare(left.record.title, right.record.title))
      const top = hits.slice(0, MAX_SEARCH_RESULTS)
      // Drawings point at the first note that embeds them.
      const owners = new Map()
      for (const record of order) {
        if (record.kind !== 'note' || !record.ownerIds?.length) continue
        for (const id of record.ownerIds) if (!owners.has(id)) owners.set(id, record.relativePath)
      }
      const out = []
      sliceStart = performance.now()
      for (const { record, matches } of top) {
        if (record.kind === 'note') {
          const inkAnchor = record.inkTranscript ? inkAnchorForQuery(record.inkTranscript, query) : null
          out.push({
            relativePath: record.relativePath,
            title: record.title,
            excerpt: noteSearchExcerpt({
              relativePath: record.relativePath,
              content: record.content,
              transcript: record.inkTranscript,
              needle,
              queryLength: query.length,
              excerpt: createExcerpt,
            }),
            matches,
            kind: 'note',
            ...(inkAnchor ? { inkAnchor } : {}),
          })
        } else {
          const index = matcher.indexOf(record.lower)
          const notePath = owners.get(record.id)
          const inkAnchor = inkAnchorForQuery(record.transcript, query)
          out.push({
            relativePath: record.dataRelativePath,
            title: record.title,
            excerpt: createExcerpt(record.searchable, index, query.length),
            matches,
            kind: 'drawing',
            drawingId: record.id,
            ...(typeof notePath === 'string' ? { notePath } : {}),
            ...(inkAnchor ? { inkAnchor } : {}),
          })
        }
        if (performance.now() - sliceStart > SLICE_MS) {
          await yieldToLoop()
          if (superseded()) return []
          sliceStart = performance.now()
        }
      }
      return out
    } finally {
      if (options.supersede && latest.get(options.supersede) === token) latest.delete(options.supersede)
    }
  }

  return {
    search,
    whenReady,
    markDirty: () => { dirty = true },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    *documents() {
      for (const record of order) {
        if (!record.kind || record.skip) continue
        if (record.kind === 'note') yield { key: record.key, kind: 'note', relativePath: record.relativePath, title: record.title, text: [record.content, readableTranscript(record.inkTranscript)].filter(Boolean).join('\n') }
        else yield { key: record.key, kind: 'drawing', relativePath: record.dataRelativePath, title: record.title, text: record.searchable }
      }
    },
    stats: () => ({
      records: order.length,
      bytes: order.reduce((sum, record) => sum + (record.lower?.length ?? 0) * 2, 0),
      validatedAt,
      loadedFromDisk,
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
    },
  }
}

module.exports = { createVaultSearchIndex, MAX_SEARCH_RESULTS }
