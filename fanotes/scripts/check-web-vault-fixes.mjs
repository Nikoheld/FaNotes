// Beta8 fixes in the web vault and split pane (pure parts plus wiring checks):
//   - split pane: a board is only shown for the note whose ink was loaded, so A's ink is never saved to B's path
//   - web vault: a free PDF name also respects the `.famd` of a same-stem note; folder rename/move carries PDFs
//   - website viewer: story paragraphs sort by code point like the editor
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })

try {
  // Split pane: path A's document must never be handed to a board that saves for path B.
  const { splitInkBoardFor } = await server.ssrLoadModule('/src/lib/splitInk.ts')
  const loadedA = { path: 'A.md', document: { id: 'ink-a' } }
  assert.equal(splitInkBoardFor(loadedA, 'A.md'), loadedA)
  assert.equal(splitInkBoardFor(loadedA, 'B.md'), null, 'while B loads there is no board holding A strokes')
  assert.equal(splitInkBoardFor(null, 'B.md'), null)
  assert.deepEqual(splitInkBoardFor({ path: 'B.md', document: null }, 'B.md'), { path: 'B.md', document: null }, 'a note without ink still gets a (blank) board')
  const split = read('src/components/SplitInkEditor.tsx')
  assert.match(split, /splitInkBoardFor\(loaded, noteName\)/u)
  assert.match(split, /<DrawingBoard\s+key=\{noteName\}/u, 'the board is keyed by its note')
  assert.match(split, /onSaveDrawing\(payload, payload\.notePath \?\? path\)/u, 'the save is bound to the note the board says it is of, not the current prop')
  assert.doesNotMatch(split, /onSaveDrawing\(payload, path\)/u)

  // Web vault paths.
  const { uniqueVaultPath, entriesBelowFolder } = await server.ssrLoadModule('/src/lib/webVaultPaths.ts')
  const names = await server.ssrLoadModule('/src/lib/webNoteNames.ts')
  const files = new Set(['Mathe/Algebra.md', 'Mathe/Algebra.famd'])
  const taken = (candidate) => files.has(candidate) || files.has(names.companionFamdPath(candidate))
  assert.equal(uniqueVaultPath('Mathe/Algebra.pdf', 'pdf', taken), 'Mathe/Algebra 2.pdf', 'a book PDF does not take the .famd of the note Algebra')
  assert.equal(uniqueVaultPath('Mathe/Geo.pdf', 'pdf', taken), 'Mathe/Geo.pdf')
  assert.deepEqual(
    entriesBelowFolder([['X/doc.pdf', 1], ['X/sub/b.pdf', 2], ['XY/c.pdf', 3], ['other.pdf', 4]], 'X', 'Y'),
    [{ from: 'X/doc.pdf', to: 'Y/doc.pdf', value: 1 }, { from: 'X/sub/b.pdf', to: 'Y/sub/b.pdf', value: 2 }],
    'only assets below the folder move with it',
  )
  const api = read('src/lib/browserApi.ts')
  assert.match(api, /uniqueVaultPath\(preferred, kind, nameTaken\)/u, 'uniquePath checks the companion')
  assert.equal((api.match(/entriesBelowFolder\(assets\.entries\(\), path, next\)/gu) ?? []).length, 2, 'rename and move carry assets')
  assert.equal((api.match(/writeMany\(\['folders', 'files', 'assets'\]/gu) ?? []).length, 2, 'both folder branches write the assets store')

  // The text of a PDF note is saved with its page statistics only (also when nobody typed, as the page is hidden): what
  // else the note holds must stay. Before, that save dropped every text box, link and annotation.
  const famd = await server.ssrLoadModule('/src/lib/famd.ts')
  const { famdWithText } = await server.ssrLoadModule('/src/lib/webNoteRecord.ts')
  const box = { id: 'tf-1', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'im Feld', updatedAt: 5 }
  const strokes = { version: 1, strokes: [{ points: [{ x: 0, y: 0 }, { x: 0.1, y: 0.1 }] }] }
  const stored = famd.serializeFamd('Text', { ...famd.emptyFamdPayload('2026-01-01T00:00:00.000Z'), textFields: [box], textFieldTombstones: [{ id: 'tf-0', deletedAt: 3 }], pdfFrame: 2, ink: strokes }, 'v1')
  const stats = { ...famd.readPageStatsFromNote(stored), modifiedAt: '2026-02-02T00:00:00.000Z' }
  const ticked = famd.parseFamd(famdWithText(stored, famd.writePageStatsIntoNote('Text', stats), '2026-03-03T00:00:00.000Z'))
  assert.equal(ticked.payload.textFields[0].text, 'im Feld', 'a statistics save keeps the boxes')
  assert.equal(ticked.payload.textFieldTombstones.length, 1)
  assert.equal(ticked.payload.pdfFrame, 2)
  assert.ok(famd.inkHasMarks(ticked.payload.ink), 'and the ink')
  assert.equal(ticked.payload.updatedAt, '2026-01-01T00:00:00.000Z', 'statistics alone do not make the note newer')
  const typed = famd.parseFamd(famdWithText(stored, 'Neuer Text', '2026-03-03T00:00:00.000Z'))
  assert.equal(typed.markdown.trim(), 'Neuer Text')
  assert.equal(typed.payload.textFields.length, 1)
  assert.equal(typed.payload.updatedAt, '2026-03-03T00:00:00.000Z')
  assert.equal(famd.parseFamd(famdWithText('', famd.writePageStatsIntoNote('Neu', stats))).markdown.trim(), 'Neu', 'a note without a record yet')
  assert.throws(() => famdWithText('Text\n\n<!-- fanotes-famd:v1 chars=9 -->\n{"defekt"', 'Neu'), /nicht überschrieben/u, 'a record that cannot be read is not replaced')

  // A save of the text: looking writes nothing, and an older `.md` keeps the handwriting it holds inside.
  const { textSaveOf, noteStatsKey, movedNoteStatsKey, laterStats } = await server.ssrLoadModule('/src/lib/webNoteSave.ts')
  const { blockOf, textBesideBlock } = await server.ssrLoadModule('/electron/famdBlock.mjs')
  const noteRecordAfterSave = (file, held, sent) => ({ nothing: () => null, beside: () => textBesideBlock(held, famd.stripFamdPayload(sent), famd), into: () => famdWithText(held ?? '', sent), whole: () => sent })[textSaveOf(file, held, sent)]()
  const seen = (text) => famd.writePageStatsIntoNote(text, stats)
  for (const plain of ['A\n\nB', 'A\n\nB\n\n\n', 'A\r\n\r\nB\r\n', '\uFEFFA\n\nB  \n']) {
    assert.equal(noteRecordAfterSave('N.md', plain, seen(famd.parseFamd(plain).markdown)), null, 'only looked at')
    assert.equal(noteRecordAfterSave('N.md', plain, famd.parseFamd(plain).markdown), null)
  }
  assert.equal(noteRecordAfterSave('N.md', 'A\n', seen('B')), seen('B'), 'an edit of a plain note is stored as before')
  assert.equal(noteRecordAfterSave('N.md', 'A\n', 'B'), 'B')
  assert.equal(noteRecordAfterSave('N.famd', undefined, seen('')), null, 'a PDF that was looked at gets no companion')
  assert.ok(noteRecordAfterSave('N.famd', undefined, seen('Text')).includes('Text'), 'one with text does')
  for (const encoding of ['v1', 'v2']) {
    const old = famd.serializeFamd('Text', { ...famd.emptyFamdPayload('2026-01-01T00:00:00.000Z'), ink: strokes }, encoding)
    assert.equal(noteRecordAfterSave('N.md', old, seen('Text')), null, `${encoding}: looking leaves the ink`)
    for (const sent of [seen('Neuer Text'), 'Neuer Text', seen('')]) {
      const after = famd.parseFamd(noteRecordAfterSave('N.md', old, sent))
      assert.deepEqual(after.payload.ink, famd.parseFamd(old).payload.ink, `${encoding}: typing leaves the ink`)
      assert.equal(after.markdown, famd.stripFamdPayload(sent))
    }
    // A version from the history brings its own page.
    const other = { version: 1, strokes: [{ points: [{ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.6 }] }] }
    const back = noteRecordAfterSave('N.md', old, famd.serializeFamd('Text', { ...famd.emptyFamdPayload(), ink: other }, 'v1'))
    assert.deepEqual(famd.parseFamd(back).payload.ink, famd.parseFamd(famd.serializeFamd('Text', { ...famd.emptyFamdPayload(), ink: other }, encoding)).payload.ink, `${encoding}: a restored page replaces it`)
  }
  assert.ok(noteRecordAfterSave('N.famd', '', famd.serializeFamd('', { ...famd.emptyFamdPayload(), textFields: [box] }, 'v1')).includes('im Feld'), 'boxes that come with the text are stored')
  assert.throws(() => noteRecordAfterSave('N.famd', '<!-- fanotes-famd:v1 chars=9 -->\n{"defekt"', seen('')), /nicht überschrieben/u, 'a damaged companion is still reported')
  // Whatever an older `.md` holds inside stays byte for byte, also when nobody can read it (the cases of famd-block-cases.json).
  const cut = (text) => text.slice(0, -20)
  const later = (text) => text.replace(/fanotes-famd:v[12]/u, 'fanotes-famd:v3').replace(/fanotes-famd-v[12]/u, 'fanotes-famd-v3')
  const { createBrowserSyncHost } = await server.ssrLoadModule('/src/lib/sync/browserSyncHost.ts')
  const { noteContentLinkedToInk } = await server.ssrLoadModule('/src/lib/noteInkLink.ts')
  const at = '2026-01-01T00:00:00.000Z'
  for (const encoding of ['v1', 'v2']) {
    const held = (more) => famd.serializeFamd('Text', { ...famd.emptyFamdPayload(at), ...more }, encoding)
    const inked = held({ ink: strokes })
    const big = { version: 1, strokes: Array.from({ length: 2000 }, (_, line) => ({ points: Array.from({ length: 40 }, (_unused, step) => ({ x: step / 50, y: line / 2500 })) })) }
    for (const [name, old] of Object.entries({ strokes: inked, boxes: held({ textFields: [box] }), damaged: cut(inked), newer: later(inked), 'newer, damaged': cut(later(inked)), 'damaged boxes': cut(held({ textFields: [box] })), '2,000 strokes': held({ ink: big }) })) {
      const block = old.slice('Text'.length)
      for (const sent of [seen('Neuer Text'), 'Neuer Text']) {
        const once = noteRecordAfterSave('N.md', old, sent)
        assert.equal(once, `Neuer Text${block}`, `${encoding} ${name}: the block stays byte for byte`)
        assert.equal(noteRecordAfterSave('N.md', once, sent.replace('Neuer', 'Dritter')), `Dritter Text${block}`, `${encoding} ${name}: once`)
      }
      const empty = noteRecordAfterSave('N.markdown', old, seen(''))
      assert.equal(empty, block, `${encoding} ${name}: an empty text`)
      assert.equal(noteRecordAfterSave('N.md', `\uFEFFEins\r\nText${block}`, 'Eins\nNeu'), `\uFEFFEins\r\nNeu${block}`, `${encoding} ${name}: line endings`)
    }
    assert.equal(blockOf(famd.writePageStatsIntoNote('Text', stats), famd), null, 'statistics are no handwriting')
    for (const unread of [cut(inked), later(inked)]) {
      assert.throws(() => noteRecordAfterSave('N.md', unread, famd.serializeFamd('Text', { ...famd.emptyFamdPayload(), ink: strokes }, 'v1')), undefined, 'a page from the history does not go over one that cannot be read')
    }
    // A drawing is linked in the text in front of it.
    const unread = encoding === 'v1' ? cut(inked) : later(inked)
    assert.equal(noteContentLinkedToInk(unread, 'd-1'), `Text\n<!-- fanotes-ink:d-1 -->${unread.slice(4)}`)

    // The sync keeps the note before it replaces it, or does not replace it.
    const other = { version: 1, strokes: [...strokes.strokes, { points: [{ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.6 }] }] }
    const arrives = async (here, next, broken = false) => {
      const vault = { files: new Map([['N.md', { path: 'N.md', content: here, modifiedAt: at }]]), invalidateTree: () => {}, versions: [] }
      vault.keepVersion = async (file) => { if (broken) throw new Error('QuotaExceededError'); vault.versions.push(vault.files.get(file).content) }
      vault.putFile = async (record) => { vault.files.set(record.path, record) }
      const answer = await createBrowserSyncHost(vault).write('N.md', new TextEncoder().encode(next), 0).then(() => 'written', (error) => String(error.message))
      return { answer, versions: vault.versions, now: vault.files.get('N.md').content }
    }
    const boxed = held({ ink: strokes, textFields: [box] })
    for (const [name, here, next, keeps] of [
      ['no block arrives', inked, 'Neu', true], ['a stroke is missing', held({ ink: other }), inked, true], ['a box is missing', boxed, inked, true],
      ['everything and more', inked, held({ ink: other }), false], ['the block here is damaged', cut(inked), 'Neu', true], ['the one that arrives is damaged', inked, cut(inked), true],
      ['of a newer format', later(inked), inked, true], ['the same', cut(inked), `Neu${cut(inked).slice(4)}`, false], ['statistics only', famd.writePageStatsIntoNote('Text', stats), 'Neu', false], ['no block', 'Text', 'Neu', false],
    ]) {
      assert.deepEqual(await arrives(here, next), { answer: 'written', versions: keeps ? [here] : [], now: next }, `${encoding}: ${name}`)
      if (!keeps) continue
      const refused = await arrives(here, next, true)
      assert.match(refused.answer, /SYNC_STALE/u, name)
      assert.equal(refused.now, here)
    }
    const large = held({ ink: big })
    const started = performance.now()
    assert.equal((await arrives(large, held({ ink: { ...big, strokes: big.strokes.slice(1) } }))).versions.length, 1)
    assert.ok(performance.now() - started < 250, `${encoding}: 2,000 strokes do not hold up the window`)
  }
  const { blockCases } = await import('./lib/famd-block-cases.mjs')
  // The web app only reads archives.
  for (const { name, kind, before, next, after, keeps, refused } of blockCases(famd.serializeFamd).filter((entry) => !entry.archive)) {
    if (kind === 'save-text') {
      // Without a block the text is stored as it was sent.
      const written = noteRecordAfterSave('Biologie.md', before, next)
      assert.equal(after === null ? famd.stripFamdPayload(written) : written, after ?? next.trimEnd(), name)
      continue
    }
    const vault = { files: new Map([['Biologie.md', { path: 'Biologie.md', content: before, modifiedAt: at }]]), invalidateTree: () => {} }
    let versions = 0
    vault.keepVersion = async () => { versions += 1; if (refused) throw new Error('QuotaExceededError') }
    vault.putFile = async (record) => { vault.files.set(record.path, record) }
    await createBrowserSyncHost(vault).write('Biologie.md', new TextEncoder().encode(next), 0).catch((error) => assert.match(error.message, /SYNC_STALE/u))
    assert.deepEqual([versions > 0, vault.files.get('Biologie.md').content], [keeps, after], name)
  }
  for (const typed of ['Siehe `<!-- fanotes-famd:v2` im Text', '<!-- fanotes-famd:v3 chars=12 -->\nDamit beginnt ein Block.']) {
    assert.equal(blockOf(typed, famd), null, typed)
    assert.equal(noteRecordAfterSave('N.md', typed, 'Neu'), 'Neu')
  }

  // The statistics of this browser: found from the note, its PDF and its companion, and they go along with a rename.
  assert.equal(noteStatsKey('A/N.md'), noteStatsKey('A/N.famd'))
  assert.equal(movedNoteStatsKey(noteStatsKey('A/N.md'), 'A/N.md', 'B/M.md'), noteStatsKey('B/M.md'))
  assert.equal(movedNoteStatsKey(noteStatsKey('A/B/N.pdf'), 'A', 'C'), noteStatsKey('C/B/N.pdf'))
  assert.equal(movedNoteStatsKey(noteStatsKey('AB/N.md'), 'A', 'C'), null)
  assert.equal(movedNoteStatsKey(noteStatsKey('N.md'), 'N', 'M'), null, 'a folder N is not the note N')
  assert.deepEqual([laterStats({ dwellMs: 5 }, { dwellMs: 9 }), laterStats({ dwellMs: 9 }, { dwellMs: 5 }), laterStats(null, undefined)], [{ dwellMs: 9 }, { dwellMs: 9 }, null])
  assert.match(api, /textSaveOf\(path, stored, content\)/u, 'the save of the text goes through it')

  // Website viewer.
  const story = await server.ssrLoadModule('/src/siteViewer/story.ts')
  const sorted = ['a0l', 'a0', 'a0V'].map((key) => ({ key })).sort(story.compareParagraphs).map((p) => p.key)
  assert.deepEqual(sorted, ['a0', 'a0V', 'a0l'], 'code-point order, as in the editor')
  assert.equal(story.compareParagraphs({ key: 'a', id: 'x' }, { key: 'a', id: 'y' }), -1)
  assert.doesNotMatch(read('src/siteViewer/story.ts'), /localeCompare\(String\(b\.key/u)

  // Add-on ink bridge: a failed read must not start a new drawing.
  const app = read('src/App.tsx')
  const writeInk = app.slice(app.indexOf('writeInk: async'), app.indexOf('runRecognition: async'))
  assert.ok(writeInk.includes('readFamdInk(path)'), 'writeInk reads the current ink')
  assert.doesNotMatch(writeInk, /\.catch\(/u, 'a read error is not treated as an empty note')

  console.log('check-web-vault-fixes ok')
} finally {
  await server.close()
}
