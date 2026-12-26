// What is saved as a whole although others can write it too (without a browser): links, backups and annotations of a note, marks
// in a PDF, the scenes, manifest and bible entries of a story. Only what was changed here is written; whatever another device,
// window or program added, changed or removed since stays. The same in the app: check-late-marks-and-lists-electron.mjs.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { LINK_PLACE_FIELDS, mergeListById } from '../electron/listMerge.mjs'
import { mergeAnnotations } from '../electron/noteAnnotation.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}
const load = (file) => vite.ssrLoadModule(file)
try {
  const entry = (id, more = {}) => ({ id, style: 'symbol', y: 0.1, ...more })
  const [a, b, c] = ['a', 'b', 'c'].map((id) => entry(id))
  await test('a list: only the change is done to what is stored', () => {
    assert.deepEqual(mergeListById([a], [a, b], [a, c]), [a, c, b], 'added on both sides')
    assert.deepEqual(mergeListById([a, b], [b], [a, b, c]), [b, c], 'removed here')
    assert.deepEqual(mergeListById([a, b], [a, b, c], [b]), [b, c], 'removed there, untouched here: it does not come back')
    assert.deepEqual(mergeListById([a], [entry('a', { style: 'text' })], []), [entry('a', { style: 'text' })], 'removed there, changed here: it stays')
    assert.deepEqual(mergeListById([a], [], [entry('a', { style: 'text' })]), [entry('a', { style: 'text' })], 'removed here, changed there: it stays')
    assert.deepEqual(mergeListById([a], [entry('a', { style: 'text' })], [entry('a', { y: 0.123456789 })]), [entry('a', { style: 'text', y: 0.123456789 })], 'other fields stay exactly as stored')
    assert.deepEqual(mergeListById([a], [entry('a', { style: 'text' })], [entry('a', { style: 'symbol-text' })]), [entry('a', { style: 'text' })], 'changed on both sides: the last person, one copy')
    const moved = [entry('a', { y: 0.2 })]
    assert.deepEqual(mergeListById(moved, [], [a], { moves: LINK_PLACE_FIELDS }), [], 'a link whose page grew can still be removed')
  })
  await test('a list from a window that does not say what it knew adds and changes, and removes nothing', () => {
    for (const base of [undefined, null, []]) {
      assert.deepEqual(mergeListById(base, [b], [a]), [a, b])
      assert.deepEqual(mergeListById(base, [], [a, b]), [a, b])
      assert.deepEqual(mergeListById(base, [entry('a', { style: 'text' })], [a]), [entry('a', { style: 'text' })])
    }
  })
  await test('annotations: the same rules', () => {
    assert.deepEqual(mergeAnnotations([a], [], [entry('a', { style: 'text' })]), [entry('a', { style: 'text' })], 'removed here, changed there: it stays')
    assert.deepEqual(mergeAnnotations([a], [], [a, b]), [b])
    assert.deepEqual(mergeAnnotations([], [], [a]), [a])
  })

  const { createListWriter } = await load('/src/lib/listWrites.ts')
  // A window with the file behind it; `answers` lets each write through or fails it, in the order the test wants.
  const listWindow = (stored) => {
    const state = { stored, screen: stored, answers: [] }
    const writer = createListWriter({
      write: (_path, list, base) => new Promise((resolve, reject) => { state.answers.push((works) => { if (works) resolve(state.stored = mergeListById(base, list, state.stored)); else reject(new Error('locked')) }) }),
      take: (_path, list, sent) => { if (state.screen === sent) state.screen = list },
    })
    state.change = (list) => { const base = state.screen; state.screen = list; return writer.send('N.md', list, base).then(() => 'saved', () => 'failed') }
    state.answer = async (index, works) => { state.answers[index](works); await new Promise((resolve) => { setTimeout(resolve, 5) }) }
    state.writer = writer
    return state
  }
  const ids = (list) => list.map(({ id, style }) => `${id}:${style}`).sort().join(' ')
  const text = entry('a', { style: 'text' })
  for (const [how, order] of [['fails first', [0, 1]], ['fails after the second is saved', [1, 0]]]) await test(`two changes at once, the first ${how}: neither is lost`, async () => {
    const view = listWindow([a])
    const results = [view.change([a, b]), view.change([text, b])]
    for (const index of order) await view.answer(index, index === 1)
    assert.equal(view.answers.length, 3, 'the failed change is sent once more')
    assert.ok(view.screen.some(({ id }) => id === 'b'), 'it stays on the screen meanwhile')
    await view.answer(2, true)
    assert.deepEqual(await Promise.all(results), ['failed', 'saved'])
    assert.deepEqual([ids(view.stored), ids(view.screen)], ['a:text b:symbol', 'a:text b:symbol'])
  })
  await test('two changes at once, the first (a removal) fails: the link does not come back', async () => {
    const view = listWindow([a, b])
    const results = [view.change([a]), view.change([text])]
    await view.answer(1, true); await view.answer(0, false); await view.answer(2, true); await Promise.all(results)
    assert.deepEqual([ids(view.stored), ids(view.screen)], ['a:text', 'a:text'])
  })
  await test('a change that failed goes with the next one, and what others added comes along', async () => {
    const view = listWindow([a])
    const first = view.change([a, b]); await view.answer(0, false); assert.equal(await first, 'failed')
    assert.equal(view.answers.length, 1, 'nothing is tried again by itself while the file cannot be written')
    view.stored = [a, c]
    const second = view.change([text, b]); await view.answer(1, true); assert.equal(await second, 'saved')
    assert.deepEqual([ids(view.stored), ids(view.screen)], ['a:text b:symbol c:symbol', 'a:text b:symbol c:symbol'])
  })
  await test('the second of two changes fails: both stay on the screen, the next one saves it', async () => {
    const view = listWindow([a])
    const results = [view.change([a, b]), view.change([text, b])]
    await view.answer(0, true); await view.answer(1, false); await Promise.all(results)
    assert.equal(ids(view.screen), 'a:text b:symbol')
    const third = view.change([text, b, c]); await view.answer(2, true); await third
    assert.equal(ids(view.stored), 'a:text b:symbol c:symbol')
  })
  await test('a change that failed is known as unsaved, and goes once more when another note opens', async () => {
    const view = listWindow([a])
    const first = view.change([a, b])
    assert.equal(view.writer.unsaved('N.md'), true, 'on its way')
    await view.answer(0, false); await first
    assert.equal(view.writer.unsaved('N.md'), true, 'in no file')
    view.writer.retry('Andere.md'); await view.answer(1, false)
    assert.equal(view.writer.unsaved('N.md'), true, 'the note that is left keeps it')
    view.writer.retry('Andere.md'); await view.answer(2, true)
    assert.deepEqual([ids(view.stored), view.writer.unsaved('N.md')], ['a:symbol b:symbol', false])
    const last = view.change([a, b, c]); await view.answer(3, false); await last
    view.writer.retry('N.md'); await view.answer(4, false)
    assert.equal(view.writer.unsaved('N.md'), false, 'the note is read anew')
  })
  await test('a page that grew: the new places are written from the list as the file has it', () => {
    const grown = [entry('a', { y: 0.05 })]
    assert.deepEqual(mergeListById([a], grown, [a, c], { moves: LINK_PLACE_FIELDS }), [grown[0], c])
  })
  await test('two backups at once: both are stored and shown', async () => {
    let stored = [a]
    for (const added of [b, c]) stored = mergeListById([a], [a, added], stored)
    assert.deepEqual(stored, [a, b, c])
  })

  const { mergeArrivedText } = await load('/src/lib/arrivedText.ts')
  const { readPdfMarks, writePdfMarks } = await load('/src/lib/pdfTextMarks.ts')
  await test('marks of a PDF: mark by mark, beside the text', () => {
    const mark = (id, more = {}) => ({ id, page: 1, quote: `Wort ${id}`, kind: 'highlight', ...more })
    const note = (text, ...marks) => writePdfMarks(text, marks)
    const ids = (text) => readPdfMarks(text).map(({ id }) => id).join('')
    const [m, n, o] = ['m', 'n', 'o'].map((id) => mark(id))
    assert.equal(ids(mergeArrivedText(note('', m), note('', m, n), note('', o, m))), 'omn')
    assert.equal(ids(mergeArrivedText('', note('', m), note('', n))), 'nm', 'the first mark of both')
    assert.equal(ids(mergeArrivedText(note('', m, n), note('', n), note('', m, n, o))), 'no', 'removed here')
    assert.equal(ids(mergeArrivedText(note('', m, n), note('', m, n, o), note('', n))), 'no', 'removed there')
    assert.equal(ids(mergeArrivedText(note('', m), note(''), note('', m, n))), 'n', 'the last one removed here')
    assert.equal(readPdfMarks(mergeArrivedText(note('', m), note('', mark('m', { color: '#22c55e' })), note('')))[0].color, '#22c55e', 'removed there, recoloured here: it stays')
    const both = mergeArrivedText(note('Oben.\n\nUnten.', m), note('Oben neu.\n\nUnten.', m, n), note('Oben.\n\nUnten neu.', o, m))
    assert.equal(ids(both), 'omn')
    assert.ok(both.startsWith('Oben neu.\n\nUnten neu.'), both)
    assert.equal(mergeArrivedText(note('', m), note('', m, n), '<!-- fanotes-pdf-marks-v1\n{ "marks": [{\n-->'), null, 'a block that cannot be read is left to the person')
  })

  const { newStory } = await load('/src/writing/model/defaults.ts')
  const { storageAdapter, writeBibleEntry } = await load('/src/writing/storage.ts')
  const { WritingController } = await load('/src/writing/editor/controller.ts')
  const { makeDoc } = await load('/src/writing/editor/doc.ts')
  const { noteTextFingerprint } = await import('../electron/noteTextMark.mjs')
  // The vault as the main process guards it; `before` runs once a write has been asked for.
  const vault = () => {
    const files = new Map()
    const host = {
      files, before: () => undefined, writes: 0,
      read: async (file) => files.get(file) ?? null,
      write: async (file, text, guard) => {
        host.writes += 1
        host.before(file)
        if (files.has(file) && guard && !guard.expect.includes(noteTextFingerprint(files.get(file)))) throw new Error('NOTE_STALE: another version')
        files.set(file, text)
      },
    }
    return host
  }
  const story = async () => {
    const host = vault()
    const { manifest, scenes } = newStory({ title: 'Test', author: '', language: 'de', deviceId: 'dev1' })
    const storage = storageAdapter(host, 'S.story')
    for (const scene of scenes) await storage.writeScene(scene)
    await storage.writeManifest(manifest)
    const controller = new WritingController(makeDoc(manifest, new Map(scenes.map((scene) => [scene.id, scene]))), 'dev1')
    const file = `S.story/scenes/${scenes[0].id}.json`
    const edit = (change) => { controller.state = { ...controller.state, doc: change(controller.state.doc) } }
    const type = (text) => edit((doc) => {
      const scene = doc.scenes.get(scenes[0].id)
      return makeDoc(doc.manifest, new Map([[scene.id, { ...scene, paragraphs: scene.paragraphs.map((item, index) => (index ? item : { ...item, runs: [{ text }] })) }]]), doc)
    })
    const theirs = (number) => {
      const scene = JSON.parse(host.files.get(file))
      host.files.set(file, JSON.stringify({ ...scene, paragraphs: [...scene.paragraphs, { ...scene.paragraphs[0], id: `fremd0${number}`, key: `z${number}`, v: { dev2: 1 }, runs: [{ text: `Vom Tablet ${number}.` }] }] }))
    }
    return { host, controller, file, edit, type, theirs, save: () => controller.save(storageAdapter(host, 'S.story')) }
  }
  await test('a story: a scene and the manifest that change right before the write are merged', async () => {
    const { host, controller, file, edit, type, theirs, save } = await story()
    type('Hier geschrieben.')
    edit((doc) => makeDoc({ ...doc.manifest, title: 'Neuer Titel' }, doc.scenes, doc))
    const done = new Set()
    host.before = (name) => {
      if (done.has(name)) return
      done.add(name)
      if (name === file) theirs(1)
      else { const other = JSON.parse(host.files.get(name)); host.files.set(name, JSON.stringify({ ...other, binder: [...other.binder, { id: 'fremdkapitel1', kind: 'folder', title: 'Vom Tablet', children: [] }] })) }
    }
    assert.equal(await save(), true, controller.lastSaveError)
    assert.equal(done.size, 2)
    for (const part of ['Hier geschrieben.', 'Vom Tablet 1.']) assert.ok(host.files.get(file).includes(part), part)
    for (const part of ['Neuer Titel', 'Vom Tablet']) assert.ok(host.files.get('S.story/story.json').includes(part), part)
    assert.ok(JSON.stringify([...controller.state.doc.scenes.values()]).includes('Vom Tablet 1.'), 'the editor shows it')
    assert.equal(controller.isDirty(), false)
  })
  await test('a story file that changes at every try: three retries, the newer file stays, the text stays and the person is told', async () => {
    const { host, controller, file, type, theirs, save } = await story()
    type('Hier geschrieben.')
    let number = 0
    host.writes = 0
    host.before = (name) => { if (name === file) theirs(number += 1) }
    assert.equal(await save(), false)
    assert.equal(host.writes, 4)
    assert.ok(host.files.get(file).includes('Vom Tablet 4.') && !host.files.get(file).includes('Hier geschrieben.'))
    assert.match(controller.lastSaveError, /an einem anderen Ort geändert|in another place/u)
    assert.equal(controller.isDirty(), true)
    host.before = () => undefined
    assert.equal(await save(), true)
    for (const part of ['Hier geschrieben.', 'Vom Tablet 1.', 'Vom Tablet 4.']) assert.ok(host.files.get(file).includes(part), part)
  })
  await test('a story file that cannot be read is not replaced', async () => {
    const { host, file, type, save } = await story()
    type('Hier geschrieben.')
    const text = host.files.get(file)
    const read = host.read
    host.read = async (name) => { if (name === file) throw new Error('EIO'); return read(name) }
    assert.equal(await save(), false)
    assert.equal(host.files.get(file), text)
  })
  const { mergeBibleEntry } = await load('/src/writing/model/bible.ts')
  await test('a bible entry another program changed: both changes, no text twice', async () => {
    const base = { format: 'fanotes-story-bible-v1', kind: 'character', id: 'figur00001', name: 'Anna', fields: [{ label: 'Alter', value: '30' }, { label: 'Ziel', value: '' }], notes: 'Gross.', updatedAt: '2026-12-01T00:00:00.000Z' }
    const mine = { ...base, role: 'Heldin', notes: 'Gross. Mutig.', fields: [{ label: 'Alter', value: '31' }, { label: 'Ziel', value: '' }] }
    const theirs = { ...base, aliases: ['Anni'], notes: 'Gross. Und müde.', fields: [{ label: 'Alter', value: '30' }, { label: 'Ziel', value: 'Heim' }, { label: 'Neu', value: 'x' }] }
    const merged = mergeBibleEntry(base, mine, theirs)
    assert.equal(merged.role, 'Heldin')
    assert.deepEqual(merged.aliases, ['Anni'])
    assert.deepEqual(merged.fields.map(({ label, value }) => `${label}=${value}`), ['Alter=31', 'Ziel=Heim', 'Neu=x'])
    assert.equal(merged.notes, 'Gross. Mutig.\n\nGross. Und müde.')
    assert.deepEqual(JSON.parse(JSON.stringify(mergeBibleEntry(base, base, theirs))), theirs)
    const host = vault()
    const file = 'S.story/bible/characters/figur00001.json'
    host.files.set(file, JSON.stringify(base))
    let once = true
    host.before = () => { if (once) host.files.set(file, JSON.stringify(theirs)); once = false }
    await writeBibleEntry(host, 'S.story', mine, base)
    const stored = JSON.parse(host.files.get(file))
    assert.ok(stored.role === 'Heldin' && stored.aliases[0] === 'Anni')
  })
} finally {
  await vite.close()
}
if (failed) { console.error(`list-merge: ${failed} failed`); process.exit(1) }
console.log('list-merge ok')
