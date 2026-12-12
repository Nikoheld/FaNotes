import assert from 'node:assert/strict'
import test from 'node:test'
import { PLAY_LIMIT, githubLines, noteOf, playFiles, playText } from './notes.mjs'

const note = (body, files = ['android/app/src/main/java/A.kt'], title = 'Internal title') => noteOf({ number: 7, title, body, files })

test('reads the lines for users, in any common form', () => {
  const plain = note('Why: x\n\nRelease note: Rotate the selection.\nVersionshinweis: Auswahl drehen.\n')
  assert.deepEqual([plain.en, plain.de, plain.apps], ['Rotate the selection.', 'Auswahl drehen.', ['fanotes']])
  assert.equal(note('- **Release note:** Bold `x` line').en, 'Bold x line')
  assert.equal(note('release note : lower').en, 'lower')
  assert.equal(note('no line here').en, '')
  assert.equal(note(null).en, '')
  assert.equal(note('Release note: none').none, true)
  assert.equal(note('Release note: None of the files is lost').none, false)
})

test('the app comes from the line, the title or the files', () => {
  assert.deepEqual(note('Release app: both').apps, ['fanotes', 'kantiplus'])
  assert.deepEqual(note('Release app: Kanti+').apps, ['kantiplus'])
  assert.deepEqual(note('Release app: desktop').apps, [])
  assert.deepEqual(note('', ['android/core/src/main/kotlin/S.kt']).apps, ['fanotes', 'kantiplus'])
  assert.deepEqual(note('', ['android/core/src/main/kotlin/S.kt'], 'Kanti+ photos load again').apps, ['kantiplus'])
  assert.deepEqual(note('', ['fanotes/src/App.tsx', 'android/app/src/test/java/T.kt']).apps, [])
})

test('GitHub lines fall back to the title, "none" is left out', () => {
  assert.deepEqual(githubLines([note('Release note: A.'), note(''), note('Release note: none')]), ['- A. (#7)', '- Internal title (#7)'])
})

test('Play texts: whole lines, never above the limit, honest about what is missing', () => {
  const long = Array.from({ length: 12 }, (_, index) => note(`Release note: ${index} ${'x'.repeat(60)}\nVersionshinweis: ${index} ${'ü'.repeat(60)}`))
  for (const language of ['de-DE', 'en-US']) {
    const text = playText(long, 'fanotes', language)
    assert.ok([...text].length <= PLAY_LIMIT)
    assert.match(text.split('\n').at(-1), language === 'de-DE' ? /Weitere/u : /More/u)
  }
  assert.equal(playText([note('Release note: A\nVersionshinweis: B')], 'fanotes', 'de-DE'), '• B')
  assert.equal(playText([note('Release note: A')], 'fanotes', 'de-DE'), '• Verbesserungen und Fehlerbehebungen.', 'no English in the German text')
  assert.equal(playText([note('Release note: A'), note('')], 'fanotes', 'en-US'), '• A\n• More improvements and fixes.')
  assert.equal(playText([note('')], 'fanotes', 'en-US'), '• Internal title')
  assert.equal(playText([], 'kantiplus', 'en-US'), '• Improvements and fixes.')
  assert.deepEqual(Object.keys(playFiles([])).sort(), ['fanotes-de-DE.txt', 'fanotes-en-US.txt', 'kantiplus-de-DE.txt', 'kantiplus-en-US.txt'])
})
