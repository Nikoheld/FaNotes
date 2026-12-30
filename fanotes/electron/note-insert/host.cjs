'use strict'

// "Insert a note into this note", main-process side: which files the two notes are, the size limits, and the writes.
// Reading and putting together runs in worker.mjs (one thread per insertion; ending it cancels). Everything of main.cjs
// this needs is passed in (`host`), so main.cjs keeps only the registration.
//
// A write happens while the note's own save queues are held: the text and ink on disk are read there, so what a sync or
// another window saved a moment ago is in the result. If one file cannot be written, the others get their old content
// back: the note is as before or complete. If the app itself dies in between, the record kept by pending.cjs does the same
// at the next start.
//
// A sheet picture of the vault is deleted only when nothing can have used it: the insertion failed before any file that
// names it was written. Otherwise it stays, also after an undo: a conflict copy, a duplicate or a deleted note may name
// it by then, and a picture without use does no harm. Linked pictures are named by their content and always stay.
// A `.fanote` also holds a copy of its pictures once it was packed. An undo takes that copy out, so the picture is not
// shared with the note; the vault keeps it, and a redo writes the copy back.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { Worker } = require('node:worker_threads')

const CHANNELS = Object.freeze({
  pick: 'fanotes:note-insert-pick',
  open: 'fanotes:note-insert-open',
  sourcePdf: 'fanotes:note-insert-source-pdf',
  blankPages: 'fanotes:note-insert-blank-pages',
  sourcePictures: 'fanotes:note-insert-source-pictures',
  sourceBlocks: 'fanotes:note-insert-source-blocks',
  apply: 'fanotes:note-insert-apply',
  adjust: 'fanotes:note-insert-adjust',
  undo: 'fanotes:note-insert-undo',
  redo: 'fanotes:note-insert-redo',
  close: 'fanotes:note-insert-close',
  forget: 'fanotes:note-insert-forget',
})
const MAX_STEPS = 20
const MAX_PDF_BYTES = 512 * 1024 * 1024
const MAX_NOTE_BYTES = 1024 * 1024 * 1024
const ID = /^[a-z0-9-]{8,64}$/u

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
/** Largest drawing record main.cjs reads (MAX_DRAWING_JSON_BYTES). */
const MAX_RECORD_BYTES = 128 * 1024 * 1024
const INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const problem = (code, detail = null) => Object.assign(new Error(code), { insertCode: code, detail })
const bytesOf = (value) => (value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : value instanceof ArrayBuffer ? Buffer.from(value) : null)

class InsertThread {
  constructor() {
    this.next = 0
    this.waiting = new Map()
    this.worker = new Worker(path.join(__dirname, 'worker.mjs'))
    this.worker.on('message', (message) => {
      const entry = this.waiting.get(message?.id)
      if (!entry) return
      this.waiting.delete(message.id)
      if (!this.waiting.size) this.worker.unref()
      if (message.ok) entry.resolve(message.result)
      else entry.reject(message.code === 'failed' ? new Error(message.message) : problem(message.code, message.detail))
    })
    this.worker.on('error', () => this.fail(problem('failed')))
    this.worker.on('exit', () => this.fail(problem('cancelled')))
    this.worker.unref()
  }

  fail(error) {
    for (const entry of this.waiting.values()) entry.reject(error)
    this.waiting.clear()
    this.ended = true
  }

  ask(op, payload = {}) {
    if (this.ended) return Promise.reject(problem('cancelled'))
    return new Promise((resolve, reject) => {
      const id = this.next += 1
      this.waiting.set(id, { resolve, reject })
      // Only a running request keeps the process alive.
      this.worker.ref()
      this.worker.postMessage({ ...payload, op, id })
    })
  }

  end() { this.fail(problem('cancelled')); void this.worker.terminate() }
}

