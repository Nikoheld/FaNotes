// Whose X.famd is when a PDF and a text note have one name (docs/FANOTE_FORMAT.md 11.3): the shared cases of
// scripts/fixtures/famd-owner-cases.json. Checks that the file is well formed and that every expected answer follows from
// the rule as written there (`byRule`, a reference for the test, not app code), and that the app gives the same answer:
// the rule itself, the reader on real files, the conversion and the importer. The same in android/core: FamdOwnerCasesTest.kt. Synthetic data only.
// Run: node scripts/check-fanote-owner.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { FAMD_OUTCOMES, famdFacts, famdOwner, newerFamd, ownerAsked, readFamdFacts, rowOf } from '../electron/famdOwner.mjs'
import { windowsName } from '../electron/windowsNames.mjs'
import { caseFamdText, readFamdOwnerCases } from './lib/famd-owner-cases.mjs'
import { fakePdf, T0, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const { UNCLEAR, companionOwnerOf, createImporter, waitsForPdf } = require('../electron/fanote-import.cjs')
const { createFamdOwners } = require('../electron/famd-owner.cjs')
const famdFormat = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')

const data = readFamdOwnerCases(path.join(import.meta.dirname, '..'))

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

const claimed = ({ notes: unordered, famd }) => {
  if (famd?.damaged) return undefined
  const notes = ordered(unordered)
  const ids = famd ? [...inkLines(famd.text), ...(famd.inkId ? [famd.inkId] : [])] : []
  return famd && (notes.find(({ text }) => plain(text).length > 0 && plain(text) === plain(famd.text))
    ?? notes.find(({ text }) => inkLines(text).some((id) => ids.includes(id))))
}
/** The file is claimed by a note and says that it was made on the PDF (a newer one may say it), which is here or on its way. */
const againstPdf = (entry, claim = claimed(entry)) => Boolean(claim) && Boolean(entry.famd.pdfFrame || entry.famd.pdfLayout || entry.famd.newer) && (entry.pdf !== null || (entry.pending ?? []).length > 0)

const byRule = (entry) => {
  const notes = ordered(entry.notes)
  // What the payload of a newer format says is not known.
  const famd = entry.famd?.newer ? { text: entry.famd.text, holds: entry.famd.holds } : entry.famd
  const pdfHere = entry.pdf !== null
  const unreadable = entry.unreadable ?? []
  const note = (step, file) => ({ owner: 'note', note: file, step })
  const pdf = (step) => ({ owner: 'pdf', step })
  const unclear = (step) => ({ owner: 'unclear', step })
  const claim = claimed(entry)
  const contradicts = againstPdf(entry, claim)
  if (unreadable.length) return unclear(1)
  // A transfer alone does not take the file on disk from the note that claims it.
  if ((entry.pending ?? []).length) return claim && !contradicts ? { ...unclear(1), noteSide: 'note', note: claim.file } : unclear(1)
  if (!famd) return notes.length ? note(2, notes[0].file) : pdf(2)
  if (famd.damaged && notes.length) return unclear(2)
  if (contradicts) return unclear(3)
  if (claim) return note(3, claim.file)
  if (!notes.length) return pdfHere ? pdf(4) : note(4, famdName(entry))
  if (famd.pdfFrame && (!typedText(famd.text) || !pdfHere)) return pdf(5)
  if (!pdfHere && !famd.pdfLayout) return note(6, notes[0].file)
  if (typedText(famd.text)) return unclear(7)
  if (notes.some(({ text }) => !typedText(text))) return unclear(8)
  if (famd.pdfLayout) return pdf(9)
  return unclear(10)
}

/** What follows from an answer: the row of `outcomes` and the sentences of the two sides. */
const consequences = (entry, { owner, noteSide }) => {
  const pdfHere = entry.pdf !== null
  const unreadable = (entry.unreadable ?? []).length > 0
  const marks = Boolean(entry.famd) && (entry.famd.holds.length > 0 || /<!--\s*fanotes-(?:pdf-marks-|worksheet:)/u.test(entry.famd.text))
  const outcome = unreadable ? 'unreadable'
    : entry.notes.length && (entry.famd?.damaged || entry.famd?.newer) ? (entry.famd.damaged ? 'damaged' : 'newer')
    : noteSide === 'note' ? 'pending-claimed'
    : owner === 'unclear' ? (againstPdf(entry) ? 'contradiction' : 'unclear')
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
  only(data, ['about', 'payload', 'outcomes', 'cases', 'links'])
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
      only(entry.famd, ['file', 'text', 'holds', 'inkId', 'pdfLayout', 'pdfFrame', 'damaged', 'newer'])
      assert.ok(!(entry.famd.damaged && entry.famd.newer), `${entry.name}: damaged or newer`)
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

// ── The app ──────────────────────────────────────────────────────────────────────────────────────────────────────

const famdText = (famd) => caseFamdText(data, famd, famdFormat)
const factsOf = (entry) => {
  if (!entry.famd) return null
  return { file: famdName(entry), ...readFamdFacts(famdText(entry.famd), famdFormat) }
}

test('famdOwner gives every expected answer', () => {
  assert.deepEqual(FAMD_OUTCOMES, data.outcomes)
  for (const entry of data.cases) {
    const input = { ...entry, famd: factsOf(entry) }
    assert.deepEqual(famdOwner(input), entry.expect, entry.name)
    // Asked wherever a text note has the name of a PDF or of handwriting on one.
    if (!ownerAsked(input)) assert.ok(['no-note', 'no-pdf'].includes(entry.expect.outcome), entry.name)
  }
})

const filled = async (entry, run) => {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'famd-owner-'))
  try {
    const archives = entry.notes.filter((note) => extensionOf(note.file) === '.fanote')
    // A typed archive is made the way a user gets one: by importing its text.
    for (const { file, text } of archives) await write(root, `${stemOf(file)}.md`, text)
    if (archives.length) await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
    const loose = ordered(entry.notes).filter((note) => extensionOf(note.file) !== '.fanote')
    for (const { file, text } of loose) await write(root, file, text)
    if (entry.pdf) await write(root, entry.pdf, fakePdf(64, 1))
    if (entry.famd) await write(root, famdName(entry), famdText(entry.famd))
    return await run(root, loose, archives)
  } finally { rmSync(root, { recursive: true, force: true }) }
}
const failing = (name) => { throw Object.assign(new Error(`EIO: ${name}`), { code: 'EIO' }) }
const readerOf = (root, entry) => {
  const bad = (name) => (entry.unreadable ?? []).includes(name)
  const at = (relative) => path.join(root, relative)
  return createFamdOwners({
    namesIn: async (dir) => (bad('.') ? failing('.') : readdir(at(dir))),
    statOf: async (relative) => lstat(at(relative)).then((info) => info, (error) => { if (error.code === 'ENOENT') return null; throw error }),
    readText: async (relative) => (bad(relative) ? failing(relative) : readFile(at(relative), 'utf8')),
    readBytes: async (relative) => readFile(at(relative)),
    archiveText: async (relative) => (await (await store.readFanoteFile(at(relative))).archive.readText('note.md')),
    writeNew: async (relative, bytes) => writeFile(at(relative), bytes, { flag: 'wx' }),
    pendingIn: () => entry.pending ?? [],
  })
}

