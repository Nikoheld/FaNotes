// importSubjectBook must name the book after the picked file: it once used an undefined `fileNameHint` (copied from
// createPdfNoteFromSource) and threw a ReferenceError after the user had already chosen a PDF.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8')
const start = source.indexOf('handle(IPC.importSubjectBook')
assert.ok(start >= 0, 'importSubjectBook handler not found')
const end = source.indexOf('\n  handle(', start + 10)
const body = source.slice(start, end > 0 ? end : undefined)
assert.ok(!/\bfileNameHint\b/u.test(body), 'importSubjectBook uses the undefined fileNameHint')
assert.match(body, /splitName\(path\.basename\(selectedPath\)\)\.stem/u, 'the book title must come from the picked file name')
console.log('PASS importSubjectBook names the book after the picked file')