function createNoteInsert(host) {
  /** Opened sources by session id, and finished insertions (for undo and redo) by step id. */
  const sessions = new Map()
  const steps = new Map()

  const isPdf = (notePath) => /\.pdf$/iu.test(notePath)

  /**
   * The ink of a typed note's working copy, when the note's companion path leads beside the archive instead of into it
   * (X.famd next to X.fanote, as before fanote-layout.cjs knew that pair). Null for a loose note and once it leads inside.
   */
  const inkInsideArchive = (main, companionFile) => {
    const inside = path.join(path.dirname(main), 'note.famd')
    return path.basename(main) === 'note.md' && path.basename(path.dirname(main)) === 'entries' && inside !== companionFile ? inside : null
  }

  /** The files of a vault note. In an archive they are its working copy, which holds what was saved last. */
  const filesOf = async (notePath) => {
    const inkOf = async () => {
      const { target } = await host.noteInkFile(notePath)
      return target && fsp.lstat(target).then((info) => (info.isFile() ? target : null), (error) => { if (error?.code === 'ENOENT') return null; throw error })
    }
    const pdf = isPdf(notePath)
    const main = (await host.resolveVaultPath(notePath, { expected: 'file', asContent: true })).target
    const companionPath = host.companionNotePath(notePath, '.famd')
    let companion = companionPath === notePath ? main : await inkOf()
    if (!companion) {
      const inside = inkInsideArchive(main, companion)
      if (inside && await fsp.lstat(inside).then((info) => info.isFile(), () => false)) companion = inside
    }
    let side = null
    if (pdf) {
      const file = await host.pdfSideFileFor(await host.vaultRoot(), notePath)
      side = await fsp.lstat(file.target).then((info) => (info.isFile() ? file.target : null), () => null)
    }
    return { kind: pdf ? 'pdf' : 'note', main, text: pdf ? null : main, companion, side, pdf: pdf ? main : null }
  }

  /** The worksheets and the drawing record the note's text names. */
  const besides = async (files) => {
    const text = await fsp.readFile(files.text ?? files.companion ?? files.main, 'utf8').catch(() => '')
    const found = []
    for (const id of files.text || files.companion ? host.worksheetIdsFromMarkdown(text) : []) {
      const { worksheetsDirectory } = await host.worksheetsDirectoryFor(id)
      found.push([id, worksheetsDirectory])
    }
    const record = files.text || files.companion ? await recordOf(text) : null
    return { worksheets: found, record: record?.bytes?.toString('utf8') ?? null, innerRecord: await innerRecordOf(files.main, text) }
  }

  const worksheetDocument = async (id, directory = null) => {
    const worksheetsDirectory = directory ?? (await host.worksheetsDirectoryFor(id)).worksheetsDirectory
    const raw = await fsp.readFile(path.join(worksheetsDirectory, `${id}.json`), 'utf8').catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
    if (raw === null) return null
    const document = host.validateWorksheetDocument(JSON.parse(raw), id)
    const size = await fsp.stat(path.join(worksheetsDirectory, path.basename(document.sourceRelativePath))).then((info) => info.size, () => 0)
    return { document, size }
  }

  // ---- source ----

  const open = async (request) => {
    const logical = typeof request?.file === 'string' && path.isAbsolute(request.file) ? await host.vaultNoteFor(request.file) : typeof request?.notePath === 'string' ? request.notePath : null
    const outside = logical ? null : request?.file
    if (!logical && !(typeof outside === 'string' && /\.fanote$/iu.test(outside))) throw problem('not-a-note')
    const thread = new InsertThread()
    const sessionId = crypto.randomUUID()
    sessions.set(sessionId, { thread })
    try {
      let load
      if (logical) {
        const notePath = host.assertNotePath(logical)
        const files = await filesOf(notePath)
        load = { files: { ...files, ...await besides(files) } }
      } else load = { archive: outside }
      const about = await thread.ask('load', load)
      const title = path.basename(logical ?? outside).replace(/\.(?:md|markdown|famd|pdf|fanote)$/iu, '')
      Object.assign(sessions.get(sessionId) ?? {}, { about, title })
      return { sessionId, notePath: logical, title, ...about }
    } catch (error) {
      close(sessionId)
      if (error?.code === 'ENOENT') throw problem('source-gone')
      throw error
    }
  }

  const sessionOf = (id) => {
    const session = sessions.get(id)
    if (!session) throw problem('cancelled')
    return session
  }

  const close = (sessionId) => {
    const session = sessions.get(sessionId)
    // Files are being written: that is one short step which ends complete or undone, never half.
    if (!session || session.writing) return false
    sessions.delete(sessionId)
    session.thread.end()
    return true
  }

  // ---- the note that takes it ----

  /** Runs `operation(target)` with the note, its companion and the queues of both files held; `target` is what is on disk now. */
  const withNote = (notePath, operation) => host.queueLogicalFileWrites([notePath, host.companionNotePath(notePath, '.famd')], async () => {
    const pdf = isPdf(notePath)
    const textPath = pdf ? null : notePath
    const companionPath = host.companionNotePath(notePath, '.famd')
    const same = companionPath === notePath
    const main = (await host.resolveVaultPath(notePath, { expected: 'file', asContent: true })).target
    const companionFile = same ? main : (await host.writableNoteInkFile(notePath)).target
    const held = async () => {
      const info = await fsp.lstat(main)
      if ((info.mode & 0o222) === 0) throw problem('read-only')
      const rawText = same || !textPath ? null : (await host.readRegularFile(main)).toString('utf8')
      const companion = await host.readRegularFile(companionFile).then((bytes) => bytes.toString('utf8'), (error) => { if (error?.code === 'ENOENT') return null; throw error })
      const sideFile = pdf ? await host.pdfSideFileFor(await host.vaultRoot(), notePath) : null
      const side = sideFile ? await fsp.readFile(sideFile.target, 'utf8').catch((error) => { if (error?.code === 'ENOENT') return null; throw error }) : null
      const text = host.stripFamdPayload(host.toLf(host.stripBom(rawText ?? companion ?? '')))
      const record = await recordOf(text)
      const innerRecord = await innerRecordOf(main, text)
      const worksheets = []
      let worksheetBytes = 0
      for (const id of host.worksheetIdsFromMarkdown(text)) {
        const found = await worksheetDocument(id)
        if (found) { worksheets.push(found.document); worksheetBytes += found.size }
      }
      return operation({
        notePath, pdf, same, main, companionFile, sideFile, rawText,
        text, companion, side, record, innerRecord, worksheets, worksheetBytes,
        mainBytes: pdf ? info.size : 0,
      })
    }
    const inner = same ? held : () => host.queueFileWrite(companionFile, held)
    return host.queueFileWrite(main, inner)
  })

  const forWorker = ({ text, companion, side, record, innerRecord, worksheets }) => ({ text, companion, side, record: record?.bytes?.toString('utf8') ?? null, innerRecord, worksheets })

  /**
   * Writes the files of one step: `{ target, before, after, write, soft, kept }` in order. On a failure everything written
   * goes back, in reverse. The record of pending.cjs is on the disk from before the first byte until after the last.
   * `pictures` are the new files `prepare` writes first.
   */
  const writeAll = async ({ target, op, files, pictures = [], prepare = async () => {} }) => {
    // A PDF and a note of one name: refused where the handwriting is not this one's, a copy first where nobody can say.
    const asked = await host.beforeInkChange(target.notePath)
    const pending = await host.pending.begin({ vault: await host.vaultRoot(), notePath: target.notePath, op, files, still: [inkInsideArchive(target.main, target.companionFile)].filter(Boolean), pictures })
    const done = []
    let restored = true
    // Whether a file that names one of the new pictures has been on the disk.
    let named = false
    const names = (bytes) => pictures.some((picture) => bytes.includes(picture.id))
    const unchanged = (file) => optionalFile(file.target).then((now) => (file.before === null ? now === null : now !== null && now.equals(file.before)), () => false)
    try {
      await prepare()
      for (const file of files) {
        done.push(file)
        try {
          await file.write(file.after)
          if (!file.soft) named ||= names(file.after)
        } catch (error) {
          // A write that reports a failure may have gone through anyway.
          if (!file.soft) { named ||= names(file.after) && !await unchanged(file); throw error }
          done.pop()
          console.warn('FaNotes: drawing record after note insert:', error?.code ?? error?.message)
        }
      }
    } catch (error) {
      for (const file of done.reverse()) {
        await (file.before === null ? host.pending.remove(file.target) : file.write(file.before)).catch((restoreError) => {
          restored = false
          console.warn('FaNotes: note insert restore failed:', restoreError?.code ?? restoreError?.message)
        })
      }
      // By the paths this insertion wrote, never looked up again: the vault may have been switched meanwhile.
      if (restored && !named) for (const file of pictures.flatMap((picture) => [...picture.files, ...picture.packed])) await host.pending.remove(file).catch(() => {})
      throw error
    } finally {
      if (restored) await pending.done()
      else pending.leave()
    }
    await host.inkChanged(asked)
  }

  const textBytes = (value) => (value === null ? null : Buffer.from(value, 'utf8'))

  /** The files of the note that change, the one with the text (or the PDF) first and the drawing library's copy last. */
  const filesToWrite = async (target, files, { pdf = null } = {}) => {
    const options = { mode: 0o600, keepAttributes: true }
    const plain = { mode: 0o600 }
    const list = []
    if (pdf) list.push({ target: target.main, before: pdf.previous, after: pdf.next, kept: pdf.kept, write: (bytes) => host.atomicWrite(target.main, bytes, plain) })
    if (target.rawText !== null) list.push({ target: target.main, before: textBytes(target.rawText), after: textBytes(host.composeMarkdownSave(target.rawText, files.text)), write: (bytes) => host.atomicWrite(target.main, bytes, options) })
    list.push({ target: target.companionFile, before: textBytes(target.companion), after: textBytes(files.companion), write: (bytes) => host.atomicWrite(target.companionFile, bytes, options) })
    if (files.side && target.sideFile) {
      list.push({
        target: target.sideFile.target, before: textBytes(target.side), after: textBytes(files.side),
        write: async (bytes) => {
          if (!target.sideFile.archived) await host.ensurePdfSideDirectory(await host.vaultRoot(), target.notePath.split('/').slice(0, -1).join('/'))
          await host.atomicWrite(target.sideFile.target, bytes, plain)
        },
      })
    }
    for (const document of files.moved ?? []) list.push(await worksheetFile(document))
    const drawing = await drawingFile(target, files)
    if (drawing) list.push(drawing)
    return list
  }

  const worksheetFile = async (candidate) => {
    const document = host.validateWorksheetDocument(candidate, candidate.id)
    const { worksheetsDirectory } = await host.worksheetsDirectoryFor(document.id)
    const target = path.join(worksheetsDirectory, `${document.id}.json`)
    return { target, before: await optionalFile(target), after: textBytes(`${JSON.stringify(document, null, 2)}\n`), write: (bytes) => host.queueFileWrite(target, () => host.atomicWrite(target, bytes, { mode: 0o600 })) }
  }

  /**
   * The drawing record the note's hidden ink line names: `{ target, bytes }` (null: there is none), or null without such a
   * line. One that is there but cannot be read stops the step: it may hold handwriting the note has nowhere else.
   */
  const recordOf = async (text) => {
    const id = INK_MARKER.exec(text)?.[1]
    if (!id) return null
    try {
      const { assetsDirectory } = await host.ensureInternalAssetsDirectory()
      const target = path.join(assetsDirectory, `${id}.json`)
      return { target, bytes: await optionalFile(target, MAX_RECORD_BYTES) }
    } catch (error) {
      console.warn('FaNotes: drawing record before note insert:', error?.code ?? error?.message)
      throw problem('ink-record')
    }
  }

  /** The text of the copy of that record in the working copy of an archive (`main`: the note's file in there), else null. It is only read. */
  const innerRecordOf = async (main, text) => {
    const id = INK_MARKER.exec(text)?.[1]
    if (!id || path.basename(path.dirname(main)) !== 'entries') return null
    try {
      return (await optionalFile(path.join(path.dirname(main), 'assets', `${id}.json`), MAX_RECORD_BYTES))?.toString('utf8') ?? null
    } catch (error) {
      console.warn('FaNotes: drawing record in the archive before note insert:', error?.code ?? error?.message)
      throw problem('ink-record')
    }
  }

  const optionalFile = (target, maxBytes) => host.readRegularFile(target, maxBytes).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })

  /** The drawing library keeps the note's page too (the web client and older versions read it there). A copy: the note is complete without it. */
  const drawingFile = async (note, files) => {
    const id = INK_MARKER.exec(files.text)?.[1]
    if (!id || !files.drawing) return null
    try {
      const { assetsDirectory } = await host.ensureInternalAssetsDirectory()
      const target = path.join(assetsDirectory, `${id}.json`)
      // What the step was worked out from. One it did not look at, or written since then (a save, the sync), stays.
      const before = note.record?.target === target ? note.record.bytes : null
      if (note.record?.target !== target && await optionalFile(target, MAX_RECORD_BYTES) !== null) return null
      const after = textBytes(files.drawing)
      const same = (now, bytes) => (bytes === null ? now === null : now !== null && now.equals(bytes))
      return {
        target, soft: true, before, after,
        write: (bytes) => host.queueFileWrite(target, async () => {
          const now = await optionalFile(target, MAX_RECORD_BYTES)
          if (!same(now, before) && !same(now, after)) throw new Error('written since')
          await host.atomicWrite(target, bytes, { mode: 0o600 })
        }),
      }
    } catch (error) {
      console.warn('FaNotes: drawing record after note insert:', error?.code ?? error?.message)
      return null
    }
  }

  const written = (target) => {
    host.invalidateFamdCompanion(host.companionNotePath(target.notePath, '.famd'))
    host.rememberNoteWrite(target.notePath)
  }

  // ---- PDF copies for undo and redo (beside the note's history, never synced) ----

  const pdfCopyDirectory = async (notePath) => path.join(await host.vaultRoot(), host.internalDirectory, 'history', crypto.createHash('sha1').update(notePath).digest('hex'))
  const keepPdfCopy = async (notePath, bytes) => {
    const directory = await pdfCopyDirectory(notePath)
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
    const name = `insert-${Date.now()}-${sha256(bytes).slice(0, 12)}.pdf`
    await host.atomicWrite(path.join(directory, name), bytes, { mode: 0o600 })
    const kept = (await fsp.readdir(directory).catch(() => [])).filter((entry) => /^insert-\d+-[a-f0-9]{12}\.pdf$/u.test(entry)).sort()
    for (const old of kept.slice(0, Math.max(0, kept.length - 4))) await fsp.rm(path.join(directory, old), { force: true }).catch(() => {})
    return name
  }
  /** The file that holds `bytes` beside the history: the copy `name`, or a new one when that is gone. */
  const pdfCopyOf = async (notePath, name, bytes) => {
    const directory = await pdfCopyDirectory(notePath)
    const there = name ? await fsp.readFile(path.join(directory, name)).then((found) => sha256(found) === sha256(bytes), () => false) : false
    const kept = there ? name : await keepPdfCopy(notePath, bytes)
    return { name: kept, file: path.join(directory, kept) }
  }
  const readPdfCopy = async (notePath, name) => {
    try { return await host.readRegularFile(path.join(await pdfCopyDirectory(notePath), name), MAX_PDF_BYTES) } catch { throw problem('step-gone') }
  }

  // ---- insert, undo, redo ----

  const insertedDirectory = async () => {
    const { assetsDirectory } = await host.ensureInternalAssetsDirectory()
    const directory = path.join(assetsDirectory, 'inserted')
    await fsp.mkdir(directory, { mode: 0o700 }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) throw problem('failed')
    return directory
  }

  const MAX_PICTURE_BYTES = 64 * 1024 * 1024
  /** The linked pictures of an archive that the vault does not hold yet. Named by content: each is there once, and nothing is ever overwritten by something else. */
  const missingEmbedded = async (session) => {
    if (!session.about.embedded.length) return []
    const directory = await insertedDirectory()
    const missing = []
    for (const file of await session.thread.ask('embedded')) {
      const bytes = bytesOf(file.bytes)
      host.validateWorksheetBytes(bytes, file.extension)
      const target = path.join(directory, `${file.sha256}${file.extension}`)
      const there = await optionalFile(target, MAX_PICTURE_BYTES)
      if (there === null || sha256(there) !== file.sha256) missing.push({ target, bytes })
    }
    return missing
  }

  const apply = async (request, sender) => {
    const session = sessionOf(request?.sessionId)
    const notePath = host.assertNotePath(request.notePath)
    const options = request.options ?? {}
    if (session.writing) throw problem('failed')
    const progress = (value) => { if (!sender.isDestroyed()) sender.send('fanotes:note-insert-progress', { sessionId: request.sessionId, value }) }
    const pdfBytes = request.pdf ? bytesOf(request.pdf.bytes) : null
    if (options.mode === 'pages') {
      if (!pdfBytes?.length || pdfBytes.length > MAX_PDF_BYTES || !/^[a-f0-9]{64}$/u.test(request.pdf.expectedSha256 ?? '')) throw problem('failed')
      host.validateWorksheetBytes(pdfBytes, '.pdf')
    }
    if ((options.mode === 'pages') !== isPdf(notePath)) throw problem('failed')
    return withNote(notePath, async (target) => {
      if (typeof request.text === 'string' && target.text.trimEnd() !== host.stripFamdPayload(request.text).trimEnd()) throw problem('note-changed')
      const previousPdf = pdfBytes ? await host.readRegularFile(target.main, MAX_PDF_BYTES) : null
      if (previousPdf && sha256(previousPdf) !== request.pdf.expectedSha256) throw problem('note-changed')
      const embedded = session.about.embedded.map((file) => [file.target, `/${host.internalDirectory}/assets/inserted/${file.sha256}${file.extension}`])
      const { files, documents, step, info } = await session.thread.ask('compose', { target: forWorker(target), options: { ...options, title: session.title, links: [...(options.links ?? []), ...embedded] } })
      progress(0.5)
      // Every new file is read and measured before the first byte is written.
      const pictures = []
      let total = target.worksheetBytes + (pdfBytes ? pdfBytes.length : target.mainBytes) + session.about.embedded.reduce((sum, file) => sum + (Number(file.size) || 0), 0)
      for (const entry of documents) {
        const { bytes, extension, htmlSha256 } = await session.thread.ask('picture', { from: entry.from })
        const source = bytesOf(bytes)
        const format = host.worksheetFormats.get(extension)
        if (!format || source.length > format.maxBytes) throw problem('picture-too-big')
        if (extension !== '.html') host.validateWorksheetBytes(source, extension)
        total += source.length
        pictures.push({ document: entry.document, extension, source, htmlSha256 })
      }
      const limit = Math.min(MAX_NOTE_BYTES, Number(request.maxBytes) > 0 ? Number(request.maxBytes) : MAX_NOTE_BYTES)
      if (total + Buffer.byteLength(files.companion) / 4 > limit) throw problem('too-large', { max: Math.round(limit / 1024 / 1024) })
      if (!sessions.has(request.sessionId)) throw problem('cancelled')
      session.writing = true
      try {
        progress(0.7)
        const linked = await missingEmbedded(session)
        await host.snapshotNoteHistory(notePath === host.companionNotePath(notePath, '.famd') || target.pdf ? host.companionNotePath(notePath, '.famd') : notePath, { force: true })
        const copy = previousPdf ? await pdfCopyOf(notePath, null, previousPdf) : null
        const planned = []
        /** The record of each picture as this step last wrote it to the vault. */
        const records = new Map()
        for (const { document, extension } of pictures) {
          const { worksheetsDirectory } = await host.worksheetsDirectoryFor(document.id)
          const names = [`${document.id}${extension}`, `${document.id}.json`]
          planned.push({ id: document.id, files: names.map((name) => path.join(worksheetsDirectory, name)), packed: names.map((name) => path.join(path.dirname(target.main), 'pictures', name)) })
        }
        await writeAll({
          target,
          op: 'insert',
          files: await filesToWrite(target, files, { pdf: pdfBytes ? { next: pdfBytes, previous: previousPdf, kept: copy.file } : null }),
          pictures: planned,
          prepare: async () => {
            for (const file of linked) await host.queueFileWrite(file.target, () => host.atomicWrite(file.target, file.bytes, { mode: 0o600 }))
            for (const entry of pictures) await host.writeNewWorksheet(entry)
            for (const { id, files: [, record] } of planned) records.set(id, await fsp.readFile(record).catch(() => null))
          },
        })
        written(target)
        remember(info.id, { records, notePath, step, worksheetIds: info.worksheetIds, linked: session.about.embedded.map((file) => `${file.sha256}${file.extension}`), state: 'in', pdf: copy ? { before: copy.name, after: null, beforeSha: sha256(previousPdf), afterSha: sha256(pdfBytes) } : null })
        progress(1)
        return { stepId: info.id, text: files.text, info }
      } finally { session.writing = false }
    })
  }

  const remember = (id, step) => {
    steps.set(id, step)
    for (const old of steps.keys()) {
      if (steps.size <= MAX_STEPS) break
      steps.delete(old)
    }
  }
  const stepOf = (id, state) => {
    const step = typeof id === 'string' && ID.test(id) ? steps.get(id) : null
    if (!step || step.state !== state) throw problem('step-gone')
    return step
  }

  // ---- the pictures inside a `.fanote` ----

  const vaultWorksheets = async () => path.join(await host.vaultRoot(), host.internalDirectory, 'worksheets')
  /** Record last when written, first when removed: with it in place a picture's data counts as there. */
  const pictureFiles = async (directory, id) => (await fsp.readdir(directory).catch(() => [])).filter((name) => name.startsWith(`${id}.`)).sort((a, b) => Number(a === `${id}.json`) - Number(b === `${id}.json`))

  /** Takes the copies of an undone step's pictures out of the note, where the vault holds them whole. */
  const unpackPictures = async (target, step, files) => {
    step.unpacked = []
    if (path.basename(path.dirname(target.main)) !== 'entries') return
    const inside = path.join(path.dirname(target.main), 'pictures')
    const vault = await vaultWorksheets()
    for (const id of step.worksheetIds) {
      const names = await pictureFiles(inside, id)
      // With neither known, the note may still name the picture: the copy stays.
      if ((files.text ?? files.companion) == null || files.text?.includes(id) || files.companion?.includes(id)) continue
      const data = names.filter((name) => name !== `${id}.json`)
      const whole = await Promise.all(data.map(async (name) => (await fsp.readFile(path.join(vault, name))).equals(await fsp.readFile(path.join(inside, name))))).then((same) => same.length > 0 && same.every(Boolean), () => false)
      if (!whole) continue
      // Marks and boxes made on the picture since it was packed are in the copy only. Those another note or device made
      // since then are in the vault only: where both could differ, both stay.
      const [there, copy] = await Promise.all([vault, inside].map((directory) => fsp.readFile(path.join(directory, `${id}.json`)).catch(() => null)))
      if (!there || !copy) continue
      if (!there.equals(copy)) {
        if (!step.records.get(id)?.equals(there)) continue
        await host.atomicWrite(path.join(vault, `${id}.json`), copy, { mode: 0o600 })
        step.records.set(id, copy)
      }
      for (const name of names.reverse()) await host.pending.remove(path.join(inside, name))
      step.unpacked.push(id)
    }
  }

  /** At once, not only at the next packing: until then the app looks for them where they were. */
  const packPictures = async (target, step) => {
    const inside = path.join(path.dirname(target.main), 'pictures')
    const vault = await vaultWorksheets()
    for (const id of step.unpacked ?? []) {
      await fsp.mkdir(inside, { recursive: true, mode: 0o700 })
      for (const name of await pictureFiles(vault, id)) {
        const bytes = await fsp.readFile(path.join(vault, name))
        await host.atomicWrite(path.join(inside, name), bytes, { mode: 0o600 })
        if (name === `${id}.json`) step.records.set(id, bytes)
      }
    }
    step.unpacked = []
  }

  /** A redo brings back markers and links: every picture behind them must still be there. */
  const picturesThere = async (step) => {
    for (const id of step.worksheetIds) {
      const found = await worksheetDocument(id, step.unpacked?.includes(id) ? await vaultWorksheets() : null).catch(() => null)
      if (!found?.size) return false
    }
    if (!step.linked.length) return true
    const directory = await insertedDirectory()
    for (const name of step.linked) if (!await fsp.lstat(path.join(directory, name)).then((info) => info.isFile() && info.size > 0, () => false)) return false
    return true
  }

  /**
   * What the window says about the open sheet: px the stored ink page covers, px the sheet is high and its column wide; for
   * a correction also which strokes were drawn on it since the step (strokeRhythm), all others stand where they are stored.
   */
  const sheetOf = (value) => ({
    shown: Math.max(0, Number(value?.shown) || 0), height: Math.min(200_000, Math.max(0, Number(value?.height) || 0)), column: Math.max(0, Number(value?.column) || 0),
    ...(Array.isArray(value?.drawn) ? { drawn: value.drawn.slice(0, 5000).map(String) } : {}),
  })

  /** The steps put on the same note after this one that are still there. */
  const laterSteps = (stepId) => {
    const all = [...steps]
    const { notePath } = steps.get(stepId)
    return all.slice(all.findIndex(([id]) => id === stepId) + 1).filter(([, step]) => step.notePath === notePath && step.state === 'in' && !step.pdf).map(([id, { step }]) => ({ id, step }))
  }

  const change = async (stepId, op, sheet) => {
    const step = stepOf(stepId, op === 'undo' ? 'in' : 'out')
    const thread = new InsertThread()
    try {
      return await withNote(step.notePath, async (target) => {
        if (op === 'redo' && !await picturesThere(step)) throw problem('step-gone')
        let pdf = null
        if (step.pdf) {
          const previous = await host.readRegularFile(target.main, MAX_PDF_BYTES)
          if (sha256(previous) !== (op === 'undo' ? step.pdf.afterSha : step.pdf.beforeSha)) throw problem(op === 'undo' ? 'undo-changed' : 'redo-changed')
          pdf = { previous, next: await readPdfCopy(step.notePath, op === 'undo' ? step.pdf.before : step.pdf.after) }
        }
        let result
        try {
          result = await thread.ask(op, { target: forWorker(target), step: step.step, sheet: sheetOf(sheet), later: laterSteps(stepId) })
        } catch (error) {
          if (error?.insertCode === 'changed') throw problem(op === 'undo' ? 'undo-changed' : 'redo-changed')
          throw error
        }
        if (pdf) {
          const side = op === 'undo' ? 'after' : 'before'
          const copy = await pdfCopyOf(step.notePath, step.pdf[side], pdf.previous)
          step.pdf[side] = copy.name
          pdf.kept = copy.file
        }
        await host.snapshotNoteHistory(target.pdf ? host.companionNotePath(step.notePath, '.famd') : step.notePath, { force: true })
        await writeAll({ target, op, files: await filesToWrite(target, result.files, { pdf }) })
        await (op === 'undo' ? unpackPictures(target, step, result.files) : packPictures(target, step))
          .catch((error) => console.warn('FaNotes: pictures inside the note:', error?.code ?? error?.message))
        written(target)
        step.state = op === 'undo' ? 'out' : 'in'
        if (result.step) step.step = result.step
        step.fit = result.fit ?? null
        for (const { id, step: changed } of result.later ?? []) if (steps.has(id)) steps.get(id).step = changed
        return { stepId, text: result.files.text, sheet: result.sheet ?? null }
      })
    } finally { thread.end() }
  }

  /** The sheet came out higher than its page after an undo or redo (`fitPlaced`). */
  const fit = async (stepId, sheet) => {
    const step = steps.get(stepId)
    const thread = new InsertThread()
    try {
      return await withNote(step.notePath, async (target) => {
        const result = await thread.ask('fit', { target: forWorker(target), fit: step.fit, step: step.state === 'in' ? step.step : null, sheet: sheetOf(sheet) })
        await writeAll({ target, op: 'adjust', files: await filesToWrite(target, result.files) })
        written(target)
        step.fit = result.fit
        if (result.step) step.step = result.step
        return { stepId, text: result.files.text, sheet: result.sheet }
      })
    } finally { thread.end() }
  }

  const adjust = async (stepId, dy, sheet) => {
    if (typeof stepId === 'string' && steps.get(stepId)?.fit) return fit(stepId, sheet)
    const step = stepOf(stepId, 'in')
    if (!Number.isFinite(dy) || Math.abs(dy) > 20_000 || step.pdf) throw problem('failed')
    const thread = new InsertThread()
    try {
      return await withNote(step.notePath, async (target) => {
        const result = await thread.ask('adjust', { target: forWorker(target), step: step.step, dy, sheet: sheetOf(sheet) })
        const files = await filesToWrite(target, result.files)
        for (const document of result.documents) {
          const previous = target.worksheets.find((item) => item.id === document.id)
          // A picture's own data (title, marks on it) may have been saved since: only its place changes.
          if (previous?.placement && document.placement) files.push(await worksheetFile({ ...previous, placement: document.placement }))
        }
        await writeAll({ target, op: 'adjust', files })
        written(target)
        step.step = result.step
        return { stepId, text: result.files.text, sheet: result.sheet }
      })
    } finally { thread.end() }
  }

  const forget = async (ids) => {
    for (const id of Array.isArray(ids) ? ids.slice(0, 200) : []) steps.delete(id)
    return true
  }

  return { adjust, apply, change, close, forget, open, sessionOf }
}