test('the desktop reader gives the same answers for files on a disk', async () => {
  for (const entry of data.cases) await filled(entry, async (root, loose, archives) => {
    const owners = readerOf(root, entry)
    const input = { ...entry, famd: factsOf(entry) }
    const asks = ownerAsked(input)
    for (const file of [...loose.map((note) => note.file), ...archives.map((note) => `${stemOf(note.file)}.md`), ...(entry.pdf ? [entry.pdf, `${stemOf(entry.pdf)}.famd`] : [])]) {
      const asked = await owners.ask(file)
      if (!asks) { assert.equal(asked, null, `${entry.name}: ${file}`); continue }
      assert.ok(asked, `${entry.name}: ${file} is asked`)
      if (!(entry.unreadable ?? []).includes('.')) assert.deepEqual(asked.answer, entry.expect, `${entry.name}: ${file}`)
      const own = archives.length && extensionOf(file) === '.md' ? archives[0].file : extensionOf(file) === '.famd' ? entry.pdf : file
      if (!entry.unreadable) assert.deepEqual(asked.row, rowOf(entry.expect, input, own), `${entry.name}: ${file}`)
      else assert.equal(asked.answer.outcome, 'unreadable', `${entry.name}: ${file}`)
    }
  })
})

test('the conflict copy: the same bytes under the name of their hash, once, and never over another file', async () => {
  const entry = data.cases.find((item) => item.expect.outcome === 'unclear' && item.famd?.holds.includes('ink') && item.pdf && !item.pending)
  await filled(entry, async (root, loose) => {
    const owners = readerOf(root, entry)
    const [{ file }] = loose
    const before = await readFile(path.join(root, famdName(entry)))
    const { createHash } = require('node:crypto')
    const hash = createHash('sha256').update(before).digest('hex')
    const short = `${stemOf(file)} (Konflikt ${hash.slice(0, 8)}).famd`
    for (let round = 0; round < 2; round += 1) {
      const plan = await owners.before('rename', file)
      assert.equal(plan.follow, true)
      assert.deepEqual((await readdir(root)).filter((name) => name.includes('(Konflikt')), [short])
      assert.ok((await readFile(path.join(root, short))).equals(before))
    }
    await writeFile(path.join(root, short), 'something else')
    assert.equal((await owners.before('move', entry.pdf)).follow, false)
    assert.equal(await readFile(path.join(root, short), 'utf8'), 'something else')
    assert.ok((await readFile(path.join(root, `${stemOf(file)} (Konflikt ${hash}).famd`))).equals(before))
    // The PDF deleted: nothing is taken along and no copy is needed.
    assert.equal((await owners.before('trash', entry.pdf)).follow, false)
    assert.equal(await owners.pdfNameFor(entry.pdf), `${stemOf(entry.pdf)} (PDF).pdf`)
    await writeFile(path.join(root, `${stemOf(entry.pdf).toUpperCase()} (pdf).famd`), 'x')
    assert.equal(await owners.pdfNameFor(entry.pdf), `${stemOf(entry.pdf)} (PDF 2).pdf`)
  })
})

