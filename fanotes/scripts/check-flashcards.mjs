import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

if (process.env.TZ !== 'America/New_York') {
  const rerun = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, TZ: 'America/New_York' },
    stdio: 'inherit',
  })
  process.exit(rerun.status ?? 1)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { applyReview, cardsFromMarkdown, reviewCard, reviewQueue } = await server.ssrLoadModule('/src/lib/flashcards.ts')
  const now = new Date(2026, 9, 16, 12, 0, 0)
  const markdown = `## Lernfragen

<details><summary>Was ist 2?</summary>Zwei</details>
`
  const first = cardsFromMarkdown(markdown, now)
  assert.equal(first.length, 1)
  assert.notEqual(first[0].id, 'card-1')
  const reviewed = applyReview(markdown, first[0].id, 'good', now)
  const withNew = reviewed.replace(
    '## Lernfragen\n',
    '## Lernfragen\n\n<details><summary>Was ist 1?</summary>Eins</details>\n',
  )
  const both = cardsFromMarkdown(withNew, now)
  assert.equal(new Set(both.map((card) => card.id)).size, 2)
  const kept = both.find((card) => card.front === 'Was ist 2?')
  const fresh = both.find((card) => card.front === 'Was ist 1?')
  assert.equal(kept.reps, 1)
  assert.equal(fresh.reps, 0)
  const after = cardsFromMarkdown(applyReview(withNew, fresh.id, 'easy', now), now)
  assert.equal(after.find((card) => card.front === 'Was ist 2?').reps, 1)
  assert.equal(after.find((card) => card.front === 'Was ist 1?').reps, 1)

  const card = (id) => ({ id, front: id, back: '', ease: 2.5, intervalDays: 1, due: '2026-10-16', reps: 1, lapses: 0 })
  const due = [card('a'), card('b'), card('c')]
  assert.deepEqual(reviewQueue(due, []).map((item) => item.id), ['a', 'b', 'c'])
  assert.deepEqual(reviewQueue(due, ['a']).map((item) => item.id), ['b', 'c'])
  assert.deepEqual(reviewQueue(due, ['a', 'b']).map((item) => item.id), ['c'])
  assert.deepEqual(reviewQueue(due, ['a', 'b', 'c']).map((item) => item.id), ['a', 'b', 'c'])
  assert.deepEqual(reviewQueue([card('b'), card('c')], ['a', 'b']).map((item) => item.id), ['c'])
  assert.deepEqual(reviewQueue([card('a')], ['a']).map((item) => item.id), ['a'])

  // N1-HW3: lifetime counters give the retention a reset of `reps` cannot.
  const { retentionCounts } = await server.ssrLoadModule('/src/lib/flashcards.ts')
  const legacy = { id: 'old', front: 'old', back: '', ease: 2.5, intervalDays: 3, due: '2026-10-16', reps: 4, lapses: 1 }
  assert.deepEqual(retentionCounts(legacy), { correct: 4, answered: 5 }, 'old cards keep the reps / lapses figures')
  let tracked = reviewCard(legacy, 'good', now)
  assert.deepEqual(retentionCounts(tracked), { correct: 5, answered: 6 })
  tracked = reviewCard(tracked, 'again', now)
  assert.equal(tracked.reps, 0, 'scheduler is unchanged')
  assert.deepEqual(retentionCounts(tracked), { correct: 5, answered: 7 })
  const fresh1 = reviewCard({ id: 'n', front: 'n', back: '', ease: 2.5, intervalDays: 0, due: '2026-10-16', reps: 0, lapses: 0 }, 'again', now)
  assert.deepEqual(retentionCounts(fresh1), { correct: 0, answered: 1 })
  const afterLapse = reviewCard(reviewCard({ ...fresh1 }, 'good', now), 'good', now)
  assert.deepEqual(retentionCounts(afterLapse), { correct: 2, answered: 3 }, 'one lapse no longer reads 0 %')
  const stored = cardsFromMarkdown(applyReview(markdown, cardsFromMarkdown(markdown, now)[0].id, 'good', now), now)[0]
  assert.deepEqual({ correct: stored.correct, answered: stored.answered }, { correct: 1, answered: 1 }, 'counters persist in the embedded JSON')
  assert.equal(JSON.stringify(stored).includes('"lapses"'), true, 'older readers still find reps / lapses')

  const repeating = { id: 'dst', front: 'dst', back: '', ease: 2.5, intervalDays: 1, due: '2026-11-01', reps: 1, lapses: 0 }
  const fallBack = reviewCard(repeating, 'hard', new Date(2026, 10, 1, 0, 30, 0))
  assert.equal(fallBack.intervalDays, 1)
  assert.equal(fallBack.due, '2026-11-02', 'a one-day review on the fall-back morning is the next calendar day')
  const spring = reviewCard(repeating, 'hard', new Date(2026, 2, 7, 23, 30, 0))
  assert.equal(spring.due, '2026-03-08', 'a one-day review before the spring jump does not skip a day')

  const view = readFileSync(join(root, 'src/components/FlashcardReview.tsx'), 'utf8')
  assert.match(view, /reviewQueue\(due, later\)/)
  assert.match(readFileSync(join(root, 'src/App.tsx'), 'utf8'), /editorRef\.current\?\.flushChanges\(\); setCardsOpen\(true\)/, 'opening flashcards books the latest keystrokes before a grade can rewrite the note')
  assert.match(view, /value === 'again'/)
  assert.match(view, /GRADE_KEYS/)
  assert.match(view, /addEventListener\('keydown', onKey, true\)/)
  assert.match(view, /bindHandGestures/)
  assert.match(view, /copy\.show/)
  // QoL night: cards from a selection, cloze, TSV exchange, dictionary import.
  const lib = await server.ssrLoadModule('/src/lib/flashcards.ts')
  const base = '# Bio\n\nDie Mitochondrien sind das Kraftwerk der Zelle. Sie bilden ATP.\n'
  const added = lib.appendQuestionCard(base, 'Mitose', 'Zellteilung <2n>')
  assert.match(added, /## Lernfragen\n\n<details><summary>Mitose<\/summary>Zellteilung &lt;2n&gt;<\/details>/)
  const twice = lib.appendQuestionCard(added, 'Meiose', 'Reifeteilung')
  assert.equal(lib.cardsFromMarkdown(twice, now).length, 2)
  assert.equal(lib.cardsFromMarkdown(twice, now)[0].back, 'Zellteilung <2n>')
  const scheduled = lib.applyReview(twice, lib.cardsFromMarkdown(twice, now)[0].id, 'good', now)
  const third = lib.appendQuestionCard(scheduled, 'Zelle', 'Baustein')
  assert.ok(third.indexOf('Zelle</summary>') < third.indexOf('fanotes-cards-v1'), 'new cards land above the stored schedule')
  assert.equal(lib.cardsFromMarkdown(third, now).find((c) => c.front === 'Mitose').reps, 1, 'schedule survives adding a card')
  assert.deepEqual(lib.splitTermDefinition('**ATP**: Energieträger der Zelle'), { front: 'ATP', back: 'Energieträger der Zelle' })
  assert.deepEqual(lib.splitTermDefinition('Zelle – kleinste Einheit'), { front: 'Zelle', back: 'kleinste Einheit' })
  assert.equal(lib.splitTermDefinition('nur ein Wort'), null)
  const from = base.indexOf('Kraftwerk')
  const cloze = lib.clozeFromSelection(base, from, from + 'Kraftwerk'.length)
  assert.equal(cloze.front, 'Die Mitochondrien sind das […] der Zelle.')
  assert.equal(cloze.back, 'Die Mitochondrien sind das Kraftwerk der Zelle.')
  assert.equal(lib.clozeFromSelection(base, 0, 0), null)
  const tsv = lib.cardsToTsv([{ front: 'A\tb', back: 'C\nd' }, { front: 'E', back: 'F' }])
  assert.equal(tsv, 'A b\tC d\nE\tF\n')
  assert.deepEqual(lib.parseCardsTsv('#separator:tab\nA\tB<br>c\n\nonly\nE;F\n'), [{ front: 'A', back: 'B c' }])
  assert.deepEqual(lib.parseCardsTsv('E;F\nG;H'), [{ front: 'E', back: 'F' }, { front: 'G', back: 'H' }])
  assert.equal(lib.gradePreviewDays({ id: 'x', front: 'x', back: '', ease: 2.5, intervalDays: 10, due: '2026-10-16', reps: 3, lapses: 0 }, 'good', now), 25)
  assert.match(view, /undoStack/)
  assert.match(view, /flashcard-dialog__progress/)

  const suggest = await server.ssrLoadModule('/src/lib/spellingSuggest.ts')
  const store = new Map()
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  suggest.resetPersonalDictionaryCache()
  let changes = 0
  const stop = suggest.onPersonalWordsChanged(() => { changes += 1 })
  assert.equal(suggest.addPersonalWords(['Mitochondrium', 'mitochondrium', 'Quarkzelle'], storage), 2)
  assert.equal(changes, 1, 'a bulk import updates the spelling worker once')
  assert.equal(suggest.addPersonalWords(['Quarkzelle'], storage), 0)
  assert.equal(suggest.isUserAcceptedWord('Quarkzelle', storage), true)
  suggest.removePersonalWord('quarkzelle', storage)
  assert.equal(suggest.isUserAcceptedWord('Quarkzelle', storage), false)
  stop()
  suggest.resetPersonalDictionaryCache()
  const quality = await server.ssrLoadModule('/src/lib/spellingQuality.ts')
  assert.deepEqual(quality.parsePersonalDictionary(quality.serializePersonalDictionary(['Zeta', 'Alpha'])), ['Alpha', 'Zeta'])
  const dictionary = readFileSync(join(root, 'src/components/PersonalDictionarySection.tsx'), 'utf8')
  assert.match(dictionary, /parsePersonalDictionary/)
  assert.match(readFileSync(join(root, 'src/components/SettingsModal.tsx'), 'utf8'), /<PersonalDictionarySection \/>/)

  const overview = await server.ssrLoadModule('/src/lib/studyOverview.ts')
  const stats = { dwellMs: 1, focusMs: 1, dwellByWeekday: [0, 0, 0, 0, 0, 0, 0] }
  const study = overview.aggregateStudy([
    { path: 'Bio/a.md', stats, cards: { due: 2, total: 5 } },
    { path: 'Bio/b.md', stats, cards: { due: 1, total: 1 } },
    { path: 'c.md', stats },
  ])
  assert.equal(study.cardsDue, 3)
  assert.equal(study.cardsTotal, 6)
  assert.equal(study.subjects.find((row) => row.subject === 'Bio').cardsDue, 3)
  // Night study 2: cloze spacing, term/plate cards in the stats gate, duplicate fronts keep their own schedules.
  const spaced = 'Der Hund bellt laut.'
  const hs = spaced.indexOf(' Hund ')
  const padded = lib.clozeFromSelection(spaced, hs, hs + ' Hund '.length)
  assert.equal(padded.front, 'Der […] bellt laut.', 'a selection with surrounding spaces keeps the gap spaced')
  assert.equal(padded.back, 'Der Hund bellt laut.')
  const tailSpace = lib.clozeFromSelection('Die Katze sitzt', 4, 'Die Katze '.length)
  assert.equal(tailSpace.front, 'Die […] sitzt')
  assert.equal(lib.hasStudyCards('# x'), false)
  assert.equal(lib.hasStudyCards('## Lernfragen'), true)
  assert.equal(lib.hasStudyCards('<!-- fanotes-cards-v1\n{}\n-->'), true)
  const termNote = '```fanotes-term\n{"v":1,"terms":[{"id":"t1","term":"ATP","definition":"Energie"}]}\n```\n'
  assert.equal(lib.hasStudyCards(termNote), true, 'a term block counts as study cards')
  assert.equal(lib.hasStudyCards('```fanotes-plate\n{}\n```'), true)
  assert.equal(lib.cardsFromMarkdown(termNote, now).length, 1)
  const dup = '## Lernfragen\n\n<details><summary>Was?</summary>Eins</details>\n<details><summary>Was?</summary>Zwei</details>\n'
  const dupCards = lib.cardsFromMarkdown(dup, now)
  assert.equal(new Set(dupCards.map((c) => c.id)).size, 2, 'duplicate fronts get distinct ids')
  const dupReviewed = lib.applyReview(dup, dupCards[1].id, 'good', now)
  const dupAgain = lib.cardsFromMarkdown(dupReviewed, now)
  assert.equal(new Set(dupAgain.map((c) => c.id)).size, 2, 'duplicate fronts keep distinct ids after a review')
  assert.deepEqual(dupAgain.map((c) => c.reps), [0, 1], 'the schedule stays on the second duplicate')
  assert.deepEqual(dupAgain.map((c) => c.back), ['Eins', 'Zwei'])
  assert.deepEqual(dupAgain.map((c) => c.id), dupCards.map((c) => c.id), 'ids of existing duplicates do not change')
  console.log('flashcards ok')
} finally {
  await server.close()
}
