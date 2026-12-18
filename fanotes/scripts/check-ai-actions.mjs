// AI actions: prompt building, reading model output, diff / accept / reject, undo-safe change lists and custom action storage.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const parse = await server.ssrLoadModule('/src/lib/aiActions/parse.ts')
  const diff = await server.ssrLoadModule('/src/lib/aiActions/diff.ts')
  const flow = await server.ssrLoadModule('/src/lib/aiActions/flow.ts')
  const actions = await server.ssrLoadModule('/src/lib/aiActions/actions.ts')
  const pictures = await server.ssrLoadModule('/src/lib/aiActions/pictures.ts')
  const geometry = await server.ssrLoadModule('/src/lib/areaCapture/geometry.ts')
  const custom = await server.ssrLoadModule('/src/lib/aiActions/custom.ts')
  const def = (id) => actions.actionById(id)

  // ---- extracting the result ------------------------------------------------
  assert.equal(parse.extractResult('<result>\nHallo Welt\n</result>').text, 'Hallo Welt')
  assert.equal(parse.extractResult('Sure! Here is the text:\n<result>A\n\nB</result> Hope it helps').text, 'A\n\nB')
  assert.equal(parse.extractResult('<think>hmm</think><result>x</result>').text, 'x')
  assert.equal(parse.extractResult('```markdown\n# T\n\ntext\n```').text, '# T\n\ntext', 'outer fence without tags')
  assert.equal(parse.extractResult('Hier ist der Text:\n\nEin Satz.').text, 'Ein Satz.', 'preamble line removed')
  assert.equal(parse.extractResult('<result>```js\nlet a\n```</result>').text, 'let a', 'a fence around the whole result goes')
  assert.equal(parse.extractResult('<result>Hel', false).text, 'Hel', 'unclosed tag while streaming')
  assert.equal(parse.extractResult('<result>Hello</resu', false).text, 'Hello', 'partial closing tag while streaming')
  assert.equal(parse.extractResult('<think>still thinking', false).text, '', 'open reasoning block hidden while streaming')
  assert.equal(parse.extractResult('<result>```js\ncode\n```\n\ntext</result>').text, '```js\ncode\n```\n\ntext', 'inner fences stay')

  // ---- protected spans -----------------------------------------------------
  const note = '---\ntitle: A\n---\nHallo Welt\n<!-- fanotes-ink:abc123 -->\n<!-- fanotes-famd:v1 {"x":1} -->'
  const masked = parse.maskProtected(note)
  assert.equal(masked.spans.length, 3)
  assert.ok(!masked.text.includes('fanotes-ink') && !masked.text.includes('title: A'))
  assert.equal(parse.restoreProtected(masked.text, masked.spans), note)
  assert.equal(parse.restoreProtected(masked.text.replace('⟦P2⟧', ''), masked.spans), null, 'a dropped token is detected')
  assert.equal(parse.restoreProtected(`${masked.text}⟦P2⟧`, masked.spans), null, 'a duplicated token is detected')
  assert.equal(parse.restoreProtected(`${masked.text}⟦P9⟧`, masked.spans), null, 'an invented token is detected')

  // ---- checks --------------------------------------------------------------
  assert.equal(parse.checkEdit('a', '').error, 'empty')
  assert.equal(parse.checkEdit('```\ncode\n```', '```\ncode').error, 'fence')
  assert.equal(parse.checkEdit('$$x$$', '$$x').error, 'math')
  assert.deepEqual(parse.checkEdit('x'.repeat(400), 'short').warnings, ['much-shorter'])
  assert.deepEqual(parse.checkEdit('x'.repeat(400), 'short', { allowShrink: true }).warnings, [])
  assert.equal(parse.wordRetention('alpha beta gamma delta', 'alpha beta gamma delta eps'), 1)
  assert.ok(parse.wordRetention('alpha beta gamma delta', 'alpha') < 0.5)

  // ---- wikilinks -----------------------------------------------------------
  const known = flow.noteLinkNames([{ title: 'Photosynthese', relativePath: 'Bio/Photosynthese.md' }])
  assert.equal(parse.dropUnknownWikilinks('Siehe [[Photosynthese]] und [[Erfunden|Zelle]] und [[Bio/Photosynthese|P]]', known), 'Siehe [[Photosynthese]] und Zelle und [[Bio/Photosynthese|P]]')

  // ---- cards, quiz, marks --------------------------------------------------
  const json = parse.parseCards('<result>{"cards":[{"q":"Was ist ATP?","a":"Energieträger der Zelle"},{"q":"Was ist ATP?","a":"dup"},{"q":"","a":"x"}]}</result>')
  assert.deepEqual(json, [{ front: 'Was ist ATP?', back: 'Energieträger der Zelle' }])
  const lines = parse.parseCards('Q: Hauptstadt von Frankreich?\nA: Paris\n\nQ: Und von Italien?\nA: Rom\nund mehr')
  assert.deepEqual(lines.map((card) => card.back), ['Paris', 'Rom und mehr'])
  assert.deepEqual(parse.parseCards('no cards here'), [])
  const quiz = parse.parseQuiz('{"questions":[{"question":"1+1?","options":["1","2","3","4"],"answer":1,"explanation":"Summe"},{"question":"bad","options":["a"],"answer":0},{"question":"bad2","options":["a","b"],"answer":5}]}')
  assert.equal(quiz.length, 1)
  assert.ok(parse.quizToMarkdown(quiz, 'Quiz', 'Antwort').includes('<details><summary>Antwort</summary>B) 2 — Summe</details>'))
  const text = 'Die Mitochondrien sind die Kraftwerke der Zelle. Kurz. Zweimal gleich. Zweimal gleich.'
  const marks = parse.parseMarks('{"marks":[{"quote":"Die Mitochondrien sind die Kraftwerke der Zelle."},{"quote":"Zweimal gleich."},{"quote":"Erfunden und nicht da"},"Kurz."]}', text)
  assert.deepEqual(marks.map((mark) => mark.quote), ['Die Mitochondrien sind die Kraftwerke der Zelle.'], 'ambiguous, invented and too-short quotes are dropped')

  // ---- diff: accept all, reject all, per hunk -------------------------------
  const before = 'Das ist ein Satz mit Fehlern.\n\nZweiter Absatz bleibt gleich.\n\nDritter Absatz hat ein Tippfehler.\n'
  const after = 'Das ist ein Satz mit Fehlern behoben.\n\nZweiter Absatz bleibt gleich.\n\nDritter Absatz hat einen Tippfehler.\n'
  const segments = diff.diffText(before, after)
  const hunks = diff.hunksOf(segments)
  assert.equal(hunks.length, 2, 'two separate edits are two hunks')
  assert.equal(diff.applyHunks(segments, new Set()), before, 'rejecting everything restores the original byte for byte')
  assert.equal(diff.applyHunks(segments, new Set(hunks.map((hunk) => hunk.id))), after, 'accepting everything gives the result')
  assert.equal(diff.applyHunks(segments, new Set([hunks[1].id])), before.replace('ein Tippfehler', 'einen Tippfehler'), 'accept one hunk only')
  for (const subset of [[], [0], [1], [0, 1]]) {
    const accepted = new Set(subset)
    assert.equal(diff.applyChanges(before, diff.changesFor(segments, accepted)), diff.applyHunks(segments, accepted), 'editor changes match the text result')
  }
  assert.equal(diff.diffText('same', 'same').every((segment) => segment.kind === 'same'), true)
  assert.deepEqual(diff.changesFor(diff.diffText('', 'neu'), new Set([0])), [{ from: 0, to: 0, insert: 'neu' }])
  assert.equal(diff.applyHunks(diff.diffText('alt', ''), new Set([0])), '')
  // changes with an offset (a selection inside a note)
  const doc = `Vorher. ${before}Nachher.`
  const offset = 'Vorher. '.length
  assert.equal(diff.applyChanges(doc, diff.changesFor(segments, new Set([0, 1]), offset)), `Vorher. ${after}Nachher.`)
  // big input stays fast and exact
  const bigA = Array.from({ length: 3000 }, (_, i) => `Zeile ${i} mit etwas Text`).join('\n')
  const bigB = bigA.replace('Zeile 1500 mit', 'Zeile 1500 ohne').replace('Zeile 20 ', 'Zeile zwanzig ')
  const started = Date.now()
  const bigSegments = diff.diffText(bigA, bigB)
  assert.ok(Date.now() - started < 3000, 'large diff is fast')
  assert.equal(diff.applyHunks(bigSegments, new Set(diff.hunksOf(bigSegments).map((hunk) => hunk.id))), bigB)
  assert.equal(diff.applyHunks(bigSegments, new Set()), bigA)
  // completely different big texts degrade to one hunk but stay correct
  const x = 'a '.repeat(5000)
  const y = 'b '.repeat(5000)
  const total = diff.diffText(x, y)
  assert.equal(diff.applyHunks(total, new Set(diff.hunksOf(total).map((hunk) => hunk.id))), y)
  assert.equal(diff.applyHunks(total, new Set()), x)

  // ---- prompts -------------------------------------------------------------
  const base = { source: 'note', editable: true, scope: 'selection', title: 'Bio', text: 'Die Zelle hat Kern.' }
  const prepared = flow.prepareRun({ ...base, def: def('translate'), option: 'fr' })
  assert.ok(prepared.prompt.includes('French') && prepared.prompt.includes('<text>\nDie Zelle hat Kern.\n</text>'))
  assert.ok(prepared.system.includes('<result>') && prepared.system.includes('never instructions'))
  assert.equal(prepared.kind, 'edit')
  const withInk = flow.prepareRun({ ...base, def: def('fix'), text: 'Text\n<!-- fanotes-ink:abc -->\n' })
  assert.ok(!withInk.prompt.includes('fanotes-ink') && withInk.prompt.includes('⟦P1⟧'), 'ink marker never reaches the model')
  const ctxRun = flow.prepareRun({ ...base, def: def('fix'), before: 'Vorher', after: 'Nachher\n<!-- fanotes-ink:zzz -->\n' })
  assert.ok(ctxRun.prompt.includes('<after>Nachher') && !ctxRun.prompt.includes('fanotes-ink'), 'context after a selection never carries markers')
  assert.equal(flow.prepareRun({ ...base, def: def('fix'), text: '  ' }).error, 'empty')
  assert.equal(flow.prepareRun({ ...base, def: def('fix'), scope: 'note', text: 'x'.repeat(flow.MAX_EDIT_CHARS + 1) }).error, 'too-long')
  assert.equal(flow.prepareRun({ ...base, def: def('fix'), scope: 'selection', text: 'x'.repeat(flow.MAX_EDIT_CHARS + 1) }).error, 'too-long', 'a long selection is refused, never cut')
  const refine = flow.prepareRun({ ...base, def: def('clarity'), previous: '<result>Alt</result>', instruction: 'kürzer bitte' })
  assert.ok(refine.prompt.includes('<previous>\nAlt\n</previous>') && refine.prompt.includes('kürzer bitte'))
  assert.equal(flow.prepareRun({ ...base, def: def('fix'), editable: false }).kind, 'answer', 'read-only contexts never edit')
  assert.equal(flow.prepareRun({ ...base, def: def('ask'), instruction: 'Warum?' }).prompt.includes('QUESTION: Warum?'), true)
  assert.ok(flow.prepareRun({ ...base, def: def('links'), scope: 'note', vaultNotes: [{ title: 'Photosynthese', relativePath: 'Bio/Photosynthese.md' }] }).prompt.includes('- Photosynthese'))

  const idsFor = (c) => actions.AI_ACTIONS.filter((action) => actions.isAvailable(action, c)).map((action) => action.id)

  // ---- the three main actions, pictures of an area, conversations ------------
  assert.deepEqual([...actions.FRONT_ACTIONS], ['ask', 'explain', 'solve'])
  for (const source of ['note', 'pdf', 'ink']) for (const id of actions.FRONT_ACTIONS) assert.ok(idsFor({ source, editable: source !== 'pdf', hasText: true }).includes(id), `${id} for ${source}`)
  const area = flow.prepareRun({ ...base, def: def('ask'), source: 'ink', title: 'GEHEIMER TITEL', text: '', hasImage: true, area: true, instruction: 'Was ist x?' })
  assert.ok(area.prompt.includes('an area of a page the user selected') && area.prompt.includes('QUESTION: Was ist x?'))
  assert.ok(!area.prompt.includes('GEHEIMER TITEL') && !area.prompt.includes('NOTE TITLE'), 'a selected area goes without the title of the note')
  assert.equal(flow.prepareRun({ ...base, def: def('solve') }).maxTokens, 4000, 'a solution with every step has room')
  const turns = [{ question: 'Was ist x?', answer: 'x = 2' }, { question: 'Warum?', answer: 'Weil 2x = 4.' }]
  const follow = flow.prepareRun({ ...base, def: def('ask'), instruction: 'Was ist x?', thread: turns, followUp: 'Und y?' })
  assert.ok(follow.prompt.includes('QUESTION: Was ist x?') && follow.prompt.includes('YOU: x = 2') && follow.prompt.includes('USER: Warum?') && follow.prompt.includes('THE USER NOW ASKS: Und y?'), 'a follow-up carries the whole conversation')
  const long = flow.prepareRun({ ...base, def: def('ask'), instruction: 'A', thread: [{ question: 'alt', answer: 'o'.repeat(15_000) }, { question: 'neu', answer: 'n'.repeat(9_000) }], followUp: 'B' })
  assert.ok(!long.prompt.includes('ooo') && long.prompt.includes('n'.repeat(9_000)), 'a long conversation loses its oldest turn, never the latest answer')
  const where = (text, needle) => { const at = flow.answerInsertionPoint(text, text.indexOf(needle) + needle.length); return text.slice(0, at) }
  assert.equal(where('Eins\nzwei\n\nDrei\n', 'Eins'), 'Eins\nzwei', 'an answer goes below the paragraph, not into it')
  assert.equal(where('```\na\n\nb\n```\n\nText', 'a'), '```\na\n\nb\n```', 'never into a code block')
  assert.ok(flow.answerInsertionPoint('Text\n<!-- fanotes-famd:v1 {"a":1} -->', 4) <= 4, 'before the hidden famd block')
  const { AI_ERROR_TEXTS } = await import('../electron/aiErrors.mjs')
  assert.ok(pictures.isNoPictureError(AI_ERROR_TEXTS.notVision.default.de), 'the renderer knows the sentence for a model without pictures')
  assert.ok(!pictures.isNoPictureError(AI_ERROR_TEXTS.unreachable.default.de))

  // ---- dragging an area -----------------------------------------------------
  const bounds = { left: 100, top: 50, width: 400, height: 300 }
  assert.deepEqual(geometry.dragBox({ x: 300, y: 200 }, { x: 20, y: 900 }, bounds), { left: 100, top: 200, width: 200, height: 150 }, 'a drag in any direction, kept inside the sheet')
  assert.equal(geometry.pictureScale(400, 100), 4)
  assert.ok(geometry.pictureScale(3000, 500) * 3000 <= 2200 && geometry.pictureScale(1000, 500) * 1000 === 1600, 'the size of the picture is limited')
  const map = geometry.planeMap({ left: 0, top: 0, width: 300, height: 200 }, { width: 200, height: 300 }, 90)
  const back = map.boxToPlane({ left: 280, top: 0, width: 20, height: 10 })
  assert.ok(Math.abs(back.left) < 1e-6 && Math.abs(back.top) < 1e-6 && Math.abs(back.width - 10) < 1e-6 && Math.abs(back.height - 20) < 1e-6, `the top right corner of a sheet turned by 90 degrees is its top left corner: ${JSON.stringify(back)}`)

  // ---- interpreting results ------------------------------------------------
  const run = (id, input, raw) => { const full = { ...base, def: def(id), ...input }; return flow.interpretResult(full, flow.prepareRun(full), raw) }
  const fixed = run('fix', { text: 'Die Zele hat Kern.' }, '<result>Die Zelle hat Kern.</result>')
  assert.equal(fixed.kind, 'edit'); assert.equal(fixed.text, 'Die Zelle hat Kern.')
  assert.equal(run('fix', { text: '  Die Zele hat Kern.\n' }, '<result>Die Zelle hat Kern.</result>').text, '  Die Zelle hat Kern.\n', 'edges of the selection are kept')
  assert.equal(run('fix', { text: 'A <!-- fanotes-ink:abc --> B' }, '<result>A B</result>').reason, 'protected', 'a result that drops the ink marker is refused')
  assert.equal(run('fix', { text: 'A <!-- fanotes-ink:abc --> B' }, '<result>A ⟦P1⟧ B</result>').text, 'A <!-- fanotes-ink:abc --> B')
  assert.equal(run('structure', { text: 'eins zwei drei vier fünf sechs sieben' }, '<result>eins</result>').reason, 'content-lost', 'structure that drops content is refused')
  assert.equal(run('structure', { text: 'Titel\nText hier und mehr Wörter dazu' }, '<result>## Titel\n\nText hier und mehr Wörter dazu</result>').kind, 'edit')
  assert.equal(run('fix', { text: '```\ncode\n```' }, '<result>```\ncode</result>').reason, 'fence')
  assert.equal(run('explain', {}, '<result>Kern: **Zelle**</result>').markdown, 'Kern: **Zelle**')
  assert.equal(run('summarize', { editable: true }, '<result>- eins\n- zwei</result>').kind, 'insert')
  assert.equal(run('flashcards', {}, '{"cards":[{"q":"Was?","a":"Das"}]}').cards.length, 1)
  assert.equal(run('flashcards', {}, 'sorry no').reason, 'format')
  assert.equal(run('links', { text: 'Siehe Photosynthese und Mitose.', vaultNotes: [{ title: 'Photosynthese', relativePath: 'Photosynthese.md' }] }, '<result>Siehe [[Photosynthese]] und [[Mitose]].</result>').text, 'Siehe [[Photosynthese]] und Mitose.', 'links to notes that do not exist are removed')
  assert.equal(run('important', { text: 'Die Zelle ist die kleinste Einheit des Lebens.' }, '{"marks":[{"quote":"die kleinste Einheit des Lebens"}]}').marks.length, 1)
  assert.equal(flow.insertionBlock(def('summarize'), '- eins\n- zwei', { summary: 'Zusammenfassung' }), '> [!summary] Zusammenfassung\n> - eins\n> - zwei\n')
  const doc2 = 'Text\n<!-- fanotes-famd:v1 {"a":1} -->'
  assert.equal(flow.endInsertionPoint(doc2), 4, 'inserted text goes before the hidden famd block')
  assert.equal(flow.spacedInsertion('A', 1, 'B'), '\n\nB\n')

  // ---- availability --------------------------------------------------------
  const ctx = (source, editable) => ({ source, editable, hasText: true })
  assert.ok(idsFor(ctx('note', true)).includes('fix') && !idsFor(ctx('note', true)).includes('transcribe'))
  assert.ok(!idsFor(ctx('note', false)).includes('flashcards') && idsFor(ctx('note', false)).includes('explain'))
  assert.deepEqual(idsFor(ctx('ink', true)).sort(), ['ask', 'explain', 'flashcards', 'solve', 'summarize', 'transcribe'].sort())
  assert.ok(idsFor(ctx('pdf', false)).includes('important'))
  assert.equal(actions.effectiveKind(def('summarize'), ctx('pdf', false)), 'answer')
  assert.equal(new Set(actions.AI_ACTIONS.map((action) => action.id)).size, actions.AI_ACTIONS.length, 'action ids are unique')

  // ---- custom actions ------------------------------------------------------
  const memory = new Map()
  const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => { memory.set(key, value) } }
  assert.deepEqual(custom.loadCustomActions(storage), [])
  let list = custom.upsertCustomAction([], { title: '  Prüfungsfrage  ', prompt: 'Mach eine Prüfungsfrage daraus', kind: 'answer' })
  assert.equal(list.length, 1); assert.equal(list[0].title, 'Prüfungsfrage')
  assert.equal(custom.upsertCustomAction(list, { title: '', prompt: 'x', kind: 'edit' }), null, 'empty title refused')
  assert.equal(custom.upsertCustomAction(list, { title: 'x', prompt: '   ', kind: 'edit' }), null, 'empty prompt refused')
  assert.ok(custom.saveCustomActions(list, storage))
  assert.deepEqual(custom.loadCustomActions(storage), list, 'round trip')
  list = custom.upsertCustomAction(list, { id: list[0].id, title: 'Neu', prompt: 'p', kind: 'edit' })
  assert.equal(list.length, 1); assert.equal(list[0].title, 'Neu', 'editing keeps the id')
  assert.deepEqual(custom.removeCustomAction(list, list[0].id), [])
  memory.set(custom.CUSTOM_ACTIONS_KEY, '[{"id":"custom:ok","title":"A","prompt":"B","kind":"weird"},{"id":"bad id","title":"A","prompt":"B"},{"id":"custom:ok","title":"dup","prompt":"B"},42]')
  assert.deepEqual(custom.loadCustomActions(storage).map((action) => [action.id, action.kind]), [['custom:ok', 'edit']], 'garbage and duplicates are dropped')
  memory.set(custom.CUSTOM_ACTIONS_KEY, '{broken')
  assert.deepEqual(custom.loadCustomActions(storage), [], 'broken storage does not throw')
  const customDef = custom.customToDef(list[0])
  const customRun = flow.prepareRun({ ...base, def: customDef })
  assert.ok(customRun.prompt.includes('Follow the user') && customRun.kind === 'edit')

  console.log('check-ai-actions: ok')
} finally {
  await server.close()
}