test('a name that Windows cannot hold: the copy and the own name of the PDF are mapped again, and count as they are known elsewhere', async () => {
  const entry = data.cases.find((item) => item.expect.outcome === 'unclear' && item.famd?.holds.includes('ink') && item.pdf && !item.pending)
  const [{ text }] = entry.notes
  for (const [stem, copyStem] of [['.fnw-Wer？', '.fnw-Wer？'], ['.fnw1-CON', 'CON']]) {
    const taken = `${copyStem} (PDF).famd`
    await withFiles({ [`${stem}.md`]: text, [`${stem}.pdf`]: fakePdf(64, 1), [`${stem}.famd`]: famdText(entry.famd), 'Wer? (PDF 2).famd': 'x', [taken]: 'x' }, async (root) => {
      const owners = readerOf(root, {})
      assert.equal((await owners.before('rename', `${stem}.md`)).follow, true)
      const { createHash } = require('node:crypto')
      const hash = createHash('sha256').update(famdText(entry.famd)).digest('hex')
      const copies = (await readdir(root)).filter((name) => name.includes('(Konflikt'))
      assert.deepEqual(copies, [`${copyStem} (Konflikt ${hash.slice(0, 8)}).famd`])
      assert.equal(await owners.pdfNameFor(`${stem}.pdf`), `${copyStem} (PDF ${stem === '.fnw1-CON' ? 2 : 3}).pdf`)
    })
  }
  // The PDF is an archive already, its handwriting still loose beside the note: the archive is found under the name it got.
  for (const archive of ['CON (PDF).fanote', '.fnw1-CON (PDF).fanote', 'CONRAD.fanote']) await withFiles({ '.fnw1-CON.md': '# Notiz\n', '.fnw1-CON.famd': famdText({ text: '', holds: ['ink'] }), [archive]: 'x' }, async (root) => {
    const at = (relative) => path.join(root, relative)
    const owners = createFamdOwners({
      namesIn: async () => readdir(root), statOf: async (relative) => lstat(at(relative)).catch((error) => { if (error.code === 'ENOENT') return null; throw error }),
      readText: async (relative) => readFile(at(relative), 'utf8'), readBytes: async (relative) => readFile(at(relative)), archiveText: async () => null, pdfArchive: async () => true, writeNew: async () => assert.fail('no copy'),
    })
    const asked = await owners.ask('.fnw1-CON.md')
    assert.equal(asked?.row.show === 'famd' || asked === null, archive === 'CONRAD.fanote', archive)
  })
})

test('names Windows had to change: the three files of one name are found by the name they have elsewhere, whatever each is called here', async () => {
  const entry = data.cases.find((item) => item.expect.owner === 'pdf' && item.famd?.holds.includes('ink') && item.pdf && item.notes.length === 1 && !item.pending && !item.unreadable && extensionOf(item.notes[0].file) === '.md')
  const [{ text }] = entry.notes
  const composed = 'Zelle\u0308?'.normalize('NFC'), apart = composed.normalize('NFD')
  const mapped = (name, slot) => windowsName(name, slot)
  for (const [what, note, pdf, famd] of [
    ['other numbers', mapped('Wer?.md', 0), mapped('Wer?.pdf', 1), mapped('Wer?.famd', 2)],
    ['upper and lower case', mapped('Wer?.md', 0), mapped('WER?.pdf', 1), mapped('wer?.famd', 2)],
    ['NFC and NFD', mapped(`${composed}.md`, 0), mapped(`${apart}.pdf`, 0), mapped(`${composed}.famd`, 0)],
    ['a device name', mapped('CON.md', 1), mapped('con.pdf', 2), mapped('Con.famd', 3)],
    ['only the handwriting is changed', 'Wer~1.md', 'Wer~1.pdf', mapped('Wer~1.famd', 0)],
  ]) await withFiles({ [note]: text, [pdf]: fakePdf(64, 1), [famd]: famdText(entry.famd), 'Andere.famd': 'x' }, async (root) => {
    const owners = readerOf(root, {})
    const [ofPdf, ofNote] = [await owners.ask(pdf), await owners.ask(note)]
    assert.deepEqual([ofPdf?.answer.owner, ofPdf?.row.show, ofPdf?.row.write], ['pdf', 'famd', 'famd'], what)
    assert.notEqual(ofNote?.row.show, 'famd', what)
    // The PDF reads and writes the file that is there, and does not begin a second one.
    assert.equal(await owners.famdFor(pdf), famd, what)
    assert.equal((await owners.before('trash', note)).follow, false, what)
    assert.equal((await owners.before('rename', pdf)).follow, true, what)
  })
  // Without a changed name it is the usual one, there or not.
  await withFiles({ 'A.pdf': fakePdf(64, 1), 'a.famd': 'x' }, async (root) => { assert.equal(await readerOf(root, {}).famdFor('A.pdf'), 'A.famd') })
})

