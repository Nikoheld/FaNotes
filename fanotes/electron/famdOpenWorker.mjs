/**
 * Parses and rewrites a heavy `.famd` off the Electron main thread.
 * The main process only sends a vault path it has already resolved.
 */
import { parentPort } from 'node:worker_threads'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { readFamdFacts } from './famdOwner.mjs'

const require = createRequire(import.meta.url)
const { composeFamdCompanion, openFamdFile, parseFamd, rewriteFamdText, stripFamdPayload } = require('./famd.cjs')
const { composeMarkdownSave } = require('./markdown-save.cjs')
const { dropsBlock } = require('./keep-before-sync.cjs')
const { composeInkSave } = require('./ink-arrival.cjs')
const { assertHeldVersion } = require('./note-save-guard.cjs')

const readOptional = (filePath) => {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

parentPort.on('message', (message) => {
  const id = message?.id
  try {
    if (message?.op === 'open') {
      const source = fs.readFileSync(message.filePath, 'utf8')
      if (message.maxChars && source.length > message.maxChars) {
        throw new Error('Die Datei ist zu groß.')
      }
      const result = openFamdFile(source)
      const buffer = result.packedInk?.columns?.buffer
      parentPort.postMessage({ id, ok: true, result }, buffer ? [buffer] : [])
      return
    }
    if (message?.op === 'ownerFacts') {
      parentPort.postMessage({ id, ok: true, result: readFamdFacts(fs.readFileSync(message.filePath, 'utf8'), { parseFamd, stripFamdPayload }) })
      return
    }
    if (message?.op === 'compose') {
      const existing = fs.readFileSync(message.filePath, 'utf8')
      if (message.maxChars && existing.length > message.maxChars) {
        throw new Error('Die Datei ist zu groß.')
      }
      // A guarded text save: the file must hold a version the window's text was made from (note-save-guard.cjs).
      assertHeldVersion(existing, message.expect ?? null, message.filePath)
      parentPort.postMessage({ id, ok: true, result: composeFamdCompanion(existing, message.markdown, undefined, message.paperStyle) })
      return
    }
    if (message?.op === 'composeInk') {
      // New ink travels as its JSON text: parsing it here keeps a large
      // drawing's objects off the main thread, which also forwards pen input.
      const existing = readOptional(message.filePath)
      if (message.maxChars && existing.length > message.maxChars) {
        throw new Error('Die Datei ist zu groß.')
      }
      parentPort.postMessage({ id, ok: true, result: composeInkSave({ existing, markdown: message.markdown, ink: JSON.parse(message.inkJson), paperStyle: message.paperStyle, known: message.known, apart: message.apart }) })
      return
    }
    if (message?.op === 'rewriteText') {
      const existing = readOptional(message.filePath)
      if (message.maxChars && existing.length > message.maxChars) {
        throw new Error('Die Datei ist zu groß.')
      }
      // A guarded text save: the file must hold a version the window's text was made from (note-save-guard.cjs).
      assertHeldVersion(existing, message.expect ?? null, message.filePath)
      parentPort.postMessage({ id, ok: true, result: rewriteFamdText(existing, message.markdown) })
      return
    }
    if (message?.op === 'composeMarkdown') {
      // A large `.md` save: the main thread already read the file and only writes the result.
      assertHeldVersion(message.existing ?? null, message.expect ?? null, message.filePath ?? 'note')
      parentPort.postMessage({ id, ok: true, result: composeMarkdownSave(message.existing ?? null, message.content, undefined, message.untouched === true) })
      return
    }
    if (message?.op === 'dropsBlock') {
      parentPort.postMessage({ id, ok: true, result: dropsBlock(message.here, message.after) })
      return
    }
    if (message?.op === 'inspectDrawing') {
      // Only the top-level fields go back; the strokes stay here.
      const document = JSON.parse(message.drawingJson)
      if (!document || typeof document !== 'object' || Array.isArray(document)) {
        throw new Error('Die Zeichnungsdaten sind kein gültiges JSON.')
      }
      const head = {}
      for (const key of Object.keys(document)) {
        if (key === 'strokes' || key === 'sections' || key === 'inkHistory') continue
        head[key] = document[key]
      }
      head.strokes = Array.isArray(document.strokes) ? [] : null
      parentPort.postMessage({ id, ok: true, result: head })
      return
    }
    parentPort.postMessage({ id, ok: false, message: 'Unbekannte Handschrift-Aufgabe.' })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, message: error instanceof Error ? error.message : 'Die Handschrift konnte nicht gelesen werden.' })
  }
})
