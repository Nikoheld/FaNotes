'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { SETTINGS_SCHEMA } = require('../settings-sanitize.cjs')
const { createPseudonyms } = require('./pseudonyms.cjs')
const { createRedactor, isSecretKey } = require('./redact.cjs')
const { SETTINGS_CLASSES, describeSetting, describeSettings, journalValue, secretsOf } = require('./settings-classes.cjs')

const redactor = createRedactor({ pseudonyms: createPseudonyms(Buffer.alloc(32, 1)) })

test('every setting has a class and every class a setting', () => {
  const defaults = fs.readFileSync(path.join(__dirname, '../../src/defaults.ts'), 'utf8')
  const start = defaults.indexOf('=> ({')
  const keys = new Set([...Object.keys(SETTINGS_SCHEMA), ...[...defaults.slice(start, defaults.indexOf('\n})', start)).matchAll(/^  (\w+):/gmu)].map((match) => match[1])])
  assert.ok(keys.size > 100)
  assert.deepEqual([...keys].filter((key) => !SETTINGS_CLASSES[key]), [], 'settings without a class: add them to electron/audit/settings-classes.cjs (when in doubt not as plain)')
  assert.deepEqual(Object.keys(SETTINGS_CLASSES).filter((key) => !keys.has(key)), [], 'classes of settings that are gone')
})

test('what the app encrypts, and what sounds like a secret, is one', () => {
  const main = fs.readFileSync(path.join(__dirname, '../main.cjs'), 'utf8')
  const list = main.slice(main.indexOf('const SECRET_SETTING_KEYS'))
  const encrypted = [...list.slice(0, list.indexOf('])')).matchAll(/'(\w+)'/gu)].map((match) => match[1])
  assert.ok(encrypted.length >= 10)
  for (const key of encrypted) assert.equal(SETTINGS_CLASSES[key], 'secret', key)
  // hideMarkdownKeyButtons and alike end in another word.
  for (const key of Object.keys(SETTINGS_CLASSES).filter(isSecretKey)) assert.notEqual(SETTINGS_CLASSES[key], 'plain', key)
})

// Free text in a plain setting could hold anything: only these, chosen from a list or written by the program. The journal
// does not take even their values (journalValue).
test('a plain setting is a switch, a number or a fixed word', () => {
  const free = Object.keys(SETTINGS_CLASSES).filter((key) => SETTINGS_CLASSES[key] === 'plain' && SETTINGS_SCHEMA[key].type === 'string')
  assert.deepEqual(free.sort(), ['aiCliProviders', 'aiProviderOrder', 'channelAutoStableDoneAt', 'experimentalHandwritingToTextSeenVersion', 'whatsNewSeenVersion'])
})

test('the journal takes no value a person could have typed', () => {
  for (const [key, rule] of Object.entries(SETTINGS_SCHEMA)) {
    assert.equal(journalValue(key, 'Lena'), undefined, key)
    if (SETTINGS_CLASSES[key] !== 'plain') for (const value of [true, 1, '#112233', rule.values?.[0]]) assert.equal(journalValue(key, value), undefined, key)
  }
  assert.equal(journalValue('constructor', true), undefined)
  for (const key of ['dateFormat', 'uiFont', 'editorFont']) assert.equal(SETTINGS_CLASSES[key], 'name', key)
  assert.equal(SETTINGS_CLASSES.profileOwnerId, 'secret')
})

test('values: secrets never, names on request, share links only as a summary', () => {
  const share = { id: 'a'.repeat(32), link: `https://x.example/share/${'a'.repeat(32)}#k=GeheimKey99`, title: 'Geheimplan', rootPath: 'Mathe/Geheimplan.md', mode: 'live', kind: 'note', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, ownerKey: 'OwnerKey77OwnerKey77', editors: ['Lena'] }
  const settings = { theme: 'dark', openAiApiKey: 'x-very-secret', lastOpenNotePath: 'Mathe/Geheimplan.md', shareRecent: JSON.stringify({ shares: [share] }), somethingNew: 'Geheimplan', penBindings: { a: { key: 'Ctrl+Z' } } }
  const hidden = describeSettings(settings, { redactor })
  assert.equal(hidden.unclassified, 1)
  assert.deepEqual(hidden.settings.theme, { class: 'plain', set: true, value: 'dark' })
  assert.deepEqual(hidden.settings.openAiApiKey, { class: 'secret', set: true })
  assert.deepEqual(hidden.settings.lastOpenNotePath, { class: 'name', set: true, length: 19 })
  assert.deepEqual(hidden.settings.shareRecent.summary, { count: 1, shares: [{ mode: 'live', kind: 'note', stopped: false, created: '2026-12-01' }] })
  assert.deepEqual(hidden.settings.penBindings.value, { a: { key: 'Ctrl+Z' } })
  const shown = describeSettings(settings, { redactor, names: true })
  assert.equal(shown.settings.lastOpenNotePath.value, 'Mathe/Geheimplan.md')
  for (const bad of ['very-secret', 'GeheimKey99', 'OwnerKey77', 'Lena']) assert.ok(!JSON.stringify(shown).includes(bad), bad)
  assert.ok(!/Geheimplan/u.test(JSON.stringify(hidden)))
  assert.equal(describeSetting('constructor', 1, { redactor }), null)
  assert.deepEqual(describeSetting('shareRecent', '{', { redactor }).summary, { unreadable: true })
  assert.deepEqual(secretsOf(settings), ['x-very-secret', 'OwnerKey77OwnerKey77', 'GeheimKey99'])
  assert.equal(secretsOf({ ...settings }), secretsOf(settings), 'the same list while nothing changed')
  settings.openAiApiKey = 'another-secret'
  assert.equal(secretsOf(settings)[0], 'another-secret', 'also when the object itself was changed')
})