/**
 * No PDF is here and nothing says that one comes: it is still being sent, was deleted, or never was in this vault. A list of its own
 * until the shared case file has these (agreed with the tablet). `[name, text of the note, the famd, owner, step, copy before it goes]`
 */
const NO_PDF = [
  ['pdfLayout, nothing typed', '# A\n', { text: '', pdfLayout: true }, 'pdf', 9, false],
  ['pdfLayout, only the line of the ink', '# A\n', { text: '<!-- fanotes-ink:ink-pdf -->\n', pdfLayout: true }, 'pdf', 9, false],
  ['pdfLayout, typed text no note claims', '# A\n', { text: '# Etwas anderes\n', pdfLayout: true }, 'unclear', 7, true],
  ['pdfLayout beside a blank note', '', { text: '', pdfLayout: true }, 'unclear', 8, true],
  ['pdfFrame, nothing typed', '# A\n', { text: '', pdfFrame: 2 }, 'pdf', 5, false],
  ['pdfFrame, typed text no note claims', '# A\n', { text: '# Etwas anderes\n', pdfFrame: 2 }, 'pdf', 5, false],
  ['pdfFrame beside a blank note', '', { text: '', pdfFrame: 1 }, 'pdf', 5, false],
  ['a claim with pdfFrame', '# A\n', { text: '# A\n', pdfFrame: 2 }, 'note', 3, false],
  ['a claim with pdfLayout', '# A\n', { text: '# A\n', pdfLayout: true }, 'note', 3, false],
]
test('handwriting made on a PDF that is not here: not the note\'s without a claim, and nothing changes or takes it without a copy', async () => {
  for (const [name, text, shape, owner, step, copied] of NO_PDF) {
    const entry = { notes: [{ file: 'A.md', text }], famd: { ...shape, holds: ['ink'] }, pdf: null }
    const answer = famdOwner({ ...entry, famd: factsOf(entry) })
    assert.deepEqual([answer.owner, answer.step], [owner, step], name)
    const planted = famdText(entry.famd)
    await withFiles({ 'A.md': text, 'A.famd': planted }, async (root) => {
      const owners = readerOf(root, entry)
      const { row } = await owners.ask('A.md')
      assert.equal(row.writeText, owner === 'note' ? 'md+famd' : 'md', name)
      for (const operation of ['trash', 'rename', 'move']) {
        assert.equal((await owners.before(operation, 'A.md')).follow, owner !== 'pdf', `${name}: ${operation}`)
        const copies = await copiesIn(root)
        assert.equal(copies.length, copied ? 1 : 0, `${name}: ${operation}`)
        for (const copy of copies) { assert.equal(await readFile(path.join(root, copy), 'utf8'), planted, name); rmSync(path.join(root, copy)) }
      }
      if (owner === 'note') return
      await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
      assert.equal(await readFile(path.join(root, 'A.famd'), 'utf8').catch(() => 'gone'), planted, `${name}: converted`)
      for (const file of (await readdir(root)).filter((one) => one.endsWith('.fanote'))) assert.ok(!(await store.readFanoteFile(path.join(root, file))).archive.names.includes('note.famd'), `${name}: ${file} holds no ink`)
    })
  }
})

