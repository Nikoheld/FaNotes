'use strict'

// "Insert a note into this note", main-process side: which files the two notes are, the size limits, and the writes.
// Reading and putting together runs in worker.mjs (one thread per insertion; ending it cancels). Everything of main.cjs
// this needs is passed in (`host`), so main.cjs keeps only the registration.
//
// A write happens while the note's own save queues are held: the text and ink on disk are read there, so what a sync or
// another window saved a moment ago is in the result. If one file cannot be written, the others get their old content
// back and the new pictures are deleted: the note is as before or complete.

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

  /** The files of a vault note. In an archive they are its working copy, which holds what was saved last. */
  const filesOf = async (notePath) => {
    const exists = async (relative) => {
      const { target } = await host.resolveVaultPath(relative, { allowMissing: true, expected: 'file' })
      return fsp.lstat(target).then((info) => (info.isFile() ? target : null), (error) => { if (error?.code === 'ENOENT') return null; throw error })
    }
    const pdf = isPdf(notePath)
    const main = (await host.resolveVaultPath(notePath, { expected: 'file', asContent: true })).target
    const companionPath = host.companionNotePath(notePath, '.famd')
    const companion = companionPath === notePath ? main : await exists(companionPath)
    let side = null
    if (pdf) {
      const file = await host.pdfSideFileFor(await host.vaultRoot(), notePath)
      side = await fsp.lstat(file.target).then((info) => (info.isFile() ? file.target : null), () => null)
    }
    return { kind: pdf ? 'pdf' : 'note', main, text: pdf ? null : main, companion, side, pdf: pdf ? main : null }
  }

  const worksheetDirectories = async (files) => {
    const text = await fsp.readFile(files.text ?? files.companion ?? files.main, 'utf8').catch(() => '')
    const found = []
    for (const id of files.text || files.companion ? host.worksheetIdsFromMarkdown(text) : []) {
      const { worksheetsDirectory } = await host.worksheetsDirectoryFor(id)
      found.push([id, worksheetsDirectory])
    }
    return found
  }

  const worksheetDocument = async (id) => {
    const { worksheetsDirectory } = await host.worksheetsDirectoryFor(id)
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
        load = { files: { ...files, worksheets: await worksheetDirectories(files) } }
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

  /** Runs `operation(target)` with the note's text and companion queues held; `target` is what is on disk now. */
  const withNote = (notePath, operation) => host.queueLogicalFileWrite(notePath, async () => {
    const pdf = isPdf(notePath)
    const textPath = pdf ? null : notePath
    const companionPath = host.companionNotePath(notePath, '.famd')
    const same = companionPath === notePath
    const main = (await host.resolveVaultPath(notePath, { expected: 'file', asContent: true })).target
    const companionFile = (await host.resolveVaultPath(companionPath, { allowMissing: true, expected: 'file' })).target
    const held = async () => {
      const info = await fsp.lstat(main)
      if ((info.mode & 0o222) === 0) throw problem('read-only')
      const rawText = same || !textPath ? null : (await host.readRegularFile(main)).toString('utf8')
      const companion = await host.readRegularFile(companionFile).then((bytes) => bytes.toString('utf8'), (error) => { if (error?.code === 'ENOENT') return null; throw error })
      const sideFile = pdf ? await host.pdfSideFileFor(await host.vaultRoot(), notePath) : null
      const side = sideFile ? await fsp.readFile(sideFile.target, 'utf8').catch((error) => { if (error?.code === 'ENOENT') return null; throw error }) : null
      const text = host.stripFamdPayload(host.toLf(host.stripBom(rawText ?? companion ?? '')))
      const worksheets = []
      let worksheetBytes = 0
      for (const id of host.worksheetIdsFromMarkdown(text)) {
        const found = await worksheetDocument(id)
        if (found) { worksheets.push(found.document); worksheetBytes += found.size }
      }
      return operation({
        notePath, pdf, same, main, companionFile, sideFile, rawText,
        text, companion, side, worksheets, worksheetBytes,
        mainBytes: pdf ? info.size : 0,
      })
    }
    const inner = same ? held : () => host.queueFileWrite(companionFile, held)
    return host.queueFileWrite(main, inner)
  })

  const forWorker = ({ text, companion, side, worksheets }) => ({ text, companion, side, worksheets })

  /** Writes a list of `{ write, restore }` in order; on a failure everything written goes back, in reverse. */
  const allOrNothing = async (jobs) => {
    const done = []
    try {
      for (const job of jobs) { done.push(job); await job.write() }
    } catch (error) {
      for (const job of done.reverse()) await job.restore().catch((restoreError) => console.warn('FaNotes: note insert restore failed:', restoreError?.code ?? restoreError?.message))
      throw error
    }
  }

  const writeJobs = (target, files, { pdf = null } = {}) => {
    const options = { encoding: 'utf8', mode: 0o600, keepAttributes: true }
    const jobs = []
    if (pdf) jobs.push({ write: () => host.atomicWrite(target.main, pdf.next, { mode: 0o600 }), restore: () => host.atomicWrite(target.main, pdf.previous, { mode: 0o600 }) })
    if (target.rawText !== null) {
      jobs.push({
        write: () => host.atomicWrite(target.main, host.composeMarkdownSave(target.rawText, files.text), options),
        restore: () => host.atomicWrite(target.main, target.rawText, options),
      })
    }
    jobs.push({
      write: () => host.atomicWrite(target.companionFile, files.companion, options),
      restore: () => (target.companion === null ? host.atomicWrite(target.companionFile, host.emptyCompanion(target.text), options) : host.atomicWrite(target.companionFile, target.companion, options)),
    })
    if (files.side && target.sideFile) {
      jobs.push({
        write: async () => {
          if (!target.sideFile.archived) await host.ensurePdfSideDirectory(await host.vaultRoot(), target.notePath.split('/').slice(0, -1).join('/'))
          await host.atomicWrite(target.sideFile.target, files.side, { encoding: 'utf8', mode: 0o600 })
        },
        restore: async () => { if (target.side !== null) await host.atomicWrite(target.sideFile.target, target.side, { encoding: 'utf8', mode: 0o600 }) },
      })
    }
    for (const document of files.moved ?? []) {
      const previous = target.worksheets.find((item) => item.id === document.id)
      jobs.push({ write: () => writeWorksheetJson(document), restore: () => writeWorksheetJson(previous) })
    }
    return jobs
  }

  const writeWorksheetJson = async (candidate) => {
    const document = host.validateWorksheetDocument(candidate, candidate.id)
    const { worksheetsDirectory } = await host.worksheetsDirectoryFor(document.id)
    const target = path.join(worksheetsDirectory, `${document.id}.json`)
    await host.queueFileWrite(target, () => host.atomicWrite(target, `${JSON.stringify(document, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 }))
  }

  /** The drawing library keeps the note's page too (the web client and older versions read it there). */
  const writeDrawingRecord = async (target, files) => {
    const id = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u.exec(files.text)?.[1]
    if (!id || !files.drawing) return
    const { assetsDirectory } = await host.ensureInternalAssetsDirectory()
    const file = path.join(assetsDirectory, `${id}.json`)
    await host.queueFileWrite(file, () => host.atomicWrite(file, files.drawing, { encoding: 'utf8', mode: 0o600 }))
  }

  const finish = async (target, files) => {
    host.invalidateFamdCompanion(host.companionNotePath(target.notePath, '.famd'))
    host.rememberNoteWrite(target.notePath)
    await writeDrawingRecord(target, files).catch((error) => console.warn('FaNotes: drawing record after note insert:', error?.code ?? error?.message))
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

  const storeEmbedded = async (session) => {
    if (!session.about.embedded.length) return
    for (const file of await session.thread.ask('embedded')) {
      const bytes = bytesOf(file.bytes)
      host.validateWorksheetBytes(bytes, file.extension)
      const directory = await insertedDirectory()
      const target = path.join(directory, `${file.sha256}${file.extension}`)
      // Named by content: the same picture is there once, and nothing is ever overwritten by something else.
      const there = await host.readRegularFile(target).catch(() => null)
      if (!there || sha256(there) !== file.sha256) await host.queueFileWrite(target, () => host.atomicWrite(target, bytes, { mode: 0o600 }))
    }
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
      let total = target.worksheetBytes + (pdfBytes ? pdfBytes.length : target.mainBytes)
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
      const written = []
      try {
        progress(0.7)
        await storeEmbedded(session)
        for (const entry of pictures) {
          written.push(entry.document.id)
          await host.writeNewWorksheet(entry)
        }
        await host.snapshotNoteHistory(notePath === host.companionNotePath(notePath, '.famd') || target.pdf ? host.companionNotePath(notePath, '.famd') : notePath, { force: true })
        const beforePdf = previousPdf ? await keepPdfCopy(notePath, previousPdf) : null
        await allOrNothing(writeJobs(target, files, { pdf: pdfBytes ? { next: pdfBytes, previous: previousPdf } : null }))
        await finish(target, files)
        remember(info.id, { notePath, step, worksheetIds: info.worksheetIds, state: 'in', pdf: beforePdf ? { before: beforePdf, after: null, beforeSha: sha256(previousPdf), afterSha: sha256(pdfBytes) } : null })
        progress(1)
        return { stepId: info.id, text: files.text, info }
      } catch (error) {
        for (const id of written) await host.deleteWorksheetFiles(id).catch(() => {})
        throw error
      } finally { session.writing = false }
    })
  }

  const remember = (id, step) => {
    steps.set(id, step)
    for (const [old, entry] of steps) {
      if (steps.size <= MAX_STEPS) break
      steps.delete(old)
      void dropFiles(entry)
    }
  }
  const stepOf = (id, state) => {
    const step = typeof id === 'string' && ID.test(id) ? steps.get(id) : null
    if (!step || step.state !== state) throw problem('step-gone')
    return step
  }

  /** The pictures of an insertion that was taken back stay for the redo; gone for good once that is no longer possible. */
  const dropFiles = async (step) => {
    if (step.state !== 'out') return
    for (const id of step.worksheetIds) {
      await host.deleteWorksheetFiles(id).catch(() => {})
      await host.journalWorksheet('remove', id, '').catch(() => {})
    }
  }

  /** What the window says about the open sheet: px the stored ink page covers, px the sheet is high. */
  const sheetOf = (value) => ({ shown: Math.max(0, Number(value?.shown) || 0), height: Math.min(200_000, Math.max(0, Number(value?.height) || 0)) })

  const change = async (stepId, op, sheet) => {
    const step = stepOf(stepId, op === 'undo' ? 'in' : 'out')
    const thread = new InsertThread()
    try {
      return await withNote(step.notePath, async (target) => {
        let pdf = null
        if (step.pdf) {
          const previous = await host.readRegularFile(target.main, MAX_PDF_BYTES)
          if (sha256(previous) !== (op === 'undo' ? step.pdf.afterSha : step.pdf.beforeSha)) throw problem(op === 'undo' ? 'undo-changed' : 'redo-changed')
          pdf = { previous, next: await readPdfCopy(step.notePath, op === 'undo' ? step.pdf.before : step.pdf.after) }
        }
        let result
        try {
          result = await thread.ask(op, { target: forWorker(target), step: step.step, sheet: sheetOf(sheet) })
        } catch (error) {
          if (error?.insertCode === 'changed') throw problem(op === 'undo' ? 'undo-changed' : 'redo-changed')
          throw error
        }
        if (pdf && op === 'undo' && !step.pdf.after) step.pdf.after = await keepPdfCopy(step.notePath, pdf.previous)
        await host.snapshotNoteHistory(target.pdf ? host.companionNotePath(step.notePath, '.famd') : step.notePath, { force: true })
        // Before the note lets go of them / after it has them again, so a crash in between never deletes a used picture.
        if (op === 'undo') for (const id of step.worksheetIds) await host.journalWorksheet('add', id, step.notePath)
        await allOrNothing(writeJobs(target, result.files, { pdf }))
        if (op === 'redo') for (const id of step.worksheetIds) await host.journalWorksheet('remove', id, '')
        await finish(target, result.files)
        step.state = op === 'undo' ? 'out' : 'in'
        if (result.step) step.step = result.step
        return { stepId, text: result.files.text }
      })
    } finally { thread.end() }
  }

  const adjust = async (stepId, dy, sheet) => {
    const step = stepOf(stepId, 'in')
    if (!Number.isFinite(dy) || Math.abs(dy) > 20_000 || step.pdf) throw problem('failed')
    const thread = new InsertThread()
    try {
      return await withNote(step.notePath, async (target) => {
        const result = await thread.ask('adjust', { target: forWorker(target), step: step.step, dy, sheet: sheetOf(sheet) })
        const jobs = writeJobs(target, result.files)
        for (const document of result.documents) {
          const previous = target.worksheets.find((item) => item.id === document.id)
          // A picture's own data (title, marks on it) may have been saved since: only its place changes.
          if (previous?.placement && document.placement) jobs.push({ write: () => writeWorksheetJson({ ...previous, placement: document.placement }), restore: () => writeWorksheetJson(previous) })
        }
        await allOrNothing(jobs)
        await finish(target, result.files)
        step.step = result.step
        return { stepId, text: result.files.text, sheet: result.sheet }
      })
    } finally { thread.end() }
  }

  const forget = async (ids) => {
    for (const id of Array.isArray(ids) ? ids.slice(0, 200) : []) {
      const step = steps.get(id)
      if (!step) continue
      steps.delete(id)
      await dropFiles(step)
    }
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
