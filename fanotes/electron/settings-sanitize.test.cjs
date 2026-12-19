'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { SETTINGS_SCHEMA, sanitizeSettings } = require('./settings-sanitize.cjs')

const css = (value) => sanitizeSettings({ customCss: value }).customCss

test('custom CSS that loads remote resources is dropped, also when escaped or commented', () => {
  const blocked = [
    'a{background:url(https://x.test/a.png)}',
    'a{background:URL (https://x.test/a.png)}',
    '@import "https://x.test/a.css";',
    'a{background:u/**/rl(x)}',
    // CSS escapes are decoded by the browser: \75 is "u", \69 is "i".
    'a{background:\\75 rl(https://x.test/a.png)}',
    'a{background:\\000075rl(https://x.test/a.png)}',
    'a{background:ur\\6c(https://x.test/a.png)}',
    '@\\69mport "https://x.test/a.css";',
    '@\\000069mport "https://x.test/a.css";',
    'a{background:u\\rl(x)}',
    'a{background-image:image-set("https://x.test/a.png" 1x)}',
    'a{background-image:-webkit-image-set("https://x.test/a.png" 1x)}',
    'a{background-image:src("https://x.test/a.png")}',
    'a{background-image:image("https://x.test/a.png")}',
    '</style><script>1</script>',
    // A "/*" inside a string is not a comment: it must not hide the url() that follows.
    'a{content:"/*"}b{background:url(https://evil.example/x.png)}/*"*/',
    "a{content:'/*'}b{background:url(x)}/*'*/",
    'a{content:"\\"/*"}b{background:url(x)}/*"*/',
    'a{content:"/*"}b{background:\\75 rl(x)}/*"*/',
    'a{content:"/*"} @import "x.css"; /*"*/',
  ]
  for (const sheet of blocked) assert.equal(css(sheet), '', sheet)
})

test('ordinary custom CSS is kept byte for byte', () => {
  const sheet = ':root {\n  --radius: 14px;\n  --accent: #336699;\n}\n.note::after { content: "\\201C"; }\n/* comment */\n'
  assert.equal(css(sheet), sheet)
  assert.equal(css('   '), '')
  assert.equal(css('a{content:"/*"}b{color:red}'), 'a{content:"/*"}b{color:red}')
  assert.equal(css('a{}/* url(x) */b{}'), 'a{}/* url(x) */b{}')
})

test('values outside the schema ranges keep the stored value', () => {
  const base = { editorFontSize: 16, theme: 'dark', accent: '#112233', lastOpenNotePath: 'a.md' }
  const next = sanitizeSettings({ editorFontSize: 400, theme: 'neon', accent: 'red', lastOpenNotePath: 'x\0y', unknown: 1 }, base)
  assert.deepEqual(next, base)
  assert.equal(sanitizeSettings({ editorFontSize: Number.NaN }, base).editorFontSize, 16)
  assert.equal(sanitizeSettings({ accent: '#AABBCCDD' }, base).accent, '#AABBCCDD')
})

test('folder settings accept only clean relative paths', () => {
  const folder = (value) => sanitizeSettings({ defaultFolder: value }, { defaultFolder: 'Eingang' }).defaultFolder
  assert.equal(folder('Schule\\Mathe'), 'Schule/Mathe')
  assert.equal(folder('  '), '')
  for (const bad of ['/etc', '../x', 'a/../b', 'a//b', './a', 'a\0b', 'D:/Notizen', 'C:\\Notes', 'c:x', 'Z:', 'x'.repeat(481), 7, null]) assert.equal(folder(bad), 'Eingang', String(bad))
})

test('every enum rule lists distinct values and every range is ordered', () => {
  for (const [key, rule] of Object.entries(SETTINGS_SCHEMA)) {
    if (rule.type === 'enum') assert.equal(new Set(rule.values).size, rule.values.length, key)
    if (rule.type === 'number') assert.ok(rule.min <= rule.max, key)
  }
})

test('the beautify strength accepts the strong level and an unknown one keeps the stored value', () => {
  assert.equal(sanitizeSettings({ beautifyStrength: 'strong' }, { beautifyStrength: 'subtle' }).beautifyStrength, 'strong')
  // An older app that does not know a level keeps what it had (here the value a newer app wrote is simply refused).
  assert.equal(sanitizeSettings({ beautifyStrength: 'extreme' }, { beautifyStrength: 'medium' }).beautifyStrength, 'medium')
  assert.deepEqual(SETTINGS_SCHEMA.beautifyStrength.values, ['subtle', 'medium', 'strong'])
})

test('the turn snap zone keeps Aus/1/3/6 degrees and an unknown value falls back', () => {
  assert.deepEqual(SETTINGS_SCHEMA.turnSnapDegrees.values, [0, 1, 3, 6])
  for (const value of [0, 1, 3, 6]) assert.equal(sanitizeSettings({ turnSnapDegrees: value }, { turnSnapDegrees: 1 }).turnSnapDegrees, value)
  for (const value of [2, 2.5, 7, -1, '3', null, true]) assert.equal(sanitizeSettings({ turnSnapDegrees: value }, {}, { turnSnapDegrees: 1 }).turnSnapDegrees, 1, String(value))
})

test('settings saved before the daily note was removed still load: the old folder key is dropped, the rest is kept', () => {
  const loaded = sanitizeSettings({ dailyNotesFolder: 'Tagesnotizen', defaultFolder: 'Eingang', dateFormat: 'DD.MM.YYYY' })
  assert.equal('dailyNotesFolder' in SETTINGS_SCHEMA, false)
  assert.equal('dailyNotesFolder' in loaded, false)
  assert.equal(loaded.defaultFolder, 'Eingang')
  assert.equal(loaded.dateFormat, 'DD.MM.YYYY')
})