/** Answers are `{ ok: true, value }` or `{ ok: false, code, detail }`: the window has the sentence for each code. */
function registerNoteInsertIpc({ handle, host }) {
  const inserts = createNoteInsert(host)
  const answer = (channel, listener) => handle(channel, async (event, ...args) => {
    try {
      await host.ready()
      return { ok: true, value: await listener(event, ...args) }
    } catch (error) {
      if (!error?.insertCode) console.warn('FaNotes: note insert failed:', error?.code ?? error?.message ?? error)
      return { ok: false, code: error?.insertCode ?? (error?.code === 'ENOENT' ? 'note-gone' : 'failed'), detail: error?.detail ?? null }
    }
  })
  answer(CHANNELS.pick, () => host.pickFile())
  answer(CHANNELS.open, (_event, request) => inserts.open(request))
  answer(CHANNELS.sourcePdf, (_event, sessionId) => inserts.sessionOf(sessionId).thread.ask('pdf'))
  answer(CHANNELS.blankPages, (_event, sessionId, options) => inserts.sessionOf(sessionId).thread.ask('blank', { options }))
  answer(CHANNELS.sourcePictures, (_event, sessionId) => inserts.sessionOf(sessionId).thread.ask('embedded'))
  answer(CHANNELS.sourceBlocks, (_event, sessionId) => inserts.sessionOf(sessionId).thread.ask('blocks'))
  answer(CHANNELS.apply, (event, request) => inserts.apply(request, event.sender))
  answer(CHANNELS.adjust, (_event, stepId, dy, sheet) => inserts.adjust(stepId, Number(dy), sheet))
  answer(CHANNELS.undo, (_event, stepId, sheet) => inserts.change(stepId, 'undo', sheet))
  answer(CHANNELS.redo, (_event, stepId, sheet) => inserts.change(stepId, 'redo', sheet))
  answer(CHANNELS.close, (_event, sessionId) => inserts.close(sessionId))
  answer(CHANNELS.forget, (_event, ids) => inserts.forget(ids))
  return inserts
}

module.exports = { CHANNELS, createNoteInsert, registerNoteInsertIpc }
