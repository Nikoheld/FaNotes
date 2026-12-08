'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { germanCount, germanIndexOf, germanSearchExpression } = require('./german-search.cjs')

test('umlauts, digraphs and eszett match each other', () => {
  assert.equal(germanIndexOf('über uebel', 'ueber'), 0)
  assert.equal(germanIndexOf('xx uebel', 'übel'), 3)
  assert.equal(germanIndexOf('straße', 'strasse'), 0)
  assert.equal(germanIndexOf('strasse', 'straße'), 0)
  assert.equal(germanIndexOf('äpfel', 'aepfel'), 0)
  assert.equal(germanIndexOf('schoen', 'schön'), 0)
  assert.equal(germanIndexOf('abc', 'abd'), -1)
})

test('indexOf honours the start offset and empty queries', () => {
  assert.equal(germanIndexOf('abcabc', 'bc', 2), 4)
  assert.equal(germanIndexOf('abcabc', 'bc', 5), -1)
  assert.equal(germanIndexOf('abc', 'a', 4), -1)
  assert.equal(germanIndexOf('abc', ''), -1)
})

test('count is non-overlapping and treats variants as one hit', () => {
  assert.equal(germanCount('über uebel übel', 'ueber'), 1)
  assert.equal(germanCount('straße strasse', 'strasse'), 2)
  assert.equal(germanCount('aaaa', 'aa'), 2)
  assert.equal(germanCount('abc', ''), 0)
})

test('regular expression metacharacters in the query are literal', () => {
  assert.equal(germanIndexOf('a+b (c) [d] a.b', '(c)'), 4)
  assert.equal(germanIndexOf('axb a.b', 'a.b'), 4)
  assert.equal(germanCount('1+1=2, 1+1', '1+1'), 2)
  assert.equal(germanIndexOf('c:\\temp', '\\temp'), 2)
  assert.ok(germanSearchExpression('a|b').test('a|b'))
  assert.ok(!germanSearchExpression('a|b').test('a'))
})

test('repeated calls with the same query do not leak match state', () => {
  for (let round = 0; round < 3; round += 1) {
    assert.equal(germanCount('ue ue ue', 'ü'), 3)
    assert.equal(germanIndexOf('xue ue', 'ü'), 1)
    assert.equal(germanIndexOf('xue ue', 'ü', 2), 4)
  }
})
