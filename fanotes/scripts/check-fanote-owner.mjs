// Whose X.famd is when a PDF and a text note have one name (docs/FANOTE_FORMAT.md 11.3): the shared cases of
// scripts/fixtures/famd-owner-cases.json. Checks that the file is well formed and that every expected answer follows from
// the rule as written there (`byRule`, a reference for the test, not app code). It only LISTS where today's
// `companionOwnerOf` answers differently. The same in android/core: FamdOwnerCasesTest.kt. Synthetic data only.
// Run: node scripts/check-fanote-owner.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fakePdf, T0, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const { companionOwnerOf, createImporter, waitsForPdf } = require('../electron/fanote-import.cjs')
const famdFormat = require('../electron/famd.cjs')

const data = JSON.parse(readFileSync(new URL('./fixtures/famd-owner-cases.json', import.meta.url), 'utf8'))

const NOTE_ORDER = ['.md', '.markdown', '.fanote']
const extensionOf = (name) => path.extname(name).toLowerCase()
const stemOf = (name) => name.slice(0, -path.extname(name).length)
const nameKey = (name) => stemOf(name).normalize('NFC').toLowerCase()
const ordered = (notes) => [...notes].sort((a, b) => NOTE_ORDER.indexOf(extensionOf(a.file)) - NOTE_ORDER.indexOf(extensionOf(b.file)))
const famdName = (entry) => entry.famd?.file ?? `${stemOf(entry.notes[0]?.file ?? entry.pdf)}.famd`

// ── The rule of 11.3, step by step ───────────────────────────────────────────────────────────────────────────────

const plain = (text) => text.replace(/\r\n/gu, '\n').trim()
const typedText = (text) => plain(text.replace(/<!--\s*fanotes-[\s\S]*?-->/gu, ''))
const inkLines = (text) => [...text.matchAll(/<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/gu)].map((match) => match[1])

const byRule = (entry) => {
  const notes = ordered(entry.notes)
  const { famd } = entry
  const pdfHere = entry.pdf !== null
  const unreadable = entry.unreadable ?? []
  const note = (step, file) => ({ owner: 'note', note: file, step })
  const pdf = (step) => ({ owner: 'pdf', step })
  const unclear = (step) => ({ owner: 'unclear', step })
  const ids = famd ? [...inkLines(famd.text), ...(famd.inkId ? [famd.inkId] : [])] : []
  const claim = famd && (notes.find(({ text }) => plain(text).length > 0 && plain(text) === plain(famd.text))
    ?? notes.find(({ text }) => inkLines(text).some((id) => ids.includes(id))))
  if (unreadable.length) return unclear(1)
  // A transfer alone does not take the file on disk from the note that claims it.
  if ((entry.pending ?? []).length) return claim ? { ...unclear(1), noteSide: 'note', note: claim.file } : unclear(1)
  if (!famd) return notes.length ? note(2, notes[0].file) : pdf(2)
  if (claim) return note(3, claim.file)
  if (!notes.length) return pdfHere ? pdf(4) : note(4, famdName(entry))
  if (famd.pdfFrame && (!typedText(famd.text) || !pdfHere)) return pdf(5)
  if (!pdfHere) return note(6, notes[0].file)
  if (typedText(famd.text)) return unclear(7)
  if (notes.some(({ text }) => !typedText(text))) return unclear(8)
  if (famd.pdfLayout) return pdf(9)
  return unclear(10)
}