/** What the conversion and the importer do with these files: `note:<file>`, `pdf` (also: waits for its PDF) or `unclear`. */
test('the importer and the conversion decide the same', async () => {
  for (const entry of data.cases) {
    // A transfer and a file that cannot be read stop them before this question; without a .famd there is nothing to own.
    if (!entry.famd || entry.pending || entry.unreadable) continue
    // Nobody can read what is in it: whoever it is given to, a run leaves every file of the name as it is.
    const closed = Boolean(entry.famd.damaged || entry.famd.newer)
    if (closed) await filled(entry, async (root) => {
      const files = async () => Promise.all((await readdir(root)).filter((name) => !name.startsWith('.')).sort().map(async (name) => [name, (await readFile(path.join(root, name))).toString('latin1')]))
      const before = await files()
      const { left } = await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
      assert.ok(left.length > 0, entry.name)
      assert.deepEqual(await files(), before, entry.name)
    })
    const answer = await filled(entry, async (root, loose, archives) => {
      const mains = [...loose.map((note) => note.file), ...(entry.pdf ? [entry.pdf] : [])]
      const loc = { physical: async (relative) => path.join(root, relative), candidates: (dir) => [path.join(root, dir)] }
      const famd = famdName(entry)
      const index = await companionOwnerOf(loc, mains, famd)
      if (index === UNCLEAR) return 'unclear'
      if (index < 0) return `note:${archives[0]?.file ?? famd}`
      if (mains[index] === entry.pdf) return 'pdf'
      return await waitsForPdf(loc, famd, mains[index]) ? 'pdf' : `note:${mains[index]}`
    })
    // A text alone has the file without a question; that it is closed says the look at its bytes (above).
    if (closed && !entry.pdf) { assert.equal(answer, `note:${entry.notes[0].file}`, entry.name); continue }
    assert.equal(answer, entry.expect.owner === 'note' ? `note:${entry.expect.note}` : entry.expect.owner, entry.name)
  }
})

// ── Read, but damaged ────────────────────────────────────────────────────────────────────────────────────────────

const INK = famdText({ text: '# A\n', holds: ['ink'], pdfFrame: undefined })
const v1 = famdFormat.serializeFamd('# A\n', { updatedAt: data.payload.updatedAt, ink: { ...data.payload.ink, strokes: [data.payload.stroke] } }, 'v1')
const headerAt = (text) => text.lastIndexOf('<!-- fanotes-famd')
/** The same text in front, so the note claims the file by its text; only the payload is broken. */
const DAMAGED = {
  'cut off': INK.slice(0, -40),
  'one byte changed (checksum)': INK.replace('"schema"', '"schemo"'),
  'cut in the header': INK.slice(0, headerAt(INK) + 30),
  'v1, cut off': v1.slice(0, -40),
  'v1, no JSON': v1.replace(/\{/u, '['),
  'zeros after a power cut': '\0'.repeat(300),
}
const NEWER = v1.replaceAll('fanotes-famd-v1', 'fanotes-famd-v3')
const withFiles = async (files, run) => {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'famd-damaged-'))
  try { for (const [file, content] of Object.entries(files)) await write(root, file, content); return await run(root) } finally { rmSync(root, { recursive: true, force: true }) }
}
const copiesIn = async (root) => (await readdir(root)).filter((name) => name.includes('(Konflikt'))

test('a damaged file is told from a sound one, from one without a payload and from a newer version', () => {
  assert.ok(headerAt(INK) > 0 && headerAt(v1) > 0)
  for (const [what, text] of Object.entries(DAMAGED)) {
    const facts = readFamdFacts(text, famdFormat)
    assert.deepEqual([facts.damaged, facts.marks], [true, true], what)
  }
  for (const [what, text] of Object.entries({ sound: INK, 'sound v1': v1, 'text alone': '# A\n', empty: '', newer: NEWER })) assert.equal(readFamdFacts(text, famdFormat).damaged, undefined, what)
})

test('damaged: unclear before any claim; the note takes it along with a copy first when a PDF is here or comes, the PDF goes alone', async () => {
  for (const [what, content] of Object.entries(DAMAGED)) for (const [where, pdf, pending] of [['PDF here', true, []], ['PDF comes', false, ['A.pdf']], ['no PDF', false, []]]) {
    await withFiles({ 'A.md': '# A\n', 'A.famd': content, ...(pdf ? { 'A.pdf': fakePdf(64, 1) } : {}) }, async (root) => {
      const label = `${what}, ${where}`
      const owners = readerOf(root, { pending })
      const bytes = await readFile(path.join(root, 'A.famd'))
      const note = await owners.ask('A.md')
      assert.deepEqual([note.answer.owner, note.answer.outcome, note.row.write, note.row.writeText, note.row.convert, note.row.import], ['unclear', 'damaged', 'refused', 'md', 'waits', 'waits'], label)
      if (pdf) {
        assert.equal((await owners.before('trash', 'A.pdf')).follow, false, label)
        assert.deepEqual([(await owners.ask('A.pdf')).row.show, (await owners.ask('A.pdf')).answer.pdfSays], ['none', 'maybe-hidden'], label)
      }
      for (const file of pdf ? ['A.md', 'A.pdf'] : ['A.md']) await assert.rejects(owners.before('share', file), /nichts geteilt/u, `${label}: ${file}`)
      assert.deepEqual(await copiesIn(root), [], label)
      for (const operation of ['rename', 'move', 'delete', 'trash', 'duplicate']) {
        assert.equal((await owners.before(operation, 'A.md')).follow, true, `${label}: ${operation}`)
        const copies = await copiesIn(root)
        // A duplicate changes nothing of the file.
        assert.equal(copies.length, operation !== 'duplicate' && (pdf || pending.length) ? 1 : 0, `${label}: ${operation}`)
        for (const copy of copies) assert.ok((await readFile(path.join(root, copy))).equals(bytes), `${label}: ${operation}`)
        for (const copy of copies) rmSync(path.join(root, copy))
      }
      assert.ok((await readFile(path.join(root, 'A.famd'))).equals(bytes), label)
    })
  }
})

