// "Insert a note into this note": the window's part without the app: whose turn an undo is, links that keep their
// meaning, text cut into boxes at the right height, pages put into a PDF, and a sentence for every refusal.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'vite'
import { PDFDocument, degrees } from 'pdf-lib'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
let count = 0
const check = async (name, run) => { await run(); count += 1; console.log(`ok - ${name}`) }

try {
  const { endRedo, nextInsertStep, setStepState, withNewStep } = await server.ssrLoadModule('/src/lib/noteInsert/steps.ts')
  const { linksFromOtherFolder } = await server.ssrLoadModule('/src/lib/noteInsert/links.ts')
  const { splitTextBlocks, textBoxBlocks } = await server.ssrLoadModule('/src/lib/noteInsert/measure.ts')
  const { noteInsertMessage } = await server.ssrLoadModule('/src/lib/noteInsert/messages.ts')
  const { insertPdfPages } = await server.ssrLoadModule('/src/lib/pdfInsert.ts')
  const d = (undo, redo = 0) => ({ undo, redo })

  await check('an undo is the insertion\'s only when nothing was written since, a redo only right after its undo', () => {
    const step = { id: 'a', path: 'N.md', state: 'in', depths: { text: d(3), ink: d(2) } }
    const next = (direction, text, ink, path = 'N.md') => nextInsertStep([step], path, direction, { text, ink })?.id ?? null
    assert.equal(next('undo', d(3), d(2)), 'a')
    assert.equal(next('undo', d(4), d(2)), null, 'typed since')
    assert.equal(next('undo', d(3), d(3)), null, 'drawn since')
    assert.equal(next('undo', d(3), d(2), 'Andere.md'), null, 'another note')
    assert.equal(next('redo', d(3), d(2)), null, 'it is in')
    assert.equal(next('undo', d(3), d(0)), 'a', 'ink of another device arrived: the board starts a new history')
    assert.equal(next('undo', d(4), d(0)), null, 'typed since, whatever the board lost')
    step.state = 'out'
    assert.equal(next('undo', d(3), d(2)), null, 'it is out')
    assert.equal(next('redo', d(3), d(0)), null, 'a redo needs the very same place')
    assert.equal(next('redo', d(3), d(2)), 'a')
    assert.equal(next('redo', d(2, 1), d(2)), null, 'older typing was undone after it: that comes back first')
  })

  await check('a PDF note has no text editor, a note without ink no board', () => {
    const step = { id: 'a', path: 'N.pdf', state: 'in', depths: { text: null, ink: null } }
    assert.equal(nextInsertStep([step], 'N.pdf', 'undo', { text: null, ink: null })?.id, 'a')
    assert.equal(nextInsertStep([step], 'N.pdf', 'undo', { text: null, ink: d(0) })?.id, 'a')
    assert.equal(nextInsertStep([step], 'N.pdf', 'undo', { text: null, ink: d(1) }), null)
  })

  await check('new writing ends the redo of an insertion that was taken back, whatever the depths say', () => {
    const step = (id, ink, path = 'N.md') => ({ id, path, state: 'out', depths: { text: d(3), ink } })
    const next = (steps, ink, direction = 'redo') => nextInsertStep(steps, 'N.md', direction, { text: d(3), ink })?.id ?? null
    // An older stroke could be redone when the insertion was taken back (5/1); a new one is drawn and undone: 5/1 again.
    // The other two: an older stroke undone, then a new one drawn; no pen layer yet, then a first stroke drawn and undone.
    for (const [known, now] of [[d(5, 1), d(5, 1)], [d(5), d(5)], [null, d(0, 1)]]) {
      const steps = [step('a', known), step('b', known), step('c', known, 'Andere.md')]
      assert.equal(next(steps, now), 'a', 'nothing new was written')
      endRedo(steps, 'N.md')
      assert.equal(next(steps, now), null, 'the pen or the editor redoes its own step')
      assert.ok(!steps[2].ended, 'another note keeps its redo')
    }
    // Written on while the redo was still running: it is in all the same and can be taken back, and brought back after that.
    const steps = [step('a', d(5))]
    endRedo(steps, 'N.md')
    setStepState(steps[0], 'in')
    endRedo(steps, 'N.md')
    assert.equal(next(steps, d(5), 'undo'), 'a')
    setStepState(steps[0], 'out')
    assert.equal(next(steps, d(5)), 'a')
  })

  await check('two insertions go back newest first; a new one ends the redo of the old one', () => {
    const depths = { text: d(1), ink: null }
    const steps = [{ id: 'a', path: 'N.md', state: 'in', depths }, { id: 'b', path: 'N.md', state: 'in', depths }]
    assert.equal(nextInsertStep(steps, 'N.md', 'undo', depths).id, 'b')
    steps[1].state = 'out'
    assert.equal(nextInsertStep(steps, 'N.md', 'undo', depths).id, 'a')
    assert.equal(nextInsertStep(steps, 'N.md', 'redo', depths).id, 'b')
    const added = withNewStep(steps, { id: 'c', path: 'N.md', state: 'in', depths })
    assert.deepEqual([added.steps.map((step) => step.id), added.dropped], [['a', 'c'], ['b']])
  })

  await check('links mean the same from another folder; inner, web and outside links stay', () => {
    const file = (relativePath) => ({ kind: 'file', name: relativePath.split('/').pop(), relativePath })
    const tree = [file('Ziel.md'), { kind: 'folder', name: 'Fach', relativePath: 'Fach', children: [file('Fach/Quelle.md'), file('Fach/Nachbar.md'), file('Fach/Doppelt.md'), file('Fach/Mit Platz.png')] }, { kind: 'folder', name: 'Bio', relativePath: 'Bio', children: [file('Bio/Zelle.md'), file('Bio/Doppelt.md')] }]
    const map = (targets, source = 'Fach/Quelle.md', target = 'Ziel.md') => Object.fromEntries(linksFromOtherFolder(targets, [], source, target, tree))
    assert.deepEqual(map(['Nachbar.md', '#Titel', 'https://example.org', '../Bio/Zelle.md', 'Mit%20Platz.png']), { 'Nachbar.md': '/Fach/Nachbar.md', '../Bio/Zelle.md': '/Bio/Zelle.md', 'Mit%20Platz.png': '/Fach/Mit%20Platz.png' })
    assert.deepEqual(map(['[[Nachbar#Teil']), {}, 'a wiki link finds the only note of that name from everywhere')
    assert.deepEqual(map(['[[Doppelt#Teil'], 'Fach/Quelle.md', 'Bio/Zelle.md'), { '[[Doppelt#Teil': 'Fach/Doppelt.md#Teil' }, 'two notes of that name: the one the source meant')
    assert.deepEqual(map(['Nachbar.md'], 'Fach/Quelle.md', 'Fach/Anderes.md'), {}, 'the same folder')
    assert.deepEqual(map(['Nachbar.md'], null), {}, 'a file from outside the vault')
  })

  await check('text is cut between blocks only; every piece keeps the place of its first line', () => {
    const text = '# A\n\nzwei\nzeilig\n\n```\ncode\n\nmehr\n```\n\n\n| a |\n| - |\n\n<!-- fanotes-worksheet:x -->\n\nEnde'
    assert.deepEqual(splitTextBlocks(text).map(({ from, to }) => text.slice(from, to)), ['# A', 'zwei\nzeilig', '```\ncode\n\nmehr\n```', '| a |\n| - |', 'Ende'])
    const lineOf = (offset) => { const row = text.slice(0, offset).split('\n').length - 1; return { top: row * 20, bottom: row * 20 + 20 } }
    const pieces = textBoxBlocks(text, lineOf, 100)
    for (const piece of pieces) assert.equal(piece.top, text.slice(0, text.indexOf(piece.text.split('\n')[0])).split('\n').length * 20 - 20)
    assert.ok(pieces.every((piece) => piece.height <= 100 && !piece.text.includes('fanotes-')))
    assert.equal(textBoxBlocks(text, lineOf, 4000).length, 1, 'a short text stays one box')
  })

  await check('pages go behind the chosen page; the old ones keep size and order', async () => {
    const pdf = async (widths, turn = 0) => { const doc = await PDFDocument.create(); for (const width of widths) { const page = doc.addPage([width, 100]); if (turn) page.setRotation(degrees(turn)) } return doc.save() }
    const read = async (bytes) => (await PDFDocument.load(bytes)).getPages().map((page) => [page.getWidth(), page.getRotation().angle])
    const target = await pdf([10, 20, 30])
    assert.deepEqual(await read(await insertPdfPages(target, { source: await pdf([1, 2], 90) }, 1)), [[10, 0], [1, 90], [2, 90], [20, 0], [30, 0]])
    assert.deepEqual(await read(await insertPdfPages(target, { source: await pdf([1], 90), unturned: true }, 3)), [[10, 0], [20, 0], [30, 0], [1, 0]])
    for (const ruling of ['blank', 'dots', 'squares', 'grid', 'lines', 'millimeter']) {
      const made = await insertPdfPages(target, { blank: [{ width: 595, height: 842, offset: -36, scale: 0.66, left: 0 }, { width: 595, height: 900, offset: 1200, scale: 0.66, left: 40 }], ruling }, 2)
      assert.deepEqual((await read(made)).map(([width]) => width), [10, 20, 595, 595, 30])
    }
    await assert.rejects(insertPdfPages(target, { source: target }, 4))
    await assert.rejects(insertPdfPages(target, {}, 1))
  })

  await check('every reason has its own sentence, in all four languages', () => {
    const source = ['host.cjs', 'worker.mjs', 'core.mjs', 'pages.mjs'].map((name) => fs.readFileSync(new URL(`../electron/note-insert/${name}`, import.meta.url), 'utf8')).join('\n') + fs.readFileSync(new URL('../src/lib/noteInsert/run.ts', import.meta.url), 'utf8')
    const codes = new Set([...source.matchAll(/(?:problem|NoteInsertError|NoteInsertProblem)\('([a-z-]+)'/gu)].map((match) => match[1]))
    for (const code of ['failed', 'cancelled', 'changed']) codes.delete(code)
    assert.ok(codes.size > 25, String(codes.size))
    const general = noteInsertMessage('failed')
    const catalogs = ['en', 'fr', 'it'].map((language) => JSON.parse(fs.readFileSync(new URL(`../resources/i18n/${language}.json`, import.meta.url), 'utf8')))
    for (const code of [...codes, 'protected-pdf', 'live', 'failed']) {
      const sentence = noteInsertMessage(code)
      if (code !== 'failed') assert.notEqual(sentence, general, `no sentence for ${code}`)
      for (const catalog of catalogs) assert.ok(catalog[sentence], `${code} is not translated: ${sentence}`)
    }
  })
  console.log(`note insert window ok: ${count} checks`)
} finally { await server.close() }