/** What follows from an answer: the row of `outcomes` and the sentences of the two sides. */
const consequences = (entry, { owner, noteSide }) => {
  const pdfHere = entry.pdf !== null
  const unreadable = (entry.unreadable ?? []).length > 0
  const marks = Boolean(entry.famd) && (entry.famd.holds.length > 0 || entry.famd.text.includes('<!-- fanotes-pdf-marks-'))
  const outcome = unreadable ? 'unreadable'
    : noteSide === 'note' ? 'pending-claimed'
    : owner === 'unclear' ? 'unclear'
      : owner === 'pdf' ? (!pdfHere ? 'pdf-not-here' : entry.notes.length ? 'pdf' : 'no-note')
        : pdfHere ? 'note' : 'no-pdf'
  const pdfSays = !pdfHere || owner === 'pdf' ? null : unreadable || marks ? 'maybe-hidden' : 'name-taken'
  const noteSays = owner === 'pdf' && entry.notes.length ? (pdfHere ? 'pdf-has-name' : 'pdf-not-here') : null
  return { outcome, pdfSays, noteSays }
}

// ── The file ─────────────────────────────────────────────────────────────────────────────────────────────────────

const OPERATIONS = {
  show: ['famd', 'record', 'none'],
  writeText: ['md+famd', 'md'],
  write: ['famd', 'copy-then-famd', 'blocked', 'refused'],
  ...Object.fromEntries(['rename', 'move', 'delete', 'trash', 'duplicate', 'convert', 'import', 'share']
    .map((operation) => [operation, ['with-famd', 'alone', 'copy-then-with-famd', 'copy-then-alone', 'waits', 'refused']])),
}
const only = (value, keys) => assert.deepEqual(Object.keys(value).filter((key) => !keys.includes(key)), [], `unknown keys in ${JSON.stringify(value).slice(0, 120)}`)

test('the case file is well formed', () => {
  only(data, ['about', 'payload', 'outcomes', 'cases'])
  only(data.payload, ['ink', 'stroke', 'pdfLayout', 'textField', 'pageStats', 'updatedAt'])
  for (const [name, sides] of Object.entries(data.outcomes)) {
    assert.deepEqual(Object.keys(sides).sort(), ['note', 'pdf'], name)
    for (const [side, operations] of Object.entries(sides)) {
      if (operations === null) continue
      // A PDF has no text of its own to type into.
      const expected = Object.keys(OPERATIONS).filter((operation) => side === 'note' || operation !== 'writeText')
      assert.deepEqual(Object.keys(operations), expected, `${name}.${side}`)
      for (const [operation, value] of Object.entries(operations)) assert.ok(OPERATIONS[operation].includes(value), `${name}.${side}.${operation}: ${value}`)
    }
  }
  assert.equal(new Set(data.cases.map((entry) => entry.name)).size, data.cases.length, 'case names are unique')
  const inputs = new Set()
  for (const entry of data.cases) {
    only(entry, ['name', 'notes', 'famd', 'pdf', 'pending', 'unreadable', 'expect'])
    for (const note of entry.notes) {
      only(note, ['file', 'text'])
      assert.ok(NOTE_ORDER.includes(extensionOf(note.file)) && typeof note.text === 'string', entry.name)
    }
    assert.ok(entry.pdf === null || extensionOf(entry.pdf) === '.pdf', entry.name)
    if (entry.famd) {
      only(entry.famd, ['file', 'text', 'holds', 'inkId', 'pdfLayout', 'pdfFrame'])
      assert.equal(typeof entry.famd.text, 'string', entry.name)
      assert.ok(entry.famd.holds.every((kind) => ['ink', 'textFields'].includes(kind)), entry.name)
      if (entry.famd.inkId || entry.famd.pdfLayout) assert.ok(entry.famd.holds.includes('ink'), `${entry.name}: ink.id and pdfLayout need ink`)
      assert.ok([undefined, 1, 2].includes(entry.famd.pdfFrame), entry.name)
    } else assert.equal(entry.famd, null, entry.name)
    const files = [...entry.notes.map((note) => note.file), ...(entry.pdf ? [entry.pdf] : []), ...(entry.famd?.file ? [entry.famd.file] : [])]
    const all = [...files, ...(entry.pending ?? []), ...(entry.unreadable ?? []).filter((name) => name !== '.')]
    assert.equal(new Set(all.map(nameKey)).size, 1, `${entry.name}: one name`)
    only(entry.expect, ['owner', 'noteSide', 'note', 'step', 'outcome', 'pdfSays', 'noteSays'])
    if (entry.expect.noteSide) assert.deepEqual([entry.expect.owner, entry.expect.noteSide], ['unclear', 'note'], entry.name)
    assert.ok(entry.expect.outcome in data.outcomes, entry.name)
    const { expect, name, ...input } = entry
    inputs.add(JSON.stringify(input))
  }
  assert.equal(inputs.size, data.cases.length, 'no input twice')
})