test('the handwriting cannot be read now: the PDF keeps its name and is not shared, for its ink would stay behind', async () => {
  await withFiles({ 'A.md': '# A\n', 'A.pdf': fakePdf(64, 1), 'A.famd': INK }, async (root) => {
    const owners = readerOf(root, { unreadable: ['A.famd'] })
    for (const operation of ['rename', 'move', 'share']) await assert.rejects(owners.before(operation, 'A.pdf'), undefined, operation)
    assert.equal((await owners.before('trash', 'A.pdf')).follow, false)
    assert.deepEqual((await readdir(root)).sort(), ['A.famd', 'A.md', 'A.pdf'])
  })
})

/** What can lie in front of the payload alone, without a stroke or box in it. */
const BODY = {
  'a pasted picture': [famdText({ text: '<!-- fanotes-worksheet:bild-1 -->\n', holds: [] }), true],
  'two pictures and no payload': ['<!-- fanotes-worksheet:bild-1 -->\n<!-- fanotes-worksheet:bild-2 -->\n', true],
  'a highlight': [famdText({ text: '<!-- fanotes-pdf-marks-v1\n{"marks":[{"id":"m1","page":1,"quote":"Kern","kind":"highlight"}]}\n-->\n', holds: [] }), true],
  'typed words': [famdText({ text: 'Seite 3 lernen.\n', holds: [] }), true],
  'page statistics only': [famdText({ text: '', holds: [] }), false],
}
test('content that lies only in the text part of a PDF\'s file: a copy before every change, and nothing is converted', async () => {
  for (const [what, [content, counts]] of Object.entries(BODY)) await withFiles({ 'A.md': '# A\n', 'A.pdf': fakePdf(64, 1), 'A.famd': content }, async (root) => {
    const owners = readerOf(root, {})
    const asked = await owners.ask('A.md')
    assert.deepEqual([asked.answer.outcome, asked.row.writeText, asked.row.write, (await owners.ask('A.pdf')).row.write], ['unclear', 'md', 'copy-then-famd', 'blocked'], what)
    const copied = async (label) => {
      const copies = await copiesIn(root)
      assert.equal(copies.length, counts ? 1 : 0, label)
      for (const copy of copies) { assert.equal(await readFile(path.join(root, copy), 'utf8'), content, label); rmSync(path.join(root, copy)) }
      assert.equal(await readFile(path.join(root, 'A.famd'), 'utf8'), content, label)
    }
    await owners.keepCopy(asked, { writing: true })
    await copied(`${what}: a stroke, box or picture in the note`)
    for (const operation of ['rename', 'move', 'trash', 'delete']) { assert.equal((await owners.before(operation, 'A.md')).follow, true); await copied(`${what}: ${operation} of the note`) }
    for (const operation of ['rename', 'move']) { assert.equal((await owners.before(operation, 'A.pdf')).follow, false); await copied(`${what}: ${operation} of the PDF`) }
    for (const [operation, file] of [['trash', 'A.pdf'], ['share', 'A.pdf'], ['share', 'A.md'], ['duplicate', 'A.md']]) {
      await owners.before(operation, file)
      assert.deepEqual([await copiesIn(root), await readFile(path.join(root, 'A.famd'), 'utf8')], [[], content], `${what}: ${operation} of ${file} leaves the file`)
    }
    const { left } = await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
    assert.ok(left.length > 0, `${what}: named as waiting`)
    assert.deepEqual([(await readdir(root)).filter((name) => /^A/u.test(name)).sort(), await readFile(path.join(root, 'A.famd'), 'utf8')], [['A.famd', 'A.md', 'A.pdf'], content], `${what}: not converted`)
  })
})

/** Files of a later version: the schema, the header, both, another word where the version stands. */
const LATER = {
  schema: NEWER,
  'v3 header': v1.replace('fanotes-famd:v1', 'fanotes-famd:v3').replaceAll('fanotes-famd-v1', 'fanotes-famd-v3'),
  'v3 header, no count': '# A\n\n<!-- fanotes-famd:v3 -->\n{"schema":"fanotes-famd-v3","ink":{}}\n',
  'another word': '# A\n\n<!-- fanotes-famd:next chars=9 -->\nabcdefghi\n',
}

