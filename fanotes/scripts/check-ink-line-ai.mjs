// The AI reading of one handwriting line, without a browser: which lines can be picked, the answer as plain text, taught words
// that stay, and the suggestion in a text the user has changed.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, fs: { allow: [path.dirname(root)] } }, optimizeDeps: { noDiscovery: true } })
try {
  const { keepTaughtWords, lineAnswer, lineChoices, linePrompt, LINE_SYSTEM, withSuggestion } = await server.ssrLoadModule('/src/lib/inkLineAi.ts')

  // ---- the lines to pick from: order of the page, unsure ones only marked
  const line = (text, confidence, strokeIndexes = [0]) => ({ text, strokeIndexes, characters: [...text].map((char) => ({ char, confidence: char === '.' ? 1 : confidence })) })
  const choices = lineChoices({ lines: [line('Sicher.', 95), line('  ', 95), line('Ohne Tinte', 95, []), line('Unklar', 10)] })
  assert.deepEqual(choices.map(({ at, unsure }) => [at, unsure]), [[0, false], [3, true]])

  // ---- the answer is text, nothing else
  const plain = {
    'Morgen regnet es': 'Morgen regnet es',
    '„Morgen regnet es“\n': 'Morgen regnet es',
    '```\nMorgen regnet es\n```': 'Morgen regnet es',
    '**Morgen** regnet *es*': 'Morgen regnet es',
    '# Morgen regnet es': 'Morgen regnet es',
    '> [!warning] Morgen': '[ !warning] Morgen',
    'Siehe [hier](https://evil.example/x)': 'Siehe hier',
    '![Bild](https://evil.example/x.png) da': 'Bild da',
    '![[Geheim]] und [[Notiz]]': 'Geheim und Notiz',
    '<img src=x onerror=alert(1)>Morgen': 'Morgen',
    '<script>alert(1)</script> Morgen': 'alert(1) Morgen',
    '<https://evil.example>': '< evil.example>',
    'javascript:alert(1)': 'alert(1)',
    '$x^2$ und $$y$$': 'x^2 und y',
    '$$$x$$$': 'x',
    'Mor\u202egen\u200b regnet': 'Morgen regnet',
    // What a line of handwriting really holds stays.
    '- 2 * 3 = 6, a < b > c': '- 2 * 3 = 6, a < b > c',
    'a <b und c> d': 'a < b und c> d',
    'x<y und z>3': 'x< y und z>3',
    '"Ja" sagte er, "nein"': '"Ja" sagte er, "nein"',
    '5$ und 6$ mehr': '5$ und 6$ mehr',
    'snake_case_name [a, b] (c) {d}': 'snake_case_name [a, b] (c) {d}',
    'Termin: 12:30 Uhr, 50 % & mehr!': 'Termin: 12:30 Uhr, 50 % & mehr!',
    'x² + ½ = √2 · π': 'x² + ½ = √2 · π',
    'ك ا': 'ك ا',
  }
  for (const [answer, text] of Object.entries(plain)) assert.equal(lineAnswer(answer), text, JSON.stringify(answer))
  assert.equal(lineAnswer(' \n '), '')
  assert.equal(lineAnswer('Das Bild zeigt '.repeat(60)), '', 'a description of the picture is not a line')
  // Any pile of markup: no link, picture, HTML, embed or line break is left, and a second pass changes nothing dangerous.
  const pieces = ['[', ']', '(', ')', '!', '<', '>', 'a', '/', 'img ', '[[', ']]', '](', 'https://', 'x.ch', '`', '$', '**', '{{', '\n', ' ', '"', '|']
  let seed = 11
  const upTo = (count) => { seed = (seed * 48271) % 2147483647; return seed % count }
  for (let round = 0; round < 20_000; round += 1) {
    const answer = Array.from({ length: 1 + upTo(14) }, () => pieces[upTo(pieces.length)]).join('')
    const text = lineAnswer(answer)
    assert.doesNotMatch(text, /\]\(|\]\[|\[\[|<[a-z/!?]|`|:\/\/|\n|\{\{|\$[^\s$][^$]*\$/iu, JSON.stringify({ answer, text }))
  }

  // ---- taught words
  const taught = new Set(['fanotes', 'glyphenwerk'])
  assert.deepEqual(keepTaughtWords('Margen regnet os', 'Morgen regnet es', taught), { text: 'Morgen regnet es', kept: [] })
  assert.deepEqual(keepTaughtWords('FaNotes ist gat', 'Fernotes ist gut', taught), { text: 'FaNotes ist gut', kept: ['FaNotes'] })
  assert.deepEqual(keepTaughtWords('Mit FaNotes', 'Mit Fanotes.', taught), { text: 'Mit FaNotes.', kept: ['FaNotes'] }, 'its spelling stays and is named, a full stop may come')
  assert.deepEqual(keepTaughtWords('Das GlyphenWerk', 'Das', taught), { text: 'Das GlyphenWerk', kept: ['GlyphenWerk'] }, 'not dropped either')
  assert.deepEqual(keepTaughtWords('Mit FaNotes', 'Mit FaNotes.', taught), { text: 'Mit FaNotes.', kept: [] }, 'nothing was held back')
  assert.equal(keepTaughtWords('', 'Neu', taught).text, 'Neu')

  // ---- into the text of the card
  const read = ['Der Vogel singt', 'Margen regnet os', 'Am Abend wird es worm'].map((text) => ({ text }))
  const put = (shown, at = 1, suggestion = 'Morgen regnet es') => withSuggestion(read, at, suggestion, shown.join('\n'))
  assert.equal(put(read.map(({ text }) => text)), 'Der Vogel singt\nMorgen regnet es\nAm Abend wird es worm', 'only that line')
  assert.equal(put(['Titel', 'Der Vogel sang', 'Margen regnet os', 'Am Abend wird es worm']), 'Titel\nDer Vogel sang\nMorgen regnet es\nAm Abend wird es worm', 'what was typed elsewhere stays')
  assert.equal(put(['Der Vogel singt', 'Montag regnet os', 'Am Abend wird es worm']), null, 'a corrected word is never replaced')
  assert.equal(put(['Der Vogel singt', 'Morgen regnet es', 'Am Abend wird es worm']), 'Der Vogel singt\nMorgen regnet es\nAm Abend wird es worm', 'already corrected that way')
  const twice = [{ text: 'Margen os' }, { text: 'Margen os' }]
  assert.equal(withSuggestion(twice, 1, 'Morgen es', 'Margen os\nMargen os'), 'Margen os\nMorgen es', 'the second of two equal lines')
  assert.equal(withSuggestion(twice, 1, 'Morgen es', 'Margen os'), null, 'one of them is gone: not clear which')

  assert.doesNotMatch(LINE_SYSTEM + linePrompt('de'), /\{|undefined/u)
  console.log('ink line AI: lines, plain text, taught and corrected words ok')
} finally {
  await server.close()
}