test('every expected answer follows from the rule', () => {
  for (const entry of data.cases) {
    const answer = byRule(entry)
    assert.deepEqual({ ...answer, ...consequences(entry, answer) }, entry.expect, entry.name)
  }
  assert.deepEqual([...new Set(data.cases.map((entry) => entry.expect.step))].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  assert.deepEqual([...new Set(data.cases.map((entry) => entry.expect.outcome))].sort(), Object.keys(data.outcomes).sort())
})

// ── Today ────────────────────────────────────────────────────────────────────────────────────────────────────────

const famdText = (famd) => {
  const { payload } = data
  const ink = famd.holds.includes('ink')
    ? { ...payload.ink, strokes: [payload.stroke], ...(famd.inkId ? { id: famd.inkId } : {}), ...(famd.pdfLayout ? { pdfLayout: payload.pdfLayout } : {}) }
    : null
  return famdFormat.serializeFamd(famd.text, {
    updatedAt: payload.updatedAt,
    ink,
    pageStats: payload.pageStats,
    ...(famd.holds.includes('textFields') ? { textFields: [payload.textField] } : {}),
    ...(famd.pdfFrame ? { pdfFrame: famd.pdfFrame } : {}),
  })
}

/** What the conversion and the importer do today with these files: `note:<file>` or `pdf` (also: waits for its PDF). */
const today = async (root, entry) => {
  const archives = entry.notes.filter((note) => extensionOf(note.file) === '.fanote')
  // A typed archive is made the way a user gets one: by importing its text.
  for (const { file, text } of archives) await write(root, `${stemOf(file)}.md`, text)
  if (archives.length) await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
  const loose = ordered(entry.notes).filter((note) => extensionOf(note.file) !== '.fanote')
  for (const { file, text } of loose) await write(root, file, text)
  if (entry.pdf) await write(root, entry.pdf, fakePdf(64, 1))
  const famd = famdName(entry)
  await write(root, famd, famdText(entry.famd))
  const mains = [...loose.map((note) => note.file), ...(entry.pdf ? [entry.pdf] : [])]
  const loc = { physical: async (relative) => path.join(root, relative), candidates: (dir) => [path.join(root, dir)] }
  const index = await companionOwnerOf(loc, mains, famd)
  if (index < 0) return `note:${archives[0]?.file ?? famd}`
  if (mains[index] === entry.pdf) return 'pdf'
  return await waitsForPdf(loc, famd, mains[index]) ? 'pdf' : `note:${mains[index]}`
}

test("where today's companionOwnerOf answers differently (listed, not a failure)", async (t) => {
  const different = []
  let compared = 0
  for (const entry of data.cases) {
    // Today's function knows no transfer and no "unclear"; without a .famd there is nothing to own.
    if (!entry.famd || entry.pending || entry.unreadable) continue
    const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'famd-owner-'))
    try {
      const answer = await today(root, entry)
      const expected = entry.expect.owner === 'note' ? `note:${entry.expect.note}` : entry.expect.owner
      compared += 1
      if (answer !== expected) different.push(`${entry.name}: today ${answer}, rule ${expected}`)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
  t.diagnostic(`${different.length} of ${compared} comparable cases differ today`)
  for (const line of different) t.diagnostic(line)
})