test('of a later version: nobody writes into it, it goes along byte for byte, and no writer replaces it', async () => {
  for (const [what, content] of Object.entries(LATER)) {
    const facts = readFamdFacts(content, famdFormat)
    assert.deepEqual([facts.newer, facts.damaged, facts.marks, newerFamd(content), famdFormat.famdLooksStored(content)], [true, undefined, true, true, true], what)
    for (const pdf of [true, false]) await withFiles({ 'A.md': '# A\n', 'A.famd': content, ...(pdf ? { 'A.pdf': fakePdf(64, 1) } : {}) }, async (root) => {
      const label = `${what}, PDF ${pdf}`
      const owners = readerOf(root, {})
      const { answer, row } = await owners.ask('A.md')
      assert.deepEqual([answer.owner, answer.outcome, row.write, row.writeText, row.convert, row.import], ['unclear', 'newer', 'refused', 'md', 'waits', 'waits'], label)
      for (const file of pdf ? ['A.md', 'A.pdf'] : ['A.md']) await assert.rejects(owners.before('share', file), { famdOwner: 'newer', message: /neueren Version der App\. Darum wird nichts geteilt/u }, `${label}: ${file}`)
      await assert.rejects(owners.before('duplicate', 'A.md'), { famdOwner: 'newer', message: /neueren Version der App\. Darum wird die Notiz nicht dupliziert/u }, label)
      assert.deepEqual(await copiesIn(root), [], label)
      for (const operation of ['rename', 'move', 'delete', 'trash']) assert.equal((await owners.before(operation, 'A.md')).follow, true, label)
      const copies = await copiesIn(root)
      assert.equal(copies.length, pdf ? 1 : 0, label)
      for (const copy of copies) { assert.equal(await readFile(path.join(root, copy), 'utf8'), content, label); rmSync(path.join(root, copy)) }
      const { left } = await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
      assert.ok(left.length > 0, label)
      assert.deepEqual([await readFile(path.join(root, 'A.famd'), 'utf8'), await readFile(path.join(root, 'A.md'), 'utf8')], [content, '# A\n'], label)
    })
    // Also where no note shares the name, so nobody asks.
    assert.throws(() => famdFormat.composeFamdCompanion(content, '# A\n\nMehr.\n', undefined, 'blank'), undefined, `${what}: text`)
    assert.throws(() => famdFormat.composeFamdCompanion(content, '# A\n', data.payload.ink, 'blank'), undefined, `${what}: ink`)
    assert.throws(() => famdFormat.rewriteFamdText(content, '# A\n\nMehr.\n'), undefined, `${what}: page of its own`)
  }
  // What somebody types about a header is text, and a sound payload stays sound under it.
  for (const text of ['Der Kopf heisst <!-- fanotes-famd:v3 chars=5 -->\n', '<!-- fanotes-famd:v3 ist neu -->\nMehr.\n']) {
    assert.equal(newerFamd(text), false, text)
    assert.ok(famdFormat.composeFamdCompanion(famdText({ text, holds: ['ink'] }), `${text}Mehr.\n`, undefined, 'blank').includes('Mehr.'))
  }
  const above = famdText({ text: '<!-- fanotes-famd:v3 chars=5 -->\n', holds: ['ink'] })
  assert.equal(readFamdFacts(above, famdFormat).newer, undefined)
})

