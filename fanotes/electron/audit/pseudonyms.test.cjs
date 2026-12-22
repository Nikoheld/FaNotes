'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { NOTE_ID, TEXT_ID, createPseudonyms, keyFile, loadKey } = require('./pseudonyms.cjs')

test('one note, one pseudonym, whatever the spelling; another key, another one', () => {
  const names = createPseudonyms(Buffer.alloc(32, 1))
  const id = names.note('Mathe/Übung.md')
  assert.match(id, NOTE_ID)
  for (const same of ['Mathe\\Übung.md', '/Mathe/Übung.md', './Mathe/Übung.md', 'Mathe/Übung.md'.normalize('NFD')]) assert.equal(names.note(same), id)
  assert.notEqual(names.note('mathe/Übung.md'), id)
  assert.match(names.text('Mathe/Übung.md'), TEXT_ID)
  assert.notEqual(names.text('Mathe/Übung.md').slice(2), id.slice(2))
  assert.notEqual(createPseudonyms(Buffer.alloc(32, 2)).note('Mathe/Übung.md'), id)
  assert.equal(names.lookup(['a.md', 'Mathe/Übung.md']).get(id), 'Mathe/Übung.md')
  assert.throws(() => createPseudonyms(Buffer.alloc(4)))
  for (let index = 0; index < 3000; index += 1) names.note(`n${index}`)
  assert.equal(names.note('Mathe/Übung.md'), id, 'the cache only forgets the work')
})

test('the key is made once, private, and only when asked for', () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-key-'))
  try {
    assert.equal(loadKey(profile), null)
    assert.ok(!fs.existsSync(path.join(profile, '.audit')))
    const key = loadKey(profile, { create: true })
    assert.deepEqual(loadKey(profile), key)
    assert.deepEqual(loadKey(profile, { create: true }), key)
    if (process.platform !== 'win32') assert.equal(fs.statSync(keyFile(profile)).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(path.join(profile, '.audit')), ['key'])
    fs.writeFileSync(keyFile(profile), 'damaged')
    assert.equal(loadKey(profile), null)
    assert.notDeepEqual(loadKey(profile, { create: true }), key)
  } finally {
    fs.rmSync(profile, { recursive: true, force: true })
  }
})
