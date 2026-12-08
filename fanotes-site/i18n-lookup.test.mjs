import assert from 'node:assert/strict'
import test from 'node:test'
import { localizeExactText, localizeText } from './i18n.mjs'

test('texts named like Object.prototype members stay text', () => {
  for (const word of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(localizeExactText(word, 'en'), word)
    assert.equal(localizeText(word, 'en'), word)
  }
})
