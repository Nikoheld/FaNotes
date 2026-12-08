import assert from 'node:assert/strict'
import test from 'node:test'
import { localizeExactText, localizeText } from './i18n.mjs'

test('texts named like Object.prototype members stay text', () => {
  for (const word of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(localizeExactText(word, 'en'), word)
    assert.equal(localizeText(word, 'en'), word)
  }
})

test('the empty-backup refusal is translated for every language', () => {
  const sentence = 'Das neue Backup ist leer, das gespeicherte Backup enthält aber Daten. Es wurde nichts überschrieben.'
  assert.equal(localizeExactText(sentence, 'en'), 'The new backup is empty, but the stored backup contains data. Nothing was overwritten.')
  for (const language of ['fr', 'it']) assert.notEqual(localizeExactText(sentence, language), sentence, language)
})