test('a claim against what the file says of the PDF: the claiming note takes it with a copy, and goes on writing without a pile of copies', async () => {
  const text = '# Zellen\n\nEin Wort.\n<!-- fanotes-ink:ink-note -->\n'
  const drawnOn = famdText({ text, holds: ['ink'], pdfLayout: true })
  for (const first of ['A.md', 'A.markdown']) await withFiles({ 'A.md': first === 'A.md' ? text : '# Andere\n', 'A.markdown': first === 'A.markdown' ? text : '# Andere\n', 'A.pdf': fakePdf(64, 1), 'A.famd': drawnOn }, async (root) => {
    const other = first === 'A.md' ? 'A.markdown' : 'A.md'
    let owners = readerOf(root, {})
    const asked = await owners.ask(first)
    assert.deepEqual([asked.answer.owner, asked.answer.step, asked.row.show, asked.row.writeText, asked.row.write], ['unclear', 3, 'famd', 'md', 'copy-then-famd'], first)
    assert.deepEqual([(await owners.ask(other)).row.show, (await owners.before('trash', other)).follow], ['record', false], other)
    assert.deepEqual([(await owners.ask('A.pdf')).row.write, (await owners.before('trash', 'A.pdf')).follow], ['blocked', false])
    assert.deepEqual(await copiesIn(root), [])
    await owners.keepCopy(asked, { writing: true })
    const [copy, ...more] = await copiesIn(root)
    assert.deepEqual([more, await readFile(path.join(root, copy), 'utf8')], [[], drawnOn])
    // Written on, and the app started again: no further copy for a stroke, but one before the file itself goes.
    await writeFile(path.join(root, 'A.famd'), famdText({ text: `${text}Mehr.\n`, holds: ['ink'], pdfLayout: true }))
    owners = readerOf(root, {})
    await owners.keepCopy(await owners.ask(first), { writing: true })
    assert.equal((await copiesIn(root)).length, 1)
    assert.equal((await owners.before('rename', first)).follow, true)
    assert.equal((await owners.before('rename', first)).follow, true)
    assert.equal((await copiesIn(root)).length, 2)
    // A copy that cannot be kept stops everything.
    const full = createFamdOwners({ namesIn: async () => readdir(root), statOf: async (relative) => lstat(path.join(root, relative)).catch(() => null), readText: async (relative) => readFile(path.join(root, relative), 'utf8'), readBytes: async (relative) => readFile(path.join(root, relative)), archiveText: async () => null, writeNew: async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) } })
    for (const file of await copiesIn(root)) rmSync(path.join(root, file))
    for (const operation of ['rename', 'move', 'trash']) await assert.rejects(full.before(operation, first), { code: 'ENOSPC' })
  })
})

test('damaged, converting and importing: every file of the name stays byte for byte', async () => {
  for (const pdf of [true, false]) for (const [what, content] of Object.entries(DAMAGED)) await withFiles({ 'A.md': '# A\n', 'A.famd': content, ...(pdf ? { 'A.pdf': fakePdf(64, 1) } : {}) }, async (root) => {
    const names = (await readdir(root)).sort()
    const before = await Promise.all(names.map((name) => readFile(path.join(root, name))))
    const { left } = await createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, settleMs: 0 }).run(root, { exclude: [] })
    assert.deepEqual((await readdir(root)).filter((name) => !name.startsWith('.')).sort(), names, `${what}, PDF ${pdf}`)
    for (const [at, name] of names.entries()) assert.ok((await readFile(path.join(root, name))).equals(before[at]), `${what}: ${name}`)
    assert.ok(left.some((item) => item.reason === 'damaged'), `${what}: ${JSON.stringify(left)}`)
  })
})

test('a file that cannot be read refuses every operation of the note, also without a PDF', async () => {
  for (const pdf of [true, false]) await withFiles({ 'A.md': '# A\n', 'A.famd': INK, ...(pdf ? { 'A.pdf': fakePdf(64, 1) } : {}) }, async (root) => {
    const owners = readerOf(root, { unreadable: ['A.famd'] })
    for (const operation of ['rename', 'move', 'delete', 'trash', 'duplicate', 'share']) await assert.rejects(owners.before(operation, 'A.md'), { code: 'famd-owner' }, `${operation}, PDF ${pdf}`)
  })
})

test('a save reads nothing for this question; a rename reads the file once', async () => {
  await withFiles({ 'A.md': '# A\n', 'A.famd': INK }, async (root) => {
    let read = 0
    const files = {
      namesIn: async () => readdir(root), statOf: async (relative) => lstat(path.join(root, relative)).catch((error) => { if (error.code === 'ENOENT') return null; throw error }),
      readText: async (relative) => { if (relative === 'A.famd') read += 1; return readFile(path.join(root, relative), 'utf8') },
      readBytes: async (relative) => { read += 1; return readFile(path.join(root, relative)) }, archiveText: async () => null, writeNew: async () => assert.fail('no copy'),
    }
    const owners = createFamdOwners(files)
    assert.equal(await owners.ask('A.md'), null)
    assert.equal(read, 1, 'when the note is opened')
    for (let save = 0; save < 5; save += 1) {
      assert.equal(await owners.ask('A.md'), null)
      await writeFile(path.join(root, 'A.famd'), `${famdText({ text: `# A ${save}\n`, holds: ['ink'] })}${' '.repeat(save)}`)
      await owners.saved('A.famd')
    }
    assert.equal(read, 1, 'five saves')
    // Somebody else wrote it: looked at again.
    await writeFile(path.join(root, 'A.famd'), DAMAGED['cut off'])
    assert.equal((await owners.ask('A.md')).answer.outcome, 'damaged')
    assert.equal(read, 2)
    await owners.before('rename', 'A.md')
    assert.equal(read, 2)
    const fresh = createFamdOwners(files)
    await fresh.before('rename', 'A.md')
    assert.equal(read, 3, 'a rename without anything known')
  })
})
